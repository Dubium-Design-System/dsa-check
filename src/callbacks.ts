import ts from "typescript"
import { simpleInitializer } from "./initializers.js"
import { missingReturn } from "./flow.js"
import { outerExpression, nameOf, unwrap } from "./ast.js"
import type { IContext } from "./core.js"
import { wrap } from "./edits.js"

const resultMethods = new Set([
	"map",
	"filter",
	"some",
	"every",
	"find",
	"findIndex",
	"findLast",
	"findLastIndex",
	"reduce",
	"reduceRight",
	"flatMap",
	"sort",
	"toSorted",
])

/**
 * Некорректный возврат может помешать TypeScript выбрать перегрузку.
 * Уточняет её по остальным аргументам, только если они дают однозначный ответ.
 */
const selectContract = (checker: ts.TypeChecker, call: ts.CallExpression, signature: ts.Signature) => {
	if (call.arguments.length < 2) {
		return signature
	}

	const variants = checker.getTypeAtLocation(call.expression).getCallSignatures()

	if (variants.length < 2) {
		return signature
	}

	/**
	 * Отбирает перегрузки по аргументам после колбэка, чтобы проверить тип его результата.
	 */
	const matchesArguments = (candidate: ts.Signature) => {
		const others = call.arguments.slice(1)

		/**
		 * Сопоставляет аргумент с параметром перегрузки с учётом первого параметра для колбэка.
		 */
		const acceptsArgument = (value: ts.Expression, index: number) => {
			const parameter = candidate.parameters[index + 1]

			if (!parameter) {
				return false
			}

			const target = checker.getTypeOfSymbolAtLocation(parameter, call)

			return checker.isTypeAssignableTo(checker.getTypeAtLocation(value), target)
		}

		return others.every(acceptsArgument)
	}

	const matches = variants.filter(matchesArguments)

	return matches.length === 1 ? matches[0] : signature
}

/**
 * Проверяет контракт первого аргумента вызова. Для неизвестных методов сохраняет
 * синтаксическую проверку, для пользовательских учитывает тип результата.
 */
const callbackResult = (node: ts.ArrowFunction, context: IContext) => {
	const argument = outerExpression(node)
	const call = argument.parent
	const unrelated =
		!ts.isCallExpression(call) || call.arguments[0] !== argument || !resultMethods.has(nameOf(call.expression))

	if (unrelated) {
		return false
	}

	const checker = context.checker
	const signature = checker?.getResolvedSignature(call)
	const declaration = signature?.declaration
	const unavailable = !checker || !declaration

	if (unavailable) {
		return "unknown" as const
	}

	const standard =
		context.isStandardLibrary?.(declaration.getSourceFile()) &&
		ts.isInterfaceDeclaration(declaration.parent) &&
		/^(?:Readonly)?Array$|^(?:U?Int|Uint|Float|BigInt|BigUint)\d+(?:Clamped)?Array$/.test(
			declaration.parent.name.text,
		)

	if (standard) {
		return true
	}

	const parameter = selectContract(checker, call, signature).parameters[0]

	if (!parameter) {
		return false
	}

	const types = checker.getTypeOfSymbolAtLocation(parameter, call).getNonNullableType().getCallSignatures()

	if (!types.length) {
		return "unknown" as const
	}

	/**
	 * Проверяет, требует ли сигнатура значения при каждом варианте возвращаемого типа.
	 */
	const requiresReturnValue = (contract: ts.Signature) => {
		const result = checker.getReturnTypeOfSignature(contract)
		const optional =
			ts.TypeFlags.Void |
			ts.TypeFlags.Undefined |
			ts.TypeFlags.Any |
			ts.TypeFlags.Unknown |
			ts.TypeFlags.Never
		const members = result.isUnion() ? result.types : [result]

		return members.every((part) => {
			return !(part.flags & optional)
		})
	}

	const requiresValue = types.every(requiresReturnValue)

	return requiresValue
}

/**
 * Проверяет оформление колбэка и возврат значения с учётом сигнатуры вызываемого метода.
 */
export const inspectCallback = (node: ts.ArrowFunction, context: IContext) => {
	if (ts.isBlock(node.body)) {
		const parent = outerExpression(node).parent
		const candidate = ts.isCallExpression(parent) && resultMethods.has(nameOf(parent.expression))

		if (candidate) {
			const incomplete = missingReturn(node.body, context.checker)
			const lacksResult = incomplete && callbackResult(node, context)

			if (lacksResult === "unknown") {
				context.report(
					"DSA-STYLE-006",
					node,
					"Не удалось определить контракт " +
						nameOf(parent.expression) +
						". Проверьте, нужен ли результат колбэка на каждом пути.",
					undefined,
					{ severity: "warning", confidence: "medium", reason: "unknown-callback-contract" },
				)
			} else if (lacksResult) {
				context.report(
					"DSA-STYLE-006",
					node,
					"В колбэке " +
						nameOf(parent.expression) +
						" не все пути возвращают значение. Проверьте отсутствующий return.",
					undefined,
					{ reason: "incomplete-return" },
				)
			}
		}

		return
	}

	const parent = outerExpression(node).parent
	const call = ts.isCallExpression(parent) ? nameOf(parent.expression) : ""
	const notCallback =
		!ts.isCallExpression(parent) &&
		!ts.isNewExpression(parent) &&
		!ts.isJsxExpression(parent) &&
		!ts.isPropertyAssignment(parent) &&
		!ts.isReturnStatement(parent) &&
		!ts.isArrowFunction(parent)

	if (notCallback) {
		return
	}

	const body = unwrap(node.body)
	const ordinaryProperty = ts.isPropertyAssignment(parent) && !ts.isCallExpression(body)

	if (ordinaryProperty) {
		return
	}

	if (simpleInitializer(outerExpression(node), body, context.checker)) {
		return
	}

	const simpleProjection =
		call === "map" &&
		ts.isPropertyAccessExpression(body) &&
		ts.isIdentifier(body.expression) &&
		body.expression.text === node.parameters[0]?.name.getText()

	if (simpleProjection) {
		return
	}

	const edit = callbackResult(node, context) ? wrap(node.body, "{ return (", ") }") : undefined
	context.report(
		"DSA-STYLE-006",
		node,
		"Используйте блок в колбэке" + (call ? " " + call : "") + " и явно верните нужный результат.",
		edit,
	)
}
