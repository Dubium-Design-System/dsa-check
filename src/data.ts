import ts from "typescript"
import { inData, entry } from "./data-paths.js"
import path from "node:path"
import { enabledRule, type IContext } from "./core.js"
import { inspectDtoUsage } from "./dto.js"
import { facade, inspectHttp } from "./http.js"

const dtoPath = /\.dto\.[cm]?[jt]sx?$/

/**
 * Определяет владельца типа по объявлению, включая значение, полученное через индекс пространства имён.
 */
const isProduct = (node: ts.Node, context: IContext) => {
	const name = node.getText().split(".").at(-1) ?? ""
	let symbol = ts.isIndexedAccessTypeNode(node)
		? context.checker?.getTypeAtLocation(node).getSymbol()
		: context.checker?.getSymbolAtLocation(node)

	if (symbol && symbol.flags & ts.SymbolFlags.TypeParameter) {
		return false
	}

	if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
		symbol = context.checker?.getAliasedSymbol(symbol)
	}

	const definition = symbol?.declarations?.[0]?.getSourceFile().fileName

	if (definition?.includes("/node_modules/")) {
		return false
	}

	if (definition?.includes("/src/data/")) {
		return true
	}

	const technical =
		definition?.includes("/src/shared/") || /^(?:[IT])?(?:HTML.*|\w*Props|\w*Attributes|\w*Styles)$/.test(name)

	if (technical) {
		return false
	}

	const productName = /^[IT][A-Z]/.test(name)

	return productName
}

/**
 * Отличает объект пространства имён модуля от экспортированной модели, включая псевдонимы typeof.
 */
const moduleType = (node: ts.TypeNode, checker?: ts.TypeChecker): boolean => {
	const candidate =
		checker &&
		(ts.isTypeQueryNode(node) ||
			ts.isTypeReferenceNode(node) ||
			ts.isImportTypeNode(node) ||
			ts.isParenthesizedTypeNode(node) ||
			ts.isIndexedAccessTypeNode(node))

	if (!candidate) {
		return false
	}

	const symbol = checker.getTypeAtLocation(node).getSymbol()
	const source = !!symbol?.declarations?.some(ts.isSourceFile)

	return source
}

/**
 * Проверяет происхождение индексируемого типа и сохраняет проверку свойств конкретной модели.
 */
const indexedContract = (node: ts.TypeNode, context: IContext): boolean => {
	if (ts.isIndexedAccessTypeNode(node)) {
		if (moduleType(node.objectType, context.checker)) {
			return isProduct(node, context)
		}

		return indexedContract(node.objectType, context)
	}

	if (ts.isArrayTypeNode(node)) {
		return indexedContract(node.elementType, context)
	}

	if (ts.isTypeOperatorNode(node)) {
		return indexedContract(node.type, context)
	}

	if (ts.isParenthesizedTypeNode(node)) {
		return indexedContract(node.type, context)
	}

	const combined = ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)

	if (combined) {
		return node.types.some((part) => {
			return indexedContract(part, context)
		})
	}

	if (moduleType(node, context.checker)) {
		return false
	}

	if (ts.isImportTypeNode(node)) {
		return node.qualifier ? isProduct(node.qualifier, context) : false
	}

	if (ts.isTypeQueryNode(node)) {
		return isProduct(node.exprName, context)
	}

	if (!ts.isTypeReferenceNode(node)) {
		return false
	}

	const utilityType =
		/^(Pick|Omit|Readonly|Partial|Required|NonNullable|Array|ReadonlyArray)$/.test(node.typeName.getText()) &&
		node.typeArguments?.length

	if (utilityType) {
		return indexedContract(node.typeArguments[0], context)
	}

	return isProduct(node.typeName, context)
}

/**
 * Проверяет обращения к типам модели, открытые DTO и прямые HTTP-запросы в исходниках приложения.
 */
export const inspectData = (node: ts.Node, context: IContext) => {
	const file = context.file

	if (!file.startsWith("src/")) {
		return
	}

	const outerAccess =
		ts.isIndexedAccessTypeNode(node) &&
		!ts.isIndexedAccessTypeNode(node.parent) &&
		enabledRule(context, "DSA-DATA-002")

	if (outerAccess) {
		const productContract = indexedContract(node.objectType, context)

		if (productContract) {
			context.report(
				"DSA-DATA-002",
				node,
				"Используйте самостоятельный тип владельца вместо " + node.getText() + ".",
			)
		}
	}

	if (enabledRule(context, "DSA-DATA-003")) {
		inspectDtoUsage(node, context)
	}

	if (enabledRule(context, "DSA-DATA-005")) {
		inspectHttp(node, context)
	}
}

/**
 * Группирует файлы данных по модулю и роли. Проверяет расположение
 * группы и отмечает продуктовые файлы за пределами слоя data.
 */
export const inspectStructure = (contexts: Map<string, IContext>) => {
	const roles: Record<string, string> = {
		schema: "schema",
		dto: "dto",
		store: "model",
		api: "api",
		mapper: "mapper",
		types: "types",
		vm: "model",
		mock: "mock",
	}
	const entries = new Set(
		[...contexts.keys()].filter(entry).map((file) => {
			return path.posix.dirname(file)
		}),
	)
	const buckets = new Map<string, IContext[]>()

	for (const [file, context] of contexts) {
		if (!file.startsWith("src/")) {
			continue
		}

		const role = /\.([^.\/]+)\.[cm]?[jt]sx?$/.exec(file)?.[1]
		const unknownRole = !role || !Object.hasOwn(roles, role)

		if (unknownRole) {
			continue
		}

		if (!inData(file)) {
			const formSchema = role === "schema" && file.includes("/forms/")

			const localRole = formSchema || ["types", "mock"].includes(role)

			if (localRole) {
				continue
			}
			context.report(
				"DSA-DATA-004",
				0,
				"Проверьте размещение файла роли " +
					role +
					" за пределами data. Продуктовый контракт должен находиться у владельца данных.",
			)
			continue
		}

		const folder = path.posix.dirname(file)
		let module = entries.has(folder)
			? folder
			: folder.replace(/\/(?:api|model|schema|dto|types|mapper|mock)$/, "")

		for (let owner = module; owner.split("/").length >= 3; owner = path.posix.dirname(owner)) {
			if (entries.has(owner)) {
				module = owner
				break
			}
		}

		const key = module + "/" + role
		const group = buckets.get(key) ?? []
		group.push(context)
		buckets.set(key, group)
	}

	for (const [key, files] of buckets) {
		const role = path.posix.basename(key)
		const expected = path.posix.dirname(key) + "/" + roles[role]

		for (const context of files) {
			const folder = path.posix.dirname(context.file)
			const misplaced =
				((files.length > 1 || role === "vm" || role === "mock") && folder !== expected) ||
				(files.length === 1 && folder !== path.posix.dirname(expected) && folder !== expected)

			if (misplaced) {
				context.report(
					"DSA-DATA-004",
					0,
					"Разместите файлы роли " + role + " в " + expected + "/ внутри этого модуля.",
				)
			}
		}
	}
}

/**
 * Выделяет импорт клиента фасада по исходному имени с учётом переименования и импорта типов.
 */
const receivesHttpClient = (item: ts.ImportSpecifier) => {
	const receivesClient =
		!item.isTypeOnly &&
		/^(api|client|http|axios|axiosInstance|httpClient)$/.test((item.propertyName ?? item.name).text)

	return receivesClient
}

/**
 * Проверяет получателя клиента HTTP-фасада и выявляет экспорт всех типов DTO через публичную точку входа.
 */
export const inspectImport = (context: IContext, target: string, moduleReference: ts.Node, typeOnly: boolean) => {
	const file = context.file

	if (!file.startsWith("src/")) {
		return
	}

	const isFacade = target.startsWith(facade)
	const forbiddenClient =
		isFacade &&
		!file.startsWith(facade) &&
		!typeOnly &&
		!(inData(file) && /\.api\./.test(file)) &&
		!file.startsWith("src/app/infrastructure/adapter/")

	if (forbiddenClient) {
		const parent = moduleReference.parent
		const importsClient =
			!(ts.isImportDeclaration(parent) && !parent.importClause) &&
			(!ts.isImportDeclaration(parent) ||
				!!parent.importClause?.name ||
				!parent.importClause?.namedBindings ||
				!ts.isNamedImports(parent.importClause.namedBindings) ||
				parent.importClause.namedBindings.elements.some(receivesHttpClient))

		if (importsClient) {
			context.report(
				"DSA-DATA-005",
				moduleReference,
				"Клиент фасада используют для запросов в data/*.api.ts. Перенесите запрос к владельцу API.",
			)
		}
	}

	const opensContracts =
		inData(file) &&
		entry(file) &&
		dtoPath.test(target) &&
		ts.isExportDeclaration(moduleReference.parent) &&
		!moduleReference.parent.exportClause

	if (opensContracts) {
		context.report("DSA-DATA-003", moduleReference, "Переэкспорт * открывает DTO за границами модуля.")
	}
}
