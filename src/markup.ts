import ts from "typescript"
import { walk, unwrap } from "./ast.js"
import { type IContext, type TMarkupProps } from "./core.js"

/**
 * Распознаёт фрагменты одной фразы. Вложенное поле, кнопка или
 * компонент отделяют самостоятельную разметку от текстового оформления.
 */
export const inlineText = (node: ts.Node): boolean => {
	if (ts.isJsxText(node)) {
		return true
	}

	if (ts.isJsxExpression(node)) {
		const value = node.expression
		const inlineValue =
			!value ||
			ts.isStringLiteralLike(value) ||
			ts.isNumericLiteral(value) ||
			ts.isIdentifier(value) ||
			ts.isPropertyAccessExpression(value)

		return inlineValue
	}

	const unsupportedTag =
		!ts.isJsxElement(node) ||
		!/^(b|i|em|strong|a|abbr|small|span|code|u|s|mark)$/.test(node.openingElement.tagName.getText())

	if (unsupportedTag) {
		return false
	}

	/**
	 * Отбрасывает пробельный текст при поиске содержимого строчного элемента.
	 */
	const hasVisibleContent = (item: ts.JsxChild) => {
		const visibleContent = !ts.isJsxText(item) || !!item.text.trim()

		return visibleContent
	}

	const containsText = node.children.some(hasVisibleContent) && node.children.every(inlineText)

	return containsText
}

/**
 * Учитывает JSX в свойстве, если все известные вызовы передают один вид содержимого.
 */
export const collectMarkupProps = (program: ts.Program, checker: ts.TypeChecker) => {
	const calls: { component: ts.Symbol; node: ts.JsxOpeningElement | ts.JsxSelfClosingElement }[] = []

	for (const source of program.getSourceFiles()) {
		const skip =
			source.isDeclarationFile ||
			source.languageVariant !== ts.LanguageVariant.JSX ||
			source.fileName.includes("/node_modules/")

		if (skip) {
			continue
		}

		/**
		 * Связывает JSX-вызов с символом компонента независимо от локального имени импорта.
		 */
		const recordCall = (node: ts.Node) => {
			const element = ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)

			if (!element) {
				return
			}

			const localTag = ts.isIdentifier(node.tagName) && /^\p{Lu}/u.test(node.tagName.text)

			if (!localTag) {
				return
			}

			const reference = checker.getSymbolAtLocation(node.tagName)
			const component =
				reference && reference.flags & ts.SymbolFlags.Alias
					? checker.getAliasedSymbol(reference)
					: reference

			if (!component) {
				return
			}

			calls.push({ component, node })
		}
		walk(source, recordCall)
	}

	/**
	 * Оставляет только свойства с одинаковым видом содержимого во всех вызовах компонента.
	 */
	const collect = (supplied?: TMarkupProps) => {
		const observed: TMarkupProps = new Map()

		for (const { component, node } of calls) {
			const props = new Map<string, "text" | "markup">()

			for (const attribute of node.attributes.properties) {
				if (ts.isJsxSpreadAttribute(attribute)) {
					props.clear()
					continue
				}

				props.delete(attribute.name.getText())
				const initializer = attribute.initializer
				const expression = initializer && ts.isJsxExpression(initializer) && initializer.expression
				const value = expression && unwrap(expression)
				const markup =
					value &&
					(ts.isJsxElement(value) || ts.isJsxSelfClosingElement(value) || ts.isJsxFragment(value))

				if (markup) {
					props.set(attribute.name.getText(), inlineText(value) ? "text" : "markup")
					continue
				}

				const forwarded = supplied && value && markupProp(value, { checker, jsxProps: supplied }, true)

				if (forwarded) {
					props.set(attribute.name.getText(), forwarded)
				}
			}

			const previous = observed.get(component)

			if (previous) {
				for (const [name, kind] of previous) {
					if (props.get(name) !== kind) {
						previous.delete(name)
					}
				}
			} else {
				observed.set(component, props)
			}
		}

		return observed
	}

	let known = collect()
	let count = 0

	while (true) {
		let nextCount = 0

		for (const props of known.values()) {
			nextCount += props.size
		}

		if (nextCount === count) {
			return known
		}

		count = nextCount
		known = collect(known)
	}
}

/**
 * По объявлениям поля элемента map определяет, содержит ли оно текст или
 * разметку. При расхождении вариантов отказывается от классификации.
 */
const listProperty = (value: ts.PropertyAccessExpression, checker: ts.TypeChecker) => {
	const parameter = checker.getSymbolAtLocation(value.expression)?.valueDeclaration
	const otherBinding = !parameter || !ts.isParameter(parameter)

	if (otherBinding) {
		return false
	}

	const owner = parameter.parent
	const call = owner.parent
	const mapped =
		ts.isCallExpression(call) &&
		call.arguments[0] === owner &&
		ts.isPropertyAccessExpression(call.expression) &&
		call.expression.name.text === "map" &&
		owner.parameters[0] === parameter

	if (!mapped) {
		return false
	}

	const fields = checker.getSymbolAtLocation(value.name)?.declarations

	if (!fields?.length) {
		return false
	}

	/**
	 * Различает строковые литералы, текстовую разметку и самостоятельные элементы в поле объекта.
	 */
	const classifyField = (field: ts.Declaration): "text" | "markup" | false => {
		if (!ts.isPropertyAssignment(field)) {
			return false
		}

		const input = unwrap(field.initializer)

		if (ts.isStringLiteralLike(input)) {
			return "text"
		}

		const element = ts.isJsxElement(input) || ts.isJsxSelfClosingElement(input) || ts.isJsxFragment(input)

		if (element) {
			return inlineText(input) ? "text" : "markup"
		}

		return false
	}

	const kinds = fields.map(classifyField)

	const consistent = kinds.every((kind) => {
		return kind === kinds[0]
	})

	return consistent ? kinds[0] : false
}

/**
 * Определяет вид содержимого свойства компонента по местам
 * передачи, свойствам элементов списка или явному типу JSX.
 */
export const markupProp = (
	value: ts.Expression,
	context: Pick<IContext, "checker" | "jsxProps">,
	forwarded = false,
) => {
	const checker = context.checker
	const candidate =
		checker && context.jsxProps && (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value))

	if (!candidate) {
		return false
	}

	const property = ts.isPropertyAccessExpression(value)
	const checkList = property && !forwarded

	if (checkList) {
		const kind = listProperty(value, checker)

		if (kind) {
			return kind
		}
	}

	const binding = checker.getSymbolAtLocation(property ? value.expression : value)?.valueDeclaration

	if (!binding) {
		return false
	}

	const destructured = ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent)
	const parameter = destructured ? binding.parent.parent : binding

	if (!ts.isParameter(parameter)) {
		return false
	}

	const owner = parameter.parent
	const identifier = owner.name ?? (ts.isVariableDeclaration(owner.parent) ? owner.parent.name : undefined)
	const symbol = identifier && checker.getSymbolAtLocation(identifier)
	const attribute = property
		? value.name.text
		: destructured
			? (binding.propertyName ?? binding.name).getText()
			: undefined
	const supplied = symbol && attribute && context.jsxProps?.get(symbol)?.get(attribute)

	if (supplied) {
		return supplied
	}

	const unknownProp = forwarded || !attribute || (!parameter.type && !identifier)

	if (unknownProp) {
		return false
	}

	const declaredType = checker.getTypeAtLocation(value)
	const markupType = checker.typeToString(declaredType)

	return /^(?:React\.)?ReactElement(?:<|$)|^(?:React\.)?JSX\.Element$/.test(markupType) ? "markup" : false
}
