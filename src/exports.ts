import ts from "typescript"
import { walk, stringKey } from "./ast.js"
import type { IContext } from "./core.js"

/**
 * Прослеживает локальные псевдонимы пространства имён без раскрытия произвольных объектов.
 */
const belongsToNamespace = (
	node: ts.Node,
	symbol: ts.Symbol | undefined,
	checker: ts.TypeChecker,
	seen = new Set<ts.Node>(),
): boolean => {
	if (seen.has(node)) {
		return false
	}

	seen.add(node)
	if (ts.isParenthesizedTypeNode(node)) {
		return belongsToNamespace(node.type, symbol, checker, seen)
	}

	if (ts.isTypeQueryNode(node)) {
		return belongsToNamespace(node.exprName, symbol, checker, seen)
	}

	if (ts.isTypeReferenceNode(node)) {
		return belongsToNamespace(node.typeName, symbol, checker, seen)
	}

	if (!ts.isIdentifier(node)) {
		return false
	}

	const current = checker.getSymbolAtLocation(node)

	if (!current) {
		return false
	}

	if (current === symbol) {
		return true
	}

	const alias = current.declarations?.find(ts.isTypeAliasDeclaration)
	const aliasOfNamespace = !!alias && belongsToNamespace(alias.type, symbol, checker, seen)

	return aliasOfNamespace
}

/**
 * Добавляет известные строковые ключи индексного доступа к
 * пространству имён, включая ограничения параметров типа.
 */
const collectIndexKeys = (
	node: ts.TypeNode,
	names: string[],
	checker: ts.TypeChecker,
	seen = new Set<ts.Node>(),
): void => {
	if (seen.has(node)) {
		return
	}

	seen.add(node)
	const literalKey = ts.isLiteralTypeNode(node) && ts.isStringLiteralLike(node.literal)

	if (literalKey) {
		names.push(node.literal.text)

		return
	}

	if (ts.isUnionTypeNode(node)) {
		for (const part of node.types) {
			collectIndexKeys(part, names, checker, seen)
		}

		return
	}

	if (ts.isParenthesizedTypeNode(node)) {
		collectIndexKeys(node.type, names, checker, seen)

		return
	}

	if (ts.isTypeReferenceNode(node)) {
		const alias = checker.getSymbolAtLocation(node.typeName)?.declarations?.find(ts.isTypeAliasDeclaration)

		if (alias) {
			collectIndexKeys(alias.type, names, checker, seen)
		}
	}

	const type = checker.getTypeAtLocation(node)
	const constraint = checker.getBaseConstraintOfType(type) ?? type
	const parts = constraint.isUnion() ? constraint.types : [constraint]

	for (const part of parts) {
		if (part.isStringLiteral()) {
			names.push(part.value)
		}
	}

	if (ts.isTypeReferenceNode(node)) {
		const generic = checker
			.getSymbolAtLocation(node.typeName)
			?.declarations?.find(ts.isTypeParameterDeclaration)

		if (generic?.constraint) {
			collectIndexKeys(generic.constraint, names, checker, seen)
		}
	}
}

/**
 * Находит имена, которые модуль запрашивает через пространство
 * имён. Идентичность импорта проверяет по символу TypeScript.
 */
const namespaceMembers = (namespace: ts.NamespaceImport, checker: ts.TypeChecker, context: IContext) => {
	const names: string[] = []
	const symbol = checker.getSymbolAtLocation(namespace.name)

	/**
	 * Добавляет имена свойств выбранного пространства имён по обращениям в коде и типах.
	 */
	const collectMember = (node: ts.Node) => {
		const indexedNamespace =
			ts.isIndexedAccessTypeNode(node) && belongsToNamespace(node.objectType, symbol, checker)

		if (indexedNamespace) {
			collectIndexKeys(node.indexType, names, checker)

			return
		}

		const namespaceAccess =
			ts.isElementAccessExpression(node) && belongsToNamespace(node.expression, symbol, checker)

		if (namespaceAccess) {
			const key = stringKey(node.argumentExpression, checker)

			if (key) {
				names.push(key)
			}

			return
		}

		const qualified = ts.isQualifiedName(node) || ts.isPropertyAccessExpression(node)

		if (!qualified) {
			return
		}

		const receiver = ts.isQualifiedName(node) ? node.left : node.expression
		const ownMember =
			ts.isIdentifier(receiver) &&
			receiver.text === namespace.name.text &&
			checker.getSymbolAtLocation(receiver) === symbol

		if (ownMember) {
			names.push(ts.isQualifiedName(node) ? node.right.text : node.name.text)
		}
	}

	walk(context.source, collectMember)

	return names
}

/**
 * Находит первое имя в типе `import()` и строковые ключи при обращении к модулю по индексу.
 */
const importTypeNames = (reference: ts.ImportTypeNode, checker?: ts.TypeChecker) => {
	const names: string[] = []

	let qualifier = reference.qualifier

	while (qualifier) {
		if (!ts.isQualifiedName(qualifier)) {
			break
		}
		qualifier = qualifier.left
	}

	if (qualifier) {
		names.push(qualifier.text)
	}

	let outer: ts.TypeNode = reference

	while (ts.isParenthesizedTypeNode(outer.parent)) {
		outer = outer.parent
	}

	const access = outer.parent
	const indexed = !qualifier && ts.isIndexedAccessTypeNode(access) && access.objectType === outer

	if (indexed) {
		const key = access.indexType
		const type = checker?.getTypeAtLocation(key)

		if (type) {
			const candidates = type.isUnion() ? type.types : [type]

			for (const candidate of candidates) {
				if (candidate.isStringLiteral()) {
					names.push(candidate.value)
				}
			}
		}
	}

	return names
}

/**
 * Собирает исходные имена запрошенных экспортов, чтобы сопоставить внутренний файл с публичной точкой входа.
 */
export const requestedNames = (moduleReference: ts.Node, context: IContext) => {
	const declaration = moduleReference.parent
	const names: string[] = []
	const inline = ts.isLiteralTypeNode(declaration) && ts.isImportTypeNode(declaration.parent)

	if (inline) {
		return [...new Set(importTypeNames(declaration.parent, context.checker))]
	}

	if (ts.isImportDeclaration(declaration)) {
		const clause = declaration.importClause

		if (clause?.name) {
			names.push("default")
		}

		const namespace = clause?.namedBindings
		const checker = context.checker
		const namespaceImport = checker && namespace && ts.isNamespaceImport(namespace)

		if (namespaceImport) {
			names.push(...namespaceMembers(namespace, checker, context))
		}

		const namedImports = clause?.namedBindings && ts.isNamedImports(clause.namedBindings)

		if (namedImports) {
			for (const item of clause.namedBindings.elements) {
				names.push((item.propertyName ?? item.name).text)
			}
		}
	}

	const reexports =
		ts.isExportDeclaration(declaration) &&
		declaration.exportClause &&
		ts.isNamedExports(declaration.exportClause)

	if (reexports) {
		for (const item of declaration.exportClause.elements) {
			names.push((item.propertyName ?? item.name).text)
		}
	}

	return [...new Set(names)]
}

/**
 * Сопоставляет имена экспортов модуля с исходными символами TypeScript, раскрывая псевдонимы.
 */
export const symbols = (context: IContext) => {
	const checker = context.checker
	const module = checker?.getSymbolAtLocation(context.source)
	const result = new Map<string, ts.Symbol>()
	const resolved = checker && module

	if (resolved) {
		for (const symbol of checker.getExportsOfModule(module)) {
			const original = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
			result.set(symbol.name, original)
		}
	}

	return result
}
