import ts from "typescript"
import { stringKey, outerExpression } from "./ast.js"
import type { IContext } from "./core.js"

/**
 * Собирает имена устаревших объявлений программы для предварительного отбора обращений к ним.
 */
export const deprecatedNames = (program: ts.Program) => {
	const names = new Set<string>()
	let markers: number[] = []

	/**
	 * По позициям тегов пропускает участки без пометок об
	 * устаревании и проверяет оставшиеся объявления через TypeScript.
	 */
	const collect = (node: ts.Node) => {
		const variable = ts.isVariableDeclaration(node) || ts.isVariableDeclarationList(node)
		const nestedVariable = variable && ts.isVariableDeclaration(node)
		const start = nestedVariable ? node.parent.parent.pos : variable ? node.parent.pos : node.pos
		let low = 0
		let high = markers.length

		while (low < high) {
			const middle = (low + high) >>> 1

			if (markers[middle] < start) {
				low = middle + 1
			} else {
				high = middle
			}
		}

		const absent = low >= markers.length || markers[low] >= node.end

		if (absent) {
			return
		}

		const declaration =
			ts.isDeclarationStatement(node) ||
			ts.isClassElement(node) ||
			ts.isTypeElement(node) ||
			ts.isVariableDeclaration(node) ||
			ts.isEnumMember(node) ||
			ts.isPropertyAssignment(node) ||
			ts.isParameter(node)

		if (declaration) {
			const name = node.name
			const deprecated =
				name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && ts.getJSDocDeprecatedTag(node)

			if (deprecated) {
				names.add(name.text)
			}
		}

		ts.forEachChild(node, collect)
	}

	for (const file of program.getSourceFiles()) {
		markers = Array.from(file.text.matchAll(/@deprecated/g), (match) => {
			return match.index
		})
		if (markers.length) {
			collect(file)
		}
	}

	return names
}

/**
 * Находит объявление свойства JSX по типу встроенного тега или параметру компонента.
 * Для перегрузок и свойств, зависящих от места вызова, запрашивает контекстный тип всего набора атрибутов.
 */
const attributeProperty = (attribute: ts.JsxAttribute, name: string, checker: ts.TypeChecker) => {
	const attributes = attribute.parent
	const tag = attributes.parent.tagName
	const intrinsic = ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)

	if (intrinsic) {
		const element = checker.getJsxIntrinsicTagNamesAt(tag).find((candidate) => {
			return candidate.name === tag.text
		})

		if (element) {
			return checker.getTypeOfSymbolAtLocation(element, tag).getProperty(name)
		}
	} else {
		const signatures = checker.getTypeAtLocation(tag).getCallSignatures()
		const single = signatures.length === 1 && signatures[0]
		const parameter = single && single.parameters[0]

		if (parameter) {
			const props = checker.getTypeOfSymbolAtLocation(parameter, tag)
			const property = props.getProperty(name)

			if (property) {
				return property
			}
		}
	}

	return checker.getContextualType(attributes)?.getProperty(name)
}

/**
 * Проверяет использование устаревшего символа с учётом псевдонима и выбранной
 * перегрузки. При наличии подсказки из объявления добавляет её в сообщение.
 */
export const inspectDeprecated = (node: ts.Node, context: IContext) => {
	const checker = context.checker
	const bracket =
		ts.isExpression(node) &&
		ts.isElementAccessExpression(node.parent) &&
		node.parent.argumentExpression === node
	const propertyName = bracket ? stringKey(node, checker) : ts.isIdentifier(node) ? node.text : undefined
	const binding =
		ts.isIdentifier(node) &&
		ts.isBindingElement(node.parent) &&
		node === (node.parent.propertyName ?? node.parent.name) &&
		ts.isObjectBindingPattern(node.parent.parent)
	const skipIdentifier = !checker || !propertyName

	if (skipIdentifier) {
		return
	}

	const parent = node.parent
	const importBinding =
		ts.isImportClause(parent) || ts.isImportSpecifier(parent) || (ts.isBindingElement(parent) && !binding)

	if (importBinding) {
		return
	}

	const member = ts.isPropertyAccessExpression(parent) && parent.name === node
	const candidate = context.deprecatedNames?.has(propertyName) ?? true
	const importedAlias =
		!candidate &&
		!member &&
		!binding &&
		!bracket &&
		ts.isIdentifier(node) &&
		context.imports?.has(propertyName)
	const unrelated = !candidate && !importedAlias

	if (unrelated) {
		return
	}

	const attribute = ts.isJsxAttribute(parent) && parent.name === node
	const isDeclaration = !attribute && !binding && !member && "name" in parent && parent.name === node

	if (isDeclaration) {
		return
	}

	const access = member || bracket
	const target = access ? parent : node
	const reference = ts.isExpression(target) ? outerExpression(target) : target
	const call = reference.parent
	const invoked = (ts.isCallExpression(call) || ts.isNewExpression(call)) && call.expression === reference
	const bindingProperty = binding && ts.isBindingElement(parent)
	const elementProperty = bracket && ts.isElementAccessExpression(parent)
	let symbol = attribute
		? attributeProperty(parent, propertyName, checker)
		: bindingProperty
			? checker.getTypeAtLocation(parent.parent).getProperty(propertyName)
			: elementProperty
				? checker.getTypeAtLocation(parent.expression).getNonNullableType().getProperty(propertyName)
				: checker.getSymbolAtLocation(node)

	if (!symbol) {
		return
	}

	if (symbol.flags & ts.SymbolFlags.Alias) {
		symbol = checker.getAliasedSymbol(symbol)
	}

	const tagged = symbol.declarations?.some((declaration) => {
		return !!ts.getJSDocDeprecatedTag(declaration)
	})
	const resolveOverload = invoked && tagged
	const signature = resolveOverload ? checker.getResolvedSignature(call) : undefined
	const tags = [...(signature?.getJsDocTags() ?? [])]
	const overloads = (symbol.declarations ?? []).filter(ts.isFunctionLike).length > 1
	const checkSymbol = !overloads || !signature

	if (checkSymbol) {
		tags.push(...symbol.getJsDocTags(checker))
	}

	const deprecated = tags.find((tag) => {
		return tag.name === "deprecated"
	})

	if (!deprecated) {
		return
	}

	const advice = ts.displayPartsToString(deprecated.text)
	context.report(
		"DSA-STYLE-008",
		node,
		propertyName + " помечен @deprecated. " + (advice || "Проверьте рекомендуемую замену в объявлении."),
		undefined,
		{ reason: "deprecated-symbol" },
	)
}

/**
 * Увеличивает счётчик конструкции в отчёте о составе проверенного кода.
 */
export const countNode = (node: ts.Node, counts: Record<string, number>) => {
	const dependency = ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)
	const typeDeclaration =
		ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)
	const displayAssignment =
		ts.isBinaryExpression(node) &&
		ts.isPropertyAccessExpression(node.left) &&
		node.left.name.text === "displayName" &&
		node.operatorToken.kind === ts.SyntaxKind.EqualsToken
	const simpleVariable = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)

	if (simpleVariable) {
		counts.variables++
	} else if (ts.isArrowFunction(node)) {
		counts.arrows++
	} else if (dependency) {
		counts.imports++
	} else if (ts.isIfStatement(node)) {
		counts.branches++
	} else if (ts.isConditionalExpression(node)) {
		counts.ternaries++
	} else if (typeDeclaration) {
		counts.types++
	} else if (displayAssignment) {
		counts.displayNames++
	}
}
