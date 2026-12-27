import path from "node:path"
import ts from "typescript"
import type { IOptions } from "./contracts.js"
import type { TSnapshot } from "./snapshot.js"
import type { TRule } from "./core.js"
import { compactCatalog } from "./catalog.js"
import type { documentParsers } from "./documentation.js"

/**
 * Создаёт программу TypeScript по снимку исходников. Загружает внешние типы и запрашивает таблицу
 * символов, только когда они нужны выбранным правилам. При пустой выборке сохраняет проверку синтаксиса.
 */
export const createAnalysis = (
	snapshot: TSnapshot,
	options: IOptions,
	configuration: ts.CompilerOptions,
	enabled: ReadonlySet<TRule>,
	parserFor: ReturnType<typeof documentParsers>,
) => {
	const { root, paths, selected, sources } = snapshot
	const programOptions: ts.CompilerOptions = {
		target: ts.ScriptTarget.Latest,
		types: [],
		...configuration,
		allowJs: true,
		checkJs: true,
		noEmit: true,
		noImplicitReturns: true,
		skipLibCheck: true,
		incremental: false,
		composite: false,
		tsBuildInfoFile: undefined,
	}
	const hasCandidates = selected.size > 0 || options.affected === true
	const semantic =
		hasCandidates &&
		[...enabled].some((id) => {
			return /^(DSA-STYLE-00[1236789]|DSA-REACT-|DSA-DATA-00[123]|DSA-ARCH-00[13]|DSA-TSDOC-003)/.test(id)
		})
	const localSymbols =
		hasCandidates &&
		(semantic ||
			[...enabled].some((id) => {
				return /^(DSA-STYLE-004|DSA-DATA-005|DSA-ARCH-002)$/.test(id)
			}))

	if (!semantic) {
		Object.assign(programOptions, { noLib: true, noResolve: true, types: [], lib: undefined })
	}

	const { host, countDeclarations } = createHost(snapshot, programOptions, semantic, options.compactDeclarations)
	const programStart = performance.now()
	const program = ts.createProgram(
		paths.map((file) => {
			return path.join(root, file)
		}),
		programOptions,
		host,
	)
	const requiresBindings =
		localSymbols ||
		[...sources.values()].some((content) => {
			return /\brequire\s*\(|\bfrom\s*["'](?:react|mobx-react(?:-lite)?)["']/.test(content)
		})
	const checkerStart = performance.now()
	const checker = requiresBindings ? program.getTypeChecker() : undefined

	return { program, checker, parserFor, programStart, checkerStart, bundled: countDeclarations() }
}

/**
 * Настраивает чтение исходников из снимка и подсчитывает декларации, объединённые при создании программы.
 */
const createHost = (
	snapshot: TSnapshot,
	programOptions: ts.CompilerOptions,
	semantic: boolean,
	compactDeclarations?: boolean,
) => {
	const { root, sources } = snapshot
	const host = ts.createCompilerHost(programOptions, true)
	const readFile = host.readFile
	let bundled = 0

	/**
	 * Берёт текст проекта из снимка. Для внешних файлов использует
	 * стандартное чтение и при возможности объединяет каталог деклараций.
	 */
	const readSource: ts.CompilerHost["readFile"] = (filename) => {
		const local = filename.startsWith(root + path.sep)
			? sources.get(
					filename
						.slice(root.length + 1)
						.split(path.sep)
						.join("/"),
				)
			: undefined

		if (local !== undefined) {
			return local
		}

		const content = readFile(filename)
		const skipCatalog = !content || compactDeclarations === false

		if (skipCatalog) {
			return content
		}

		const catalog = compactCatalog(filename, content, programOptions, readFile)

		if (!catalog) {
			return content
		}

		bundled += catalog.count

		return catalog.source
	}
	host.readFile = readSource

	/**
	 * Задаёт корень проекта для разрешения путей независимо от каталога запуска команды.
	 */
	const currentDirectory = () => {
		return root
	}
	host.getCurrentDirectory = currentDirectory

	const getSource = host.getSourceFile
	const fastDeclarations = semantic && compactDeclarations !== false

	if (fastDeclarations) {
		/**
		 * Сохраняет полный разбор значимых тегов во внешних декларациях. В
		 * остальных внешних декларациях ограничивает разбор JSDoc сведениями о типах.
		 */
		const loadDeclaration: ts.CompilerHost["getSourceFile"] = (filename, language, onError, shouldCreate) => {
			const externalDeclaration =
				/\.d\.[cm]?ts$/i.test(filename) && filename.replaceAll("\\", "/").includes("/node_modules/")

			if (externalDeclaration) {
				const text = host.readFile(filename)

				if (text !== undefined) {
					const settings = typeof language === "number" ? { languageVersion: language } : language
					const keepTags = /@(deprecated|inheritDoc|inheritdoc|overload|typedef|callback)\b/.test(text)
					const mode = keepTags ? ts.JSDocParsingMode.ParseAll : ts.JSDocParsingMode.ParseForTypeInfo

					return ts.createSourceFile(filename, text, { ...settings, jsDocParsingMode: mode }, false)
				}
			}

			return getSource(filename, language, onError, shouldCreate)
		}
		host.getSourceFile = loadDeclaration
	}

	/**
	 * Возвращает число объединённых деклараций после загрузки модулей компилятором.
	 */
	const countDeclarations = () => {
		return bundled
	}

	return { host, countDeclarations }
}
