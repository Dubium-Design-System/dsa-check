import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

const entryPattern = /^export \{ default as ([A-Za-z_$][\w$]*) \} from "\.\/\1\.js";\r?$/gm
const declarationPattern =
	/^(import type \{ ([A-Za-z_$][\w$]*) \} from "\.\/[\w.-]+\.js";)\s*((?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*)?export declare const ([A-Za-z_$][\w$]*): (\(\{[\w$:.,\s]+\}: \2\) => import\("[\w@./-]+"\)(?:\.[\w$]+)+);)\s*export default \4;\s*$/

/**
 * Проверяет, можно ли объединить каталог без изменения способа
 * разрешения модулей. Возвращает заголовок и список экспортов.
 */
const readCatalog = (filename: string, source: string, options: ts.CompilerOptions) => {
	const unsupported =
		source.length < 24576 ||
		!filename.endsWith(".d.ts") ||
		!filename.replaceAll("\\", "/").includes("/node_modules/") ||
		options.moduleSuffixes ||
		options.rootDirs ||
		options.preserveSymlinks

	if (unsupported) {
		return
	}

	const entries = [...source.matchAll(entryPattern)]

	if (entries.length < 512) {
		return
	}

	const header = source.slice(0, entries[0].index)
	const extraStatements = source.slice(header.length).replace(entryPattern, "").trim() || header.includes("///")

	if (extraStatements) {
		return
	}

	return { header, entries }
}

/**
 * Собирает занятые имена из заголовка. Отказывается от
 * объединения, если встречает неподдерживаемое объявление.
 */
const collectHeaderNames = (filename: string, header: string) => {
	const declaration = ts.createSourceFile(filename, header, ts.ScriptTarget.Latest, true)
	const names = new Set<string>()
	const reexports = new Set<string>()

	for (const statement of declaration.statements) {
		const typeList =
			ts.isTypeAliasDeclaration(statement) &&
			ts.isUnionTypeNode(statement.type) &&
			statement.type.types.every(ts.isLiteralTypeNode)

		if (typeList) {
			names.add(statement.name.text)
			continue
		}

		const notTypeExport =
			!ts.isExportDeclaration(statement) ||
			!statement.isTypeOnly ||
			!statement.moduleSpecifier ||
			!statement.exportClause ||
			!ts.isNamedExports(statement.exportClause)

		if (notTypeExport) {
			return
		}

		for (const item of statement.exportClause.elements) {
			reexports.add(item.name.text)
		}
	}

	return { names, reexports }
}

/**
 * Объединяет однотипные объявления внешнего пакета в памяти, чтобы компилятор читал меньше файлов.
 * Возвращает `undefined`, если объединение может изменить имена или разрешение путей.
 * В этом случае TypeScript загружает исходные файлы пакета.
 */
export const compactCatalog = (
	filename: string,
	source: string,
	options: ts.CompilerOptions,
	read: (file: string) => string | undefined,
) => {
	const catalog = readCatalog(filename, source, options)

	if (!catalog) {
		return
	}

	const { entries, header } = catalog
	const headerNames = collectHeaderNames(filename, header)

	if (!headerNames) {
		return
	}

	const { names, reexports } = headerNames
	const folder = path.dirname(filename)
	const siblings = new Set(
		fs
			.readdirSync(folder, { withFileTypes: true })
			.filter((entry) => {
				return entry.isFile()
			})
			.map((entry) => entry.name),
	)
	const imports = new Map<string, string>()
	const signatures = new Map<string, string>()
	const constants: string[] = []

	for (const [, name] of entries) {
		const leaf = name + ".d.ts"
		const conflictingName =
			names.has(name) ||
			reexports.has(name) ||
			!siblings.has(leaf) ||
			siblings.has(name + ".ts") ||
			siblings.has(name + ".tsx") ||
			imports.has(name)

		if (conflictingName) {
			return
		}

		const text = read(path.join(folder, leaf))

		if (!text || text.length > 4096) {
			return
		}

		const record = declarationPattern.exec(text)
		const invalidLeaf = !record || record[4] !== name || names.has(record[2]) || record[2] === name

		if (invalidLeaf) {
			return
		}

		const [, importLine, parameter, body, , signature] = record
		const conflictingImport = imports.has(parameter) && imports.get(parameter) !== importLine

		if (conflictingImport) {
			return
		}

		imports.set(parameter, importLine)
		names.add(name)
		let alias = signatures.get(signature)

		if (!alias) {
			alias = "__DsaCatalogSignature" + signatures.size
			signatures.set(signature, alias)
		}

		const tags = body.startsWith("/**") && body.slice(0, body.indexOf("*/")).includes("@")
		constants.push(tags ? body : body.slice(0, body.lastIndexOf(signature)) + alias + ";")
	}

	for (const alias of signatures.values()) {
		const collision = names.has(alias) || reexports.has(alias) || imports.has(alias) || header.includes(alias)

		if (collision) {
			return
		}
	}

	const types = Array.from(signatures, ([signature, alias]) => {
		return "type " + alias + " = " + signature + ";"
	})

	return { source: [header, ...imports.values(), ...types, ...constants].join("\n"), count: constants.length }
}
