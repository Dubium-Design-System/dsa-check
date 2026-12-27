import path from "node:path"
import ts from "typescript"
import { unwrap } from "./ast.js"
import { externalBinding, type IContext } from "./core.js"

/**
 * Загружает настройки разрешения модулей проекта и дополняет их
 * базовым путём к src. Сообщает об ошибках чтения конфигурации.
 */
export const optionsFor = (root: string, settings = new Set<string>()): ts.CompilerOptions => {
	const options: ts.CompilerOptions = {
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		allowJs: true,
		jsx: ts.JsxEmit.Preserve,
		paths: { "@/*": [path.join(root, "src/*")] },
	}
	/**
	 * Учитывает и отсутствующие кандидаты. Новый пакет ближе к проекту может изменить разрешение extends.
	 */
	const fileExists = (name: string) => {
		settings.add(path.resolve(name))

		return ts.sys.fileExists(name)
	}

	/**
	 * Запоминает каталоги поиска, в том числе пока отсутствующие node_modules.
	 */
	const directoryExists = (name: string) => {
		settings.add(path.resolve(name))

		return ts.sys.directoryExists(name)
	}
	const file = ["tsconfig.app.json", "tsconfig.json", "jsconfig.json"]
		.map((name) => {
			return path.join(root, name)
		})
		.find(fileExists)

	if (!file) {
		return options
	}

	/**
	 * Запоминает файлы, которые TypeScript читает при раскрытии цепочки extends.
	 */
	const readFile = (name: string) => {
		const result = ts.sys.readFile(name)

		if (result !== undefined) {
			settings.add(path.resolve(name))
		}

		return result
	}
	const configuration = ts.readConfigFile(file, readFile)

	if (configuration.error) {
		throw new Error(ts.flattenDiagnosticMessageText(configuration.error.messageText, "\n"))
	}

	const parsed = ts.parseJsonConfigFileContent(
		configuration.config,
		{ ...ts.sys, readFile, fileExists, directoryExists },
		root,
		{},
		file,
	)

	/**
	 * Отделяет ошибки настройки от сообщений о пустом наборе входных файлов и устаревших параметрах.
	 */
	const blocksConfiguration = (error: ts.Diagnostic) => {
		const relevantError = ![18002, 18003, 5101].includes(error.code)

		return relevantError
	}

	const configurationError = parsed.errors.find(blocksConfiguration)

	if (configurationError) {
		throw new Error(ts.flattenDiagnosticMessageText(configurationError.messageText, "\n"))
	}

	return { ...options, ...parsed.options, paths: { ...options.paths, ...parsed.options.paths } }
}

/**
 * Извлекает узел с путём модуля из импорта, реэкспорта, запроса типа или вызова загрузчика.
 */
export const dependency = (node: ts.Node, context: IContext) => {
	const isStaticModule = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)

	if (isStaticModule) {
		return node.moduleSpecifier
	}

	const isExternalAlias =
		ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)

	if (isExternalAlias) {
		return node.moduleReference.expression
	}

	const isTypeReference = ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)

	if (isTypeReference) {
		return node.argument.literal
	}

	if (!ts.isCallExpression(node)) {
		return
	}

	const loader = unwrap(node.expression)
	const isRuntimeImport =
		loader.kind === ts.SyntaxKind.ImportKeyword ||
		(ts.isIdentifier(loader) && loader.text === "require" && externalBinding(loader, context))

	if (isRuntimeImport) {
		const argument = node.arguments[0]

		return argument && unwrap(argument)
	}
}

/**
 * Определяет, передаёт ли зависимость исключительно типы. Смешанный импорт учитывает как доступ к значениям.
 */
export const typeOnly = (moduleReference: ts.Node) => {
	const parent = moduleReference.parent

	if (ts.isImportDeclaration(parent)) {
		const clause = parent.importClause
		const bindings = clause?.namedBindings
		const typeImport =
			clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
			!!(
				bindings &&
				!clause?.name &&
				ts.isNamedImports(bindings) &&
				bindings.elements.length &&
				bindings.elements.every((element) => {
					return element.isTypeOnly
				})
			)

		return typeImport
	}

	if (ts.isExportDeclaration(parent)) {
		const clause = parent.exportClause
		const typeExport =
			parent.isTypeOnly ||
			!!(
				clause &&
				ts.isNamedExports(clause) &&
				clause.elements.length &&
				clause.elements.every((element) => {
					return element.isTypeOnly
				})
			)

		return typeExport
	}

	const typeReference = ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)

	return typeReference
}
