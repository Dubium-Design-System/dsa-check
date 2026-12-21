import ts from "typescript"
import { importedValue } from "./imported-value.js"
import { dirname, resolve } from "node:path"
import { unwrap, stringKey } from "./ast.js"

/**
 * Определяет источник и исходное имя инициализатора по импорту и цепочке неизменяемых ссылок.
 */
const initializerName = (
	expression: ts.Expression,
	checker?: ts.TypeChecker,
	seen = new Set<ts.Node>(),
	member?: string,
): string | undefined => {
	const target = unwrap(expression)
	const unsupported = !checker || seen.has(target)

	if (unsupported) {
		return
	}

	seen.add(target)
	const access = ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)

	if (access) {
		const key = ts.isPropertyAccessExpression(target)
			? target.name.text
			: stringKey(target.argumentExpression, checker)
		const singleField = key && !member

		return singleField ? initializerName(target.expression, checker, seen, key) : undefined
	}

	if (!ts.isIdentifier(target)) {
		return
	}

	const binding = checker.getSymbolAtLocation(target)?.declarations?.[0]

	if (!binding) {
		return
	}

	const constant =
		ts.isVariableDeclaration(binding) && binding.initializer && binding.parent.flags & ts.NodeFlags.Const

	if (constant) {
		return initializerName(binding.initializer, checker, seen, member)
	}

	const destructuring =
		ts.isBindingElement(binding) &&
		ts.isObjectBindingPattern(binding.parent) &&
		!member &&
		!binding.dotDotDotToken &&
		!binding.initializer

	if (destructuring) {
		const owner = binding.parent.parent
		const alias =
			ts.isVariableDeclaration(owner) && owner.initializer && owner.parent.flags & ts.NodeFlags.Const

		if (alias) {
			const field = binding.propertyName ?? binding.name
			const staticName = ts.isIdentifier(field) || ts.isStringLiteralLike(field)
			const key = ts.isComputedPropertyName(field)
				? stringKey(field.expression, checker)
				: staticName
					? field.text
					: undefined

			return key ? initializerName(owner.initializer, checker, seen, key) : undefined
		}
	}

	const origin = importedValue(binding, member, checker)

	if (!origin) {
		return
	}

	const { original, source, imported } = origin
	const react = source === "react" && (original === "useState" || original === "lazy")

	if (react) {
		return original
	}

	if (original !== "useStoreInstance") {
		return
	}

	const projectPath = source.startsWith("@/") || source.startsWith("./") || source.startsWith("../")

	if (!projectPath) {
		return
	}

	const path = source.startsWith(".")
		? resolve(dirname(imported.getSourceFile().fileName), source).replaceAll("\\", "/")
		: source
	const projectHook = /^(?:@|.*\/src)\/shared\/hooks(?:\/(?:index|useStoreInstance)(?:\.[cm]?[jt]s)?)?$/.test(
		path,
	)

	return projectHook ? original : undefined
}

/**
 * Отличает вычисление значения от последовательности действий внутри краткого инициализатора.
 */
const additionalAction = (node: ts.Node): boolean => {
	if (ts.isFunctionLike(node)) {
		return false
	}

	const write =
		ts.isBinaryExpression(node) &&
		(node.operatorToken.kind === ts.SyntaxKind.CommaToken ||
			(node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
				node.operatorToken.kind <= ts.SyntaxKind.LastAssignment))
	const update =
		(ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
		(node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
	const action = write || update || ts.isDeleteExpression(node) || ts.isAwaitExpression(node)

	if (action) {
		return true
	}

	return !!ts.forEachChild(node, additionalAction)
}

/**
 * Разрешает короткую запись только для первого аргумента поддерживаемого API с допустимым телом.
 */
export const simpleInitializer = (argument: ts.Expression, body: ts.Expression, checker?: ts.TypeChecker) => {
	const call = argument.parent
	const first = ts.isCallExpression(call) && call.arguments[0] === argument

	if (!first) {
		return false
	}

	const name = initializerName(call.expression, checker)
	const unsupported = !name || additionalAction(body)

	if (unsupported) {
		return false
	}

	if (name === "useState") {
		return true
	}

	if (name === "lazy") {
		const loadsModule = ts.isCallExpression(body) && body.expression.kind === ts.SyntaxKind.ImportKeyword

		return loadsModule
	}

	if (ts.isNewExpression(body)) {
		return true
	}

	const collection = ts.isObjectLiteralExpression(body) && body.properties.length > 0

	if (!collection) {
		return false
	}

	/**
	 * Проверяет, что свойство объекта инициализирует отдельный экземпляр хранилища.
	 */
	const createsInstance = (property: ts.ObjectLiteralElementLike) => {
		const constructed = ts.isPropertyAssignment(property) && ts.isNewExpression(unwrap(property.initializer))

		return constructed
	}

	return body.properties.every(createsInstance)
}
