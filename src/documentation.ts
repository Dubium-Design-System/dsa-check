import ts from "typescript"
import path from "node:path"
import fs from "node:fs"
import { createRequire } from "node:module"
import { TextRange, TSDocParser, TSDocConfiguration } from "@microsoft/tsdoc"
import { enabledRule, type IContext } from "./core.js"

interface IResolution {
	basedir: string
	isFile: (name: string) => boolean
	isDirectory: (name: string) => boolean
}

const defaultParser = new TSDocParser()
const requireModule = createRequire(import.meta.url)

/**
 * Отличает тег документации пакета от его упоминания внутри примера кода.
 */
export const isPackageComment = (raw: string) => {
	const candidate = raw.includes("@packageDocumentation")

	if (!candidate) {
		return false
	}

	return defaultParser.parseString(raw).docComment.modifierTagSet.hasTagName("@packageDocumentation")
}

/**
 * Возвращает функцию выбора парсера TSDoc по каталогу исходника.
 * Файлы с общей конфигурацией используют один парсер в пределах проверки.
 */
export const documentParsers = (root: string, files = new Set<string>()) => {
	const cache = new Map<string, TSDocParser>()

	/**
	 * Повторяет поиск TSDoc через тот же механизм разрешения и запоминает кандидатов.
	 * Новый файл в ближайшем пакете может заменить прежнюю конфигурацию без её изменения.
	 */
	const traceParent = (file: string, reference: string, expected: string) => {
		const resolve = requireModule("resolve") as { sync: (id: string, options: IResolution) => string }
		const target = resolve.sync(reference, {
			basedir: path.dirname(file),
			/**
			 * Запоминает проверенный путь к файлу, даже если его пока нет.
			 */
			isFile: (name) => {
				files.add(path.resolve(name))

				return ts.sys.fileExists(name)
			},
			/**
			 * Учитывает появление более близкого каталога с настройками.
			 */
			isDirectory: (name) => {
				files.add(path.resolve(name))

				return ts.sys.directoryExists(name)
			},
		})
		const changed = path.resolve(target) !== path.resolve(expected)

		if (changed) {
			throw new Error("Изменился путь к родительской конфигурации TSDoc. Повторите проверку.")
		}
	}

	/**
	 * Учитывает появление и удаление границы наследования настроек комментариев.
	 */
	const boundaryExists = (folder: string, name: string) => {
		const boundary = path.join(folder, name)
		files.add(boundary)

		return fs.existsSync(boundary)
	}

	/**
	 * Подбирает tsdoc.json для папки и запоминает результат. Останавливает
	 * поиск на границе пакета, проекта TypeScript или корневого каталога.
	 */
	const forFolder = (folder: string): TSDocParser => {
		const existing = cache.get(folder)

		if (existing) {
			return existing
		}

		const file = path.join(folder, "tsdoc.json")
		files.add(file)
		let parser = defaultParser

		if (fs.existsSync(file)) {
			const { TSDocConfigFile } = requireModule(
				"@microsoft/tsdoc-config",
			) as typeof import("@microsoft/tsdoc-config")
			const settings = TSDocConfigFile.loadFile(file)
			const invalidConfig = settings.hasErrors || settings.fileNotFound

			if (invalidConfig) {
				throw new Error("Ошибка конфигурации " + file + " " + settings.getErrorSummary())
			}

			const pending = new Set([settings])
			for (const current of pending) {
				files.add(current.filePath)
				for (const [index, parent] of current.extendsFiles.entries()) {
					traceParent(current.filePath, current.extendsPaths[index], parent.filePath)
					pending.add(parent)
				}
			}

			const configuration = new TSDocConfiguration()
			settings.configureParser(configuration)
			parser = new TSDocParser(configuration)
		} else {
			const checkParent =
				folder !== root &&
				path.dirname(folder) !== folder &&
				!boundaryExists(folder, "package.json") &&
				!boundaryExists(folder, "tsconfig.json")

			if (checkParent) {
				parser = forFolder(path.dirname(folder))
			}
		}

		cache.set(folder, parser)

		return parser
	}

	return forFolder
}

/**
 * Проверяет расположение маркеров и строк TSDoc. Передаёт
 * парсеру исходный диапазон, чтобы сохранить координаты ошибок.
 */
const inspectDocumentation = (context: IContext, range: ts.CommentRange) => {
	const source = context.source.text
	const content = source.slice(range.pos, range.end)

	if (!/^\/\*\*(?!\*)/.test(content)) {
		return
	}

	const lines = content.split(/\r?\n/)
	const before = source.slice(source.lastIndexOf("\n", range.pos - 1) + 1, range.pos)
	const after = source.slice(range.end).split("\n", 1)[0]
	const invalid =
		lines.length < 3 ||
		lines[0].trim() !== "/**" ||
		lines.at(-1)?.trim() !== "*/" ||
		!!before.trim() ||
		!!after.trim() ||
		lines.slice(1, -1).some((line) => {
			return !/^\s*\*/.test(line)
		})

	if (invalid) {
		context.report(
			"DSA-TSDOC-001",
			range.pos,
			"Разместите маркеры TSDoc на отдельных строках, а каждую строку текста начните со звёздочки.",
			undefined,
			{ reason: "comment-layout", end: range.end },
		)
	}

	if (!enabledRule(context, "DSA-TSDOC-002")) {
		return
	}

	const parsed = (context.parser ?? defaultParser).parseRange(
		TextRange.fromStringRange(source, range.pos, range.end),
	)

	for (const message of parsed.log.messages) {
		context.report(
			"DSA-TSDOC-002",
			message.textRange.pos,
			message.messageId + " · " + message.unformattedText,
			undefined,
			{ reason: message.messageId, end: message.textRange.end },
		)
	}
}

/**
 * Проверяет комментарии между токенами, включая начало списка параметров и литерала объекта.
 * Содержимое JSX и строковых литералов остаётся частью токена.
 */
export const inspectComments = (context: IContext) => {
	const { source } = context

	const containsComments = source.text.includes("/**")

	if (!containsComments) {
		return
	}

	const visited = new Set<number>()

	/**
	 * Обрабатывает диапазон один раз, даже если TypeScript вернул его для обеих границ.
	 */
	const checkRange = (range: ts.CommentRange) => {
		const skip = range.kind !== ts.SyntaxKind.MultiLineCommentTrivia || visited.has(range.pos)

		if (skip) {
			return
		}

		visited.add(range.pos)
		inspectDocumentation(context, range)
	}

	/**
	 * Обходит токены исходника без повторного входа в дерево уже разобранного комментария.
	 */
	const visit = (node: ts.Node): void => {
		const skip = ts.isJSDoc(node) || ts.isJsxText(node)

		if (skip) {
			return
		}

		if (ts.isToken(node)) {
			if (node.pos < node.getStart(source)) {
				ts.getTrailingCommentRanges(source.text, node.pos)?.forEach(checkRange)
				ts.getLeadingCommentRanges(source.text, node.pos)?.forEach(checkRange)
			}

			return
		}

		for (const child of node.getChildren(source)) {
			visit(child)
		}
	}
	visit(source)
}
