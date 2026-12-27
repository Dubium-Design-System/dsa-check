import { isUtf8 } from "node:buffer"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { validateBaseline } from "./compare.js"
import { version } from "./core.js"
import type { IOptions } from "./contracts.js"

const ignored = new Set([
	".git",
	"node_modules",
	"dist",
	"build",
	"coverage",
	"out",
	".next",
	".nuxt",
	".cache",
	".turbo",
	".vite",
	".output",
	".pnpm",
	"vendor",
])
const extensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"])

/**
 * Отбирает исходники JavaScript и TypeScript для анализа, исключая
 * декларации и файлы с признаками генерации или минификации.
 */
const supportedFile = (file: string) => {
	const extension = path.extname(file).toLowerCase()

	if (!extensions.has(extension)) {
		return false
	}

	const base = file.slice(0, -extension.length)
	const declaration = /\.d$/i.test(base) && [".ts", ".mts", ".cts"].includes(extension)
	const supported = !declaration && !/\.generated$/i.test(base) && !file.toLowerCase().endsWith(".min.js")

	return supported
}

/**
 * Обходит обычные файлы и каталоги проекта без переходов по
 * ссылкам. Возвращает относительные пути с единым разделителем.
 */
const discover = (root: string, relative = "", files: string[] = []): string[] => {
	for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
		const file = relative ? relative + "/" + entry.name : entry.name
		const traverse = entry.isDirectory() && !ignored.has(entry.name)
		const analyze = entry.isFile() && supportedFile(file)

		if (traverse) {
			discover(root, file, files)
		} else if (analyze) {
			files.push(file)
		}
	}

	return files
}

/**
 * Объединяет новые, изменённые и подготовленные к коммиту файлы для режима --changed.
 */
const readChanged = (root: string) => {
	try {
		/**
		 * Читает пути из вывода Git с нулевым разделителем, чтобы
		 * сохранить пробелы и переносы строк в именах файлов.
		 */
		const git = (parameters: string[]) => {
			return execFileSync("git", ["-C", root, ...parameters], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
				maxBuffer: 32 * 1024 * 1024,
			})
				.split("\0")
				.filter(Boolean)
		}

		const files = git(["ls-files", "-z", "--modified", "--others", "--exclude-standard", "--", "."])
		const staged = git(["diff", "--cached", "--relative", "--name-only", "--no-renames", "-z", "--", "."])

		return new Set([...files, ...staged])
	} catch {
		throw new Error("Git недоступен. Для сравнения без Git используйте --changed --since previous.json.")
	}
}

/**
 * Отклоняет значения, которые не соответствуют записи SHA-256 в отчёте.
 */
const isInvalidHash = (hash: unknown) => {
	const invalidHash = typeof hash !== "string" || !/^([a-f\d]{64})$/.test(hash)

	return invalidHash
}

/**
 * Загружает контрольные суммы из отчёта --since. Отклоняет чужой
 * проект, другую версию анализатора и повреждённые записи.
 */
const readBaseline = (filename: string, root: string) => {
	const baseline = JSON.parse(fs.readFileSync(filename, "utf8"))

	if (baseline?.version !== version) {
		throw new Error(
			"Несовместимая версия отчёта --since. Получено " +
				String(baseline?.version) +
				", требуется " +
				version +
				".",
		)
	}

	if (baseline.root !== root) {
		throw new Error("Корень проекта в отчёте --since не совпадает с " + root)
	}

	const missingHashes =
		!baseline.files ||
		Array.isArray(baseline.files) ||
		typeof baseline.files !== "object" ||
		!Object.keys(baseline.files).length ||
		Object.values(baseline.files).some(isInvalidHash)

	if (missingHashes) {
		throw new Error("В отчёте --since отсутствуют или повреждены контрольные суммы файлов.")
	}

	validateBaseline(baseline, true)

	return {
		files: baseline.files as Record<string, string>,
		settings: baseline.settings as Record<string, string> | undefined,
	}
}

/**
 * Читает исходники и выбирает файлы по пути, слою и изменениям.
 * Для каждого файла сохраняет хеш исходных байтов и отмечает ошибки кодировки UTF-8.
 * Пустая выборка после сравнения с Git или отчётом
 * допустима. Отсутствие файлов по пути и слою вызывает ошибку.
 */
export const readProject = (options: IOptions, start: number) => {
	const emptyFilter = options.path === "" || options.since === ""

	if (emptyFilter) {
		throw new Error("Укажите непустой путь.")
	}

	const root = fs.realpathSync(options.root)
	const paths = discover(root).sort()
	const discovered = performance.now()

	if (!paths.length) {
		throw new Error("В указанной папке нет проверяемых исходников.")
	}

	const previous = options.since ? readBaseline(options.since, root) : undefined
	const baseline = previous?.files
	const useGit = (options.changed || options.affected) && !baseline
	const changedFiles = useGit ? readChanged(root) : undefined
	const timings = options.timings ? { setup: 0, style: 0, react: 0, data: 0, tsdoc: 0, graph: 0 } : undefined
	const requested =
		options.path === undefined
			? undefined
			: path.relative(root, path.resolve(root, options.path)).split(path.sep).join("/")
	const outside = requested === ".." || requested?.startsWith("../") || (requested && path.isAbsolute(requested))

	if (outside) {
		throw new Error("Путь должен находиться внутри проекта.")
	}

	const invalidLayer =
		options.layer !== undefined && !["app", "pages", "components", "data", "shared"].includes(options.layer)

	if (invalidLayer) {
		throw new Error("Неизвестный слой " + options.layer)
	}

	let eligible = 0
	let readDuration = 0
	let hashDuration = 0
	const selected = new Set<string>()
	const files: Record<string, string> = {}
	const sources = new Map<string, string>()
	const invalidEncoding = new Set<string>()

	for (const file of paths) {
		const readStart = timings ? performance.now() : 0
		const bytes = fs.readFileSync(path.join(root, file))

		if (!isUtf8(bytes)) {
			invalidEncoding.add(file)
		}

		const content = bytes.toString("utf8")
		const hashStart = timings ? performance.now() : 0
		const hash = createHash("sha256").update(bytes).digest("hex")

		if (timings) {
			readDuration += hashStart - readStart
			hashDuration += performance.now() - hashStart
		}

		files[file] = hash
		sources.set(file, content)
		const matchesPath = !requested || file === requested || file.startsWith(requested + "/")
		const matchesLayer = !options.layer || file.startsWith("src/" + options.layer + "/")
		const skipFile = !matchesPath || !matchesLayer

		if (skipFile) {
			continue
		}
		eligible++
		const selectedByChanges = baseline ? baseline[file] !== hash : !changedFiles || changedFiles.has(file)

		if (selectedByChanges) {
			selected.add(file)
		}
	}

	if (options.affected) {
		const candidates = baseline ? Object.keys(baseline) : [...(changedFiles ?? [])]
		const missing = candidates.some((file) => {
			return !Object.hasOwn(files, file)
		})

		if (missing) {
			for (const file of paths) {
				selected.add(file)
			}
		}
	}

	if (!eligible) {
		throw new Error("Нет исходников по указанному пути и слою.")
	}

	if (timings) {
		Object.assign(timings, { discover: discovered - start, read: readDuration, hash: hashDuration })
	}

	return {
		root,
		paths,
		selected,
		files,
		sources,
		timings,
		invalidEncoding,
		previousSettings: previous?.settings,
	}
}

export type TSnapshot = ReturnType<typeof readProject>
