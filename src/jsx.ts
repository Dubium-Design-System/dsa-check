import ts from "typescript"
import { callsAction } from "./effects.js"
import { inlineText, markupProp } from "./markup.js"
import { constant, rendersJsx, wrapper } from "./components.js"
import { spacing } from "./spacing.js"
import { outerExpression, nameOf, unwrap } from "./ast.js"
import type { IContext } from "./core.js"

/**
 * Проверяет, можно ли оставить функцию в атрибуте события или для
 * последовательности действий требуется отдельный обработчик.
 */
const inspectHandler = (value: ts.ArrowFunction | ts.FunctionExpression, attribute: string, context: IContext) => {
	const body = value.body
	let reason = "branch"

	/**
	 * Ищет вызов с побочным эффектом среди аргументов. Для
	 * неизвестной сигнатуры учитывает имена типичных команд.
	 */
	const isActionArgument = (argument: ts.Expression) => {
		const call = unwrap(argument)

		if (!ts.isCallExpression(call)) {
			return false
		}

		if (callsAction(call, context)) {
			return true
		}

		if (context.checker?.getResolvedSignature(call)?.declaration) {
			return false
		}

		return /^(clear|save|reset|dispatch|submit|send|commit|remove|close|update)([A-Z]|$)/.test(
			nameOf(call.expression),
		)
	}

	/**
	 * Распознаёт вызов при инициализации переменной для подсчёта действий в одной инструкции.
	 */
	const hasCallInitializer = (item: ts.VariableDeclaration) => {
		const invocation = !!item.initializer && ts.isCallExpression(unwrap(item.initializer))

		return invocation
	}

	/**
	 * Находит ветвления, асинхронные операции и несколько действий в
	 * обработчике. Сохраняет причину замечания и пропускает вложенные функции.
	 */
	const branching = (child: ts.Node): boolean => {
		if (ts.isFunctionLike(child)) {
			return false
		}

		const commaOperator = ts.isBinaryExpression(child) && child.operatorToken.kind === ts.SyntaxKind.CommaToken

		if (commaOperator) {
			reason = "sequence"

			return true
		}

		const multipleArguments = ts.isCallExpression(child) && child.arguments.length > 1

		if (multipleArguments) {
			const actions = child.arguments.filter(isActionArgument)

			if (actions.length > 1) {
				reason = "nested-actions"

				return true
			}
		}

		const controlFlow =
			ts.isIfStatement(child) ||
			ts.isConditionalExpression(child) ||
			ts.isSwitchStatement(child) ||
			ts.isAwaitExpression(child) ||
			ts.isTryStatement(child) ||
			ts.isIterationStatement(child, false) ||
			(ts.isBinaryExpression(child) &&
				[ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(
					child.operatorToken.kind,
				)) ||
			(ts.isCallExpression(child) && ["then", "catch", "finally"].includes(nameOf(child.expression)))

		if (ts.isVariableDeclarationList(child)) {
			const calls = child.declarations.filter(hasCallInitializer)

			if (calls.length > 1) {
				reason = "multiple-initializers"

				return true
			}
		}

		if (controlFlow) {
			reason = ts.isCallExpression(child)
				? "promise-chain"
				: ts.isAwaitExpression(child)
					? "await"
					: ts.isBinaryExpression(child)
						? "conditional-action"
						: "branch"

			return true
		}

		return !!ts.forEachChild(child, branching)
	}

	const multiple = ts.isBlock(body) && body.statements.length > 1
	const complexHandler = multiple || branching(body)

	if (complexHandler) {
		context.report(
			"DSA-REACT-005",
			value,
			"Вынесите обработчик " + attribute + " в именованную функцию.",
			undefined,
			{ reason: multiple ? "multiple-statements" : reason },
		)
	}
}

/**
 * Распознаёт динамическую подпись между самостоятельными
 * элементами, исключая постоянные пробелы и строковые суффиксы.
 */
const dynamicLabel = (child: ts.JsxChild, context: IContext) => {
	const value = ts.isJsxExpression(child) && child.expression && unwrap(child.expression)
	const reference = value && (ts.isPropertyAccessExpression(value) || ts.isIdentifier(value))

	if (!reference) {
		return false
	}

	const resolved = constant(value, context)
	const suffix = ts.isStringLiteralLike(resolved) || ts.isConditionalExpression(resolved)

	if (suffix) {
		return false
	}

	const type = context.checker?.getTypeAtLocation(value)
	const parts = type?.isUnion() ? type.types : [type]
	const text = parts.every((part) => {
		return !!((part?.flags ?? 0) & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike))
	})
	const field = ts.isPropertyAccessExpression(value) && (!type || !!(type.flags & ts.TypeFlags.Any))
	const label = text || field

	return label
}

/**
 * Исключает пробельный текст и пустые выражения JSX, чтобы найти соседние видимые элементы.
 */
const visibleChildNode = (child: ts.JsxChild) => {
	if (ts.isJsxText(child)) {
		const visible = !!child.text.trim()

		return visible
	}

	const visibleChild = !ts.isJsxExpression(child) || !!child.expression

	return visibleChild
}

/**
 * Отличает самостоятельную разметку от фрагмента текста с учётом переданных свойств.
 */
const classifyChild = (child: ts.JsxChild, context: IContext) => {
	if (ts.isJsxText(child)) {
		return false
	}

	if (!ts.isJsxExpression(child)) {
		return inlineText(child) ? "text" : "markup"
	}

	const value = child.expression

	if (!value) {
		return false
	}

	const supplied = markupProp(value, context)

	if (supplied) {
		return supplied
	}

	const resolved = constant(value, context)

	const conditionalText =
		ts.isBinaryExpression(resolved) &&
		resolved.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
		inlineText(unwrap(resolved.right))
	const phrase = inlineText(resolved) || conditionalText

	if (phrase) {
		return "text"
	}

	const markup = rendersJsx(value, context) || (ts.isCallExpression(value) && nameOf(value.expression) === "map")

	return markup ? "markup" : false
}

/**
 * Проверяет интервалы между видимыми соседями JSX. Сохраняет
 * непрерывные фразы и учитывает подписи между элементами.
 */
const inspectChildSpacing = (node: ts.JsxElement | ts.JsxFragment, context: IContext) => {
	const children = node.children.filter(visibleChildNode)

	if (children.length < 2) {
		return
	}

	const kinds = children.map((child) => {
		return classifyChild(child, context)
	})

	for (let index = 1; index + 1 < children.length; index++) {
		const betweenElements = !kinds[index] && kinds[index - 1] === "markup" && kinds[index + 1] === "markup"
		const label = betweenElements && dynamicLabel(children[index], context)

		if (label) {
			kinds[index] = "text"
		}
	}

	for (let index = 1; index < children.length; index++) {
		const previous = children[index - 1]
		const current = children[index]
		const left = kinds[index - 1]
		const right = kinds[index]
		const continuous = !left || !right || (left === "text" && right === "text")

		if (continuous) {
			continue
		}
		spacing([previous, current], context, true)
	}
}

/**
 * Проверяет интервалы между самостоятельными элементами, сложные обработчики и анонимные обёртки.
 */
export const inspectMarkup = (node: ts.Node, context: IContext) => {
	const jsxContainer = ts.isJsxElement(node) || ts.isJsxFragment(node)

	if (jsxContainer) {
		inspectChildSpacing(node, context)
	}

	const attributeValue =
		ts.isJsxAttribute(node) &&
		node.initializer &&
		ts.isJsxExpression(node.initializer) &&
		node.initializer.expression

	if (attributeValue) {
		const attribute = node.name.getText()

		if (!/^on[A-Z]/.test(attribute)) {
			return
		}

		const value = unwrap(node.initializer.expression)
		const inlineHandler = ts.isArrowFunction(value) || ts.isFunctionExpression(value)

		if (inlineHandler) {
			inspectHandler(value, attribute, context)
		}
	}

	const wrapperInvocation = ts.isCallExpression(node) && wrapper(node, context)

	if (wrapperInvocation) {
		const first = node.arguments[0] && unwrap(node.arguments[0])
		const namedImplementation =
			!first || !(ts.isArrowFunction(first) || (ts.isFunctionExpression(first) && !first.name))

		if (namedImplementation) {
			return
		}

		let outer = outerExpression(node)

		while (ts.isCallExpression(outer.parent)) {
			const anotherWrapper = wrapper(outer.parent, context)

			if (!anotherWrapper) {
				break
			}
			outer = outerExpression(outer.parent)
		}

		const binding = outer.parent
		const namedComponent = ts.isVariableDeclaration(binding) && /^\p{Lu}/u.test(binding.name.getText())

		if (namedComponent) {
			return
		}

		context.report(
			"DSA-REACT-007",
			node,
			"У результата " +
				nameOf(node.expression) +
				" нет имени компонента. Присвойте его именованной константе.",
		)
	}
}
