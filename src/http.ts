import ts from "typescript"
import { stringKey, unwrap } from "./ast.js"
import { externalBinding, type IContext } from "./core.js"

export const facade = "src/app/infrastructure/facade/axios/"

/**
 * Проверяет, импортируется ли сам клиент axios или его фабрика как исполняемое значение.
 */
const importsAxiosClient = (item: ts.ImportSpecifier) => {
	const clientSymbol =
		!item.isTypeOnly && ["default", "Axios", "create"].includes((item.propertyName ?? item.name).text)

	return clientSymbol
}

/**
 * Прослеживает константы до глобального объекта, чтобы отличить
 * доступ к браузерному клиенту от одноимённого локального свойства.
 */
const globalReceiver = (expression: ts.Expression, context: IContext, seen = new Set<ts.Node>()): boolean => {
	const target = unwrap(expression)
	const invalid = !ts.isIdentifier(target) || seen.has(target)

	if (invalid) {
		return false
	}

	seen.add(target)
	const declaration = context.checker?.getSymbolAtLocation(target)?.valueDeclaration
	const alias =
		declaration &&
		ts.isVariableDeclaration(declaration) &&
		declaration.initializer &&
		declaration.parent.flags & ts.NodeFlags.Const

	if (alias) {
		return globalReceiver(declaration.initializer, context, seen)
	}

	const global = /^(?:globalThis|window|self)$/.test(target.text) && externalBinding(target, context)

	return global
}

/**
 * Определяет прямое обращение к fetch или XMLHttpRequest, включая
 * псевдонимы, деструктуризацию и доступ по строковому ключу.
 */
const directHttp = (value: ts.Expression, context: IContext, seen = new Set<ts.Node>()): boolean => {
	const target = unwrap(value)

	if (seen.has(target)) {
		return false
	}

	seen.add(target)
	if (ts.isIdentifier(target)) {
		const declaration = context.checker?.getSymbolAtLocation(target)?.valueDeclaration
		const fromBinding =
			declaration &&
			ts.isBindingElement(declaration) &&
			ts.isObjectBindingPattern(declaration.parent) &&
			ts.isVariableDeclaration(declaration.parent.parent)

		if (fromBinding) {
			const owner = declaration.parent.parent.initializer
			const key = declaration.propertyName ?? declaration.name
			const property = ts.isComputedPropertyName(key)
				? stringKey(key.expression, context.checker)
				: key.getText().replace(/['"]/g, "")
			const rawClient =
				!!owner && globalReceiver(owner, context) && /^(fetch|XMLHttpRequest)$/.test(property ?? "")

			return rawClient
		}

		const constantAlias =
			declaration &&
			ts.isVariableDeclaration(declaration) &&
			declaration.initializer &&
			declaration.parent.flags & ts.NodeFlags.Const

		if (constantAlias) {
			return directHttp(declaration.initializer, context, seen)
		}

		const globalClient = /^(fetch|XMLHttpRequest)$/.test(target.text) && externalBinding(target, context)

		return globalClient
	}

	const propertyAccess = ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target)

	if (propertyAccess) {
		const key = ts.isElementAccessExpression(target)
			? stringKey(target.argumentExpression, context.checker)
			: target.name.text
		const globalHttp = /^(fetch|XMLHttpRequest)$/.test(key ?? "") && globalReceiver(target.expression, context)

		return globalHttp
	}

	return false
}

/**
 * Выявляет подключения axios и вызовы браузерных HTTP-клиентов вне каталога фасада.
 */
export const inspectHttp = (node: ts.Node, context: IContext) => {
	const file = context.file

	if (file.startsWith(facade)) {
		return
	}

	const external =
		ts.isImportEqualsDeclaration(node) &&
		!node.isTypeOnly &&
		ts.isExternalModuleReference(node.moduleReference)

	if (external) {
		const request = node.moduleReference.expression
		const directClient = ts.isStringLiteralLike(request) && request.text === "axios"

		if (directClient) {
			context.report("DSA-DATA-005", request, "Прямое подключение axios вне фасада.")
		}
	}

	const importsAxios =
		ts.isImportDeclaration(node) &&
		ts.isStringLiteral(node.moduleSpecifier) &&
		node.moduleSpecifier.text === "axios"

	if (importsAxios) {
		const clause = node.importClause
		const bindings = clause?.namedBindings
		const client =
			clause &&
			clause.phaseModifier !== ts.SyntaxKind.TypeKeyword &&
			(clause.name ||
				(bindings && (ts.isNamespaceImport(bindings) || bindings.elements.some(importsAxiosClient))))

		if (client) {
			context.report(
				"DSA-DATA-005",
				node.moduleSpecifier,
				"Прямой импорт клиента axios вне фасада. Импортируйте настроенный клиент через публичный API фасада.",
			)
		}
	}

	const invocation = ts.isCallExpression(node) || ts.isNewExpression(node)

	if (invocation) {
		const callee = node.expression
		const raw = directHttp(callee, context)
		const loadsAxios =
			ts.isCallExpression(node) &&
			(callee.kind === ts.SyntaxKind.ImportKeyword ||
				(ts.isIdentifier(callee) && callee.text === "require" && externalBinding(callee, context))) &&
			node.arguments[0] &&
			ts.isStringLiteralLike(node.arguments[0]) &&
			node.arguments[0].text === "axios"

		if (loadsAxios) {
			context.report("DSA-DATA-005", node.arguments[0], "Прямое подключение axios вне фасада.")
		}

		if (raw) {
			context.report(
				"DSA-DATA-005",
				callee,
				"Прямой HTTP-запрос. Используйте настроенный клиент в *.api.ts слоя data.",
			)
		}
	}
}
