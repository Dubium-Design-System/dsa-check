import ts from "typescript"
import { callsAction } from "./effects.js"
import { outerExpression, nameOf, unwrap } from "./ast.js"
import type { IContext } from "./core.js"
import { logical, reference, negation, reasonFor } from "./condition-reasons.js"

/**
 * Распознаёт логический результат по операциям и известным именам предикатов без запроса типа.
 */
const booleanLike = (value: ts.Expression): boolean => {
	const node = unwrap(value)

	if (negation(node)) {
		return true
	}

	if (ts.isBinaryExpression(node)) {
		if (logical(node)) {
			const hasBooleanOperand = booleanLike(node.left) || booleanLike(node.right)

			return hasBooleanOperand
		}

		return [
			ts.SyntaxKind.EqualsEqualsEqualsToken,
			ts.SyntaxKind.ExclamationEqualsEqualsToken,
			ts.SyntaxKind.LessThanToken,
			ts.SyntaxKind.GreaterThanToken,
			ts.SyntaxKind.LessThanEqualsToken,
			ts.SyntaxKind.GreaterThanEqualsToken,
			ts.SyntaxKind.InKeyword,
			ts.SyntaxKind.InstanceOfKeyword,
		].includes(node.operatorToken.kind)
	}

	const callsPredicate =
		ts.isCallExpression(node) && /^(some|every|includes|test|is[A-Z].*)$/.test(nameOf(node.expression))

	return callsPredicate
}

/**
 * Проверяет, получил ли результат условия имя переменной, в
 * том числе после отрицания или приведения к Boolean.
 */
const namedValue = (expression: ts.Expression) => {
	let value = outerExpression(expression)

	while (true) {
		const parent = value.parent
		const wrapsFlag =
			(ts.isBinaryExpression(parent) && logical(parent)) ||
			(ts.isPrefixUnaryExpression(parent) && negation(parent)) ||
			(ts.isCallExpression(parent) && nameOf(parent.expression) === "Boolean")

		if (!wrapsFlag) {
			break
		}
		value = outerExpression(parent)
	}

	const assignedFlag = ts.isVariableDeclaration(value.parent) && value.parent.initializer === value

	return assignedFlag
}

/**
 * Распознаёт цепочку флагов и их отрицаний, для которой не требуется промежуточное имя.
 */
const flagSeries = (expression: ts.Expression): boolean => {
	if (reference(expression)) {
		return true
	}

	if (negation(expression)) {
		return reference(expression.operand)
	}

	const series =
		ts.isBinaryExpression(expression) &&
		logical(expression) &&
		flagSeries(expression.left) &&
		flagSeries(expression.right)

	return series
}

/**
 * Проверяет, используется ли логическое И для условного вызова с побочным эффектом.
 */
const performsAction = (value: ts.Expression, context: IContext) => {
	const notConjunction =
		!ts.isBinaryExpression(value) || value.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken

	if (notConjunction) {
		return false
	}

	const right = unwrap(value.right)

	if (!ts.isCallExpression(right)) {
		return false
	}

	return callsAction(right, context)
}

/**
 * Выбирает проверяемое выражение. Для JSX отличает условие показа элемента от значения, переданного в атрибут.
 */
const conditionExpression = (node: ts.Node, argument: ts.Expression | undefined) => {
	let checked: ts.Expression | undefined
	const indexedCondition = ts.isConditionalExpression(node) || ts.isForStatement(node)
	const jsxValue = ts.isJsxExpression(node) && node.expression
	const directCondition = ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)

	const implicitReturn = ts.isArrowFunction(node) && !ts.isBlock(node.body)

	if (directCondition) {
		checked = node.expression
	} else if (indexedCondition) {
		checked = node.condition
	} else if (jsxValue) {
		const expression = unwrap(node.expression)
		const jsxLogical = ts.isBinaryExpression(expression) && logical(expression)

		if (jsxLogical) {
			const right = unwrap(expression.right)
			const fallback =
				expression.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
				(ts.isLiteralExpression(right) ||
					right.getText() === "undefined" ||
					right.kind === ts.SyntaxKind.NullKeyword)
			const useCompleteValue = (ts.isJsxAttribute(node.parent) && !fallback) || logical(right)

			checked = useCompleteValue ? expression : expression.left
		} else if (negation(expression)) {
			checked = expression
		}
	} else if (ts.isReturnStatement(node)) {
		checked = node.expression
	} else if (implicitReturn) {
		checked = node.body
	} else if (argument) {
		checked = argument
	}

	return checked
}

/**
 * Определяет, можно ли оставить условие выбора CSS-класса без дополнительной переменной.
 * Учитывает простую ссылку, её отрицание и двоичные выражения с логическим результатом.
 */
const simpleClassCondition = (expression: ts.Expression) => {
	const left = unwrap(expression)

	if (logical(left)) {
		return false
	}

	const simple =
		reference(left) ||
		(ts.isBinaryExpression(left) && booleanLike(left)) ||
		(negation(left) && reference(left.operand))

	return simple
}

/**
 * Распознаёт выбор имени класса и простые именованные флаги, которым не нужна дополнительная переменная.
 */
const alreadyNamedCondition = (node: ts.Node, value: ts.Expression, kind: string) => {
	if (ts.isCallExpression(node.parent)) {
		const call = node.parent
		const method = nameOf(call.expression)
		const classChoice =
			["clsx", "classNames", "cx"].includes(method) &&
			logical(value) &&
			ts.isBinaryExpression(value) &&
			kind === "compound-condition" &&
			simpleClassCondition(value.left)

		if (classChoice) {
			return true
		}

		const namedFlag = (method === "Boolean" || method === "useState") && namedValue(call)

		if (namedFlag) {
			return true
		}
	}

	if (ts.isReturnStatement(node)) {
		const owner = ts.findAncestor(node, ts.isFunctionLike)
		const namedGetter = owner && ts.isGetAccessorDeclaration(owner) && owner.body?.statements.length === 1

		const simpleGetter =
			namedGetter &&
			kind === "compound-condition" &&
			ts.isBinaryExpression(value) &&
			(flagSeries(value) || (!logical(unwrap(value.left)) && !logical(unwrap(value.right))))

		if (simpleGetter) {
			return true
		}
	}

	return false
}

/**
 * Отличает выбор запасного значения, текста или JSX от самостоятельного логического условия.
 */
const selectsValue = (node: ts.Node, value: ts.BinaryExpression, kind: string, context: IContext) => {
	const fallback = value.operatorToken.kind === ts.SyntaxKind.BarBarToken && !booleanLike(value)
	const alternative = unwrap(value.right)
	const dataChoice =
		ts.isConditionalExpression(alternative) &&
		!!context.checker &&
		(context.checker.getTypeAtLocation(alternative).flags &
			(ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike)) !==
			0
	const nonBooleanRight =
		dataChoice ||
		ts.isJsxFragment(value.right) ||
		ts.isJsxElement(value.right) ||
		ts.isJsxSelfClosingElement(value.right)
	const valueSelection = nonBooleanRight && kind === "compound-condition"

	if (valueSelection) {
		return true
	}

	const literalFallback =
		kind === "compound-condition" &&
		fallback &&
		!context.checker?.typeToString(context.checker.getTypeAtLocation(value)).includes("boolean") &&
		!(ts.isArrowFunction(node) && ts.isIdentifier(value.right))

	return literalFallback
}

/**
 * Находит условие в инструкции или выражении и сообщает, когда для читаемости ему требуется имя.
 */
export const inspectCondition = (node: ts.Node, context: IContext) => {
	const isArgument =
		ts.isExpression(node) && ts.isCallExpression(node.parent) && node.parent.arguments.includes(node)
	const checked = conditionExpression(node, isArgument ? node : undefined)

	if (!checked) {
		return
	}

	const reason = reasonFor(checked, context)

	if (!reason) {
		return
	}

	const [kind, description] = reason
	const value = unwrap(checked)
	const computed = ts.isReturnStatement(node) || ts.isArrowFunction(node) || isArgument
	const conditionalAction = computed && performsAction(value, context)

	if (conditionalAction) {
		return
	}

	if (alreadyNamedCondition(node, value, kind)) {
		return
	}

	const valueSelection =
		computed && ts.isBinaryExpression(value) && logical(value) && selectsValue(node, value, kind, context)

	if (valueSelection) {
		return
	}

	const loop = ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForStatement(node)
	const location = loop ? "Цикл. " : ts.isJsxExpression(node) ? "JSX. " : ""
	const guidance = ts.isDoStatement(node)
		? " Сохраните проверку после тела цикла и при continue."
		: loop
			? " Пересчитывайте условие на каждой итерации, при необходимости используйте break."
			: ""
	context.report("DSA-STYLE-007", checked, location + description + guidance, undefined, {
		reason: loop ? "loop-" + kind : kind,
	})
}
