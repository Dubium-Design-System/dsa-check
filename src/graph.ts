import path from "node:path"
import ts from "typescript"
import { inspectCycles } from "./cycles.js"
import { walk } from "./ast.js"
import { type TRule, type IContext } from "./core.js"
import { requestedNames, symbols } from "./exports.js"
import { dependency, typeOnly, optionsFor } from "./modules.js"
import { inspectBoundary, type IEdge } from "./boundaries.js"
import { entry as isEntryFile } from "./data-paths.js"
import { inspectImport, inspectStructure } from "./data.js"

/**
 * Определяет модуль файла по ближайшей вложенной точке входа или первому каталогу внутри слоя.
 */
const moduleOf = (file: string, entries: Set<string>) => {
	const [, layer, domain] = file.split("/")
	const unknownModule = !["data", "components", "pages", "shared"].includes(layer) || !domain

	if (unknownModule) {
		return ""
	}

	let folder = path.posix.dirname(file)
	const base = "src/" + layer + "/" + domain

	while (folder.startsWith(base + "/")) {
		if (entries.has(folder)) {
			return folder
		}

		folder = path.posix.dirname(folder)
	}

	return base
}

const layers = ["app", "pages", "components", "data", "shared"]

/**
 * Проверяет направление зависимости между известными слоями и
 * ограничения для компонентов отображения с учётом HTTP-фасада.
 */
const forbidden = (file: string, target: string) => {
	const outsideSource = !file.startsWith("src/") || !target.startsWith("src/")

	if (outsideSource) {
		return false
	}

	const [, from, owner, role] = file.split("/")
	const [, to, destination, targetRole] = target.split("/")
	const unknownLayer = !layers.includes(from) || !layers.includes(to)

	if (unknownLayer) {
		return false
	}

	const usesAxiosFacade =
		from === "data" && /^src\/app\/infrastructure\/facade\/axios\/index\.[cm]?[jt]sx?$/.test(target)

	if (usesAxiosFacade) {
		return false
	}

	const crossesViewBoundary =
		from === "components" &&
		role === "ui" &&
		to === "components" &&
		(owner !== destination || targetRole === "widgets")

	if (crossesViewBoundary) {
		return true
	}

	return layers.indexOf(from) > layers.indexOf(to)
}

/**
 * Различает разрешённый импорт типов модели и запрещённый
 * доступ к классу хранилища или значениям слоя data из UI.
 */
const importsStoreOrValue = (context: IContext, destination: IContext, moduleReference: ts.Node) => {
	const file = context.file
	const target = destination.file
	const viewData =
		file.startsWith("src/components/") && file.split("/")[3] === "ui" && target.startsWith("src/data/")

	if (!viewData) {
		return false
	}

	if (!typeOnly(moduleReference)) {
		return true
	}

	const names = requestedNames(moduleReference, context)

	if (!names.length) {
		return false
	}

	const exportsByName = symbols(destination)

	/**
	 * Выявляет ссылку на класс хранилища даже при импорте только его типа.
	 */
	const isStoreClass = (name: string) => {
		const original = exportsByName.get(name)
		const storeClass =
			!!original && /Store$/.test(original.name) && !!original.declarations?.some(ts.isClassDeclaration)

		return storeClass
	}

	return names.some(isStoreClass)
}

/**
 * Определяет, относится ли неразрешённый путь к локальным исходникам с учётом псевдонимов проекта.
 */
const isLocalSource = (specifier: string, options: ts.CompilerOptions, root: string, file: string) => {
	const candidates: string[] = []
	if (specifier.startsWith(".")) {
		candidates.push(path.resolve(root, path.dirname(file), specifier))
	}

	// Старые проекты задают базу явно, новые используют каталог исходного tsconfig.
	const directory =
		["baseUrl", "pathsBasePath"]
			.map((key) => {
				return options[key]
			})
			.find((value) => {
				return typeof value === "string"
			}) ?? root
	for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
		const [start, end] = pattern.split("*")
		const match =
			end === undefined
				? specifier === pattern
				: pattern !== "*" &&
					specifier.startsWith(start) &&
					specifier.endsWith(end) &&
					specifier.length >= start.length + end.length
		if (!match) {
			continue
		}

		const wildcard = specifier.slice(start.length, specifier.length - (end?.length ?? 0))
		for (const target of targets) {
			candidates.push(path.resolve(directory, target.split("*").join(wildcard)))
		}
	}
	const resource =
		/\.(?:css|s[ac]ss|less|styl|svg|png|apng|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|eot|otf|json|ya?ml|html?|md|txt|pdf|mp[34]|wav|webm|wasm|xml|csv|graphql|gql)$/i.test(
			specifier,
		)

	const asset = resource && candidates.some(ts.sys.fileExists)
	const missingLocal = candidates.length > 0 && !asset

	return missingLocal
}

/**
 * Проверяет направление импорта. Возвращает путь модуля, если допустимая зависимость обходит его точку входа.
 */
const inspectDirection = (
	context: IContext,
	destination: IContext,
	moduleReference: ts.StringLiteralLike,
	entries: Set<string>,
) => {
	const file = context.file
	const target = destination.file
	const viewImport = importsStoreOrValue(context, destination, moduleReference)
	const sourceOwner = moduleOf(file, entries)
	const targetOwner = moduleOf(target, entries)
	const across = targetOwner !== sourceOwner
	const pages = across && file.startsWith("src/pages/") && target.startsWith("src/pages/")
	const invalidDependency = forbidden(file, target) || viewImport || pages

	const exposed = isEntryFile(target)
	const internal =
		across &&
		targetOwner &&
		!exposed &&
		file.startsWith("src/") &&
		!(target.startsWith("src/pages/") && /\/(?:page|[^/]+\.page)\.[cm]?[jt]sx?$/.test(target)) &&
		target !== targetOwner
	const bypass = !invalidDependency && internal

	if (invalidDependency) {
		context.report(
			"DSA-ARCH-001",
			moduleReference,
			viewImport
				? "Компонент отображения может импортировать из data только публичные типы моделей."
				: pages
					? "Независимые страницы не могут импортировать друг друга. Вынесите общую часть из " +
						targetOwner +
						"."
					: "Запрещено направление зависимости " + file + " → " + target + ".",
		)
	}

	return bypass ? targetOwner : undefined
}

/**
 * Собирает каталоги и файлы публичных точек входа, чтобы определить владельца каждого импорта.
 */
const collectEntries = (contexts: Map<string, IContext>) => {
	const entries = new Set<string>()
	const entryFiles = new Map<string, IContext>()

	for (const [file, context] of contexts) {
		if (isEntryFile(file)) {
			const folder = path.posix.dirname(file)
			entries.add(folder)
			entryFiles.set(folder, context)
		}
	}

	return { entries, entryFiles }
}

/**
 * Включает прямых и транзитивных потребителей. Обход Set охватывает добавленные узлы
 * один раз даже при цикле. Неполный граф требует проверки всего проекта.
 */
const expandConsumers = (graph: Map<string, IEdge[]>, selected: Set<string>, incomplete: boolean) => {
	const incoming = new Map<string, Set<string>>()

	for (const [file, edges] of graph) {
		if (incomplete) {
			selected.add(file)
			continue
		}
		for (const { target } of edges) {
			const owners = incoming.get(target) ?? new Set<string>()
			owners.add(file)
			incoming.set(target, owners)
		}
	}
	for (const file of selected) {
		for (const consumer of incoming.get(file) ?? []) {
			selected.add(consumer)
		}
	}
}

/**
 * Строит граф локальных зависимостей всего проекта, запускает
 * выбранные проверки границ и циклов и возвращает неразрешённые пути.
 */
export const inspectGraph = (
	root: string,
	contexts: Map<string, IContext>,
	selected: Set<string>,
	options = optionsFor(root),
	enabled?: ReadonlySet<TRule>,
	affected = false,
) => {
	if (enabled?.has("DSA-DATA-004") ?? true) {
		inspectStructure(contexts)
	}

	const checkDirections = enabled?.has("DSA-ARCH-001") ?? true
	const checkBoundaries = enabled?.has("DSA-ARCH-003") ?? true
	const checkImports = !enabled || enabled.has("DSA-DATA-003") || enabled.has("DSA-DATA-005")
	const checkCycles = enabled?.has("DSA-ARCH-002") ?? true
	const needsOwners = checkDirections || checkBoundaries
	const { entries, entryFiles } = collectEntries(contexts)
	const boundaries: Array<() => void> = []
	const graph = new Map<string, IEdge[]>()

	const cache = ts.createModuleResolutionCache(
		root,
		(value) => {
			return value
		},
		options,
	)
	const unresolved: string[] = []

	for (const [file, context] of contexts) {
		const edges: IEdge[] = []
		graph.set(file, edges)

		/**
		 * Добавляет ребро для локальной зависимости и проверяет допустимость
		 * импорта. Проверку замены пути откладывает до завершения графа.
		 */
		const visitDependency = (node: ts.Node) => {
			const moduleReference = dependency(node, context)
			const missingSpecifier = !moduleReference || !ts.isStringLiteralLike(moduleReference)

			if (missingSpecifier) {
				return
			}

			const specifier = moduleReference.text.split("?")[0]
			const resolved = ts.resolveModuleName(
				specifier,
				path.join(root, file),
				options,
				ts.sys,
				cache,
			).resolvedModule

			if (!resolved) {
				if (isLocalSource(specifier, options, root, file)) {
					unresolved.push(file + " → " + specifier)
				}

				return
			}

			const target = path.relative(root, resolved.resolvedFileName).split(path.sep).join("/")
			const destination = contexts.get(target)

			if (!destination) {
				return
			}

			edges.push({ target, moduleReference })

			if (checkImports) {
				inspectImport(context, target, moduleReference, typeOnly(moduleReference))
			}

			if (!needsOwners) {
				return
			}

			const targetOwner = inspectDirection(context, destination, moduleReference, entries)
			const needsBoundaryCheck = checkBoundaries && targetOwner

			if (needsBoundaryCheck) {
				boundaries.push(() => {
					inspectBoundary(root, context, moduleReference, destination, targetOwner, entryFiles, graph)
				})
			}
		}

		walk(context.source, visitDependency)
	}

	for (const check of boundaries) {
		check()
	}

	if (affected) {
		expandConsumers(graph, selected, unresolved.length > 0)
	}

	if (checkCycles) {
		inspectCycles(graph, contexts, selected)
	}

	return unresolved
}
