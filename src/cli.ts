#!/usr/bin/env node
import { compare } from "./compare.js"
import { parseArgs } from "node:util"
import { checkProject, rules, version, explain, type TRule } from "./index.js"
import { ruleCoverage } from "./registry.js"
import { agentOutput, pageOptions } from "./agent.js"
import { formatReport, selectDiagnostics } from "./format.js"

const help = [
	"Использование: dsa-check [check] [каталог] [параметры]",
	"  --format text|json|markdown|ai|agent   Формат вывода",
	"  --limit N --offset N            Страница agent, по умолчанию 10 с позиции 0",
	"  --only ID[,ID]                 Только выбранные правила",
	"  --exclude ID[,ID]              Исключить правила",
	"  --explain ID                   Назначение, источник и рекомендация",
	"  --summary                      Статистика без списка замечаний",
	"  --local-settings              Снимок настроек для локальной сверки с --format agent --summary",
	"  --affected                    Изменённые файлы и их потребители",
	"  --changed                     Изменённые файлы Git и новые файлы",
	"  --compare before.json           Изменения диагностик полного отчёта (agent, json)",
	"  --since previous.json         Сравнение с отчётом вместо Git",
	"  --fix                         Исправить скобки, простые возвраты и интервал перед return",
	"  --strict                      Учитывать предупреждения при выходе",
	"  --coverage                    Реестр формальных и ручных проверок",
	"  --list-rules                  Показать правила",
	"  --path путь                   Файл или каталог внутри проекта",
	"  --layer слой                  app, pages, components, data или shared",
	"  --diagnostic номер|id         Подробности одного замечания",
	"  --timings                     Время групп проверок в миллисекундах",
	"  --version                      Версия анализатора",
	"  --verbose                      Подробности для --format ai",
	"  --fix-dry-run                  Показать правки без записи",
	"  --help                        Справка",
].join("\n")

/**
 * Приводит идентификатор к регистру реестра и отклоняет неизвестное правило.
 */
const parseRule = (id: string) => {
	const rule = id.trim().toUpperCase()

	if (!Object.hasOwn(rules, rule)) {
		throw new Error("Неизвестное правило " + id)
	}

	return rule as TRule
}

/**
 * Собирает идентификаторы правил из повторных параметров и списков через
 * запятую. Сохраняет отсутствие параметра для выбора правил по умолчанию.
 */
const parseRules = (values?: string[]) => {
	return values
		?.flatMap((value) => {
			return value.split(",")
		})
		.map(parseRule)
}

/**
 * Передаёт Node.js список допустимых параметров. Сохраняет все вхождения, чтобы обнаружить повторы.
 */
const readArguments = () => {
	return parseArgs({
		tokens: true,
		allowPositionals: true,
		options: {
			format: { type: "string", default: "text" },
			limit: { type: "string" },
			offset: { type: "string" },
			only: { type: "string", multiple: true },
			exclude: { type: "string", multiple: true },
			explain: { type: "string" },
			summary: { type: "boolean" },
			"local-settings": { type: "boolean" },
			affected: { type: "boolean" },
			changed: { type: "boolean" },
			compare: { type: "string" },
			since: { type: "string" },
			fix: { type: "boolean" },
			"fix-dry-run": { type: "boolean" },
			version: { type: "boolean", short: "v" },
			path: { type: "string" },
			layer: { type: "string" },
			diagnostic: { type: "string" },
			timings: { type: "boolean" },
			verbose: { type: "boolean" },
			strict: { type: "boolean" },
			coverage: { type: "boolean" },
			"list-rules": { type: "boolean" },
			help: { type: "boolean", short: "h" },
		},
	})
}

type TCommandValues = ReturnType<typeof readArguments>["values"]

/**
 * Разбирает аргументы команды и отклоняет несовместимые флаги до чтения проекта.
 */
const parseCommand = () => {
	const { positionals, values, tokens } = readArguments()
	const modes = ["help", "version", "list-rules", "explain", "coverage"]
	const seen = new Set<string>()

	for (const token of tokens) {
		if (token.kind !== "option") {
			continue
		}

		const repeated = seen.has(token.name) && !["only", "exclude"].includes(token.name)

		if (repeated) {
			throw new Error("Повтор параметра --" + token.name)
		}

		seen.add(token.name)
	}

	const only = parseRules(values.only)
	const exclude = parseRules(values.exclude)
	const modesUsed = modes.filter((mode) => {
		return seen.has(mode)
	})

	if (modesUsed.length > 1) {
		throw new Error("Выберите один режим справки, версии, списка или объяснения правил.")
	}

	const formats = modesUsed.length ? ["text", "json"] : ["text", "json", "markdown", "ai", "agent"]
	const invalidFormat = !formats.includes(values.format)

	if (invalidFormat) {
		throw new Error('Неподдерживаемый формат "' + values.format + '". Допустимы ' + formats.join(", ") + ".")
	}

	/**
	 * Отличает параметры проверки от параметров, доступных в справочном режиме.
	 */
	const isCheckOption = (name: string) => {
		const checkOption = !modes.includes(name) && name !== "format"

		return checkOption
	}

	const incompatibleFlags = modesUsed.length && [...seen].some(isCheckOption)

	if (incompatibleFlags) {
		throw new Error("Параметры проверки несовместимы со справочным режимом.")
	}

	const compareMode = seen.has("compare")
	const incompatibleCompare =
		!values.compare ||
		!["agent", "json"].includes(values.format) ||
		values.since !== undefined ||
		values.path !== undefined ||
		values.layer !== undefined ||
		values.changed ||
		values.affected ||
		values.fix ||
		values["fix-dry-run"]
	const invalidCompare = compareMode && incompatibleCompare

	if (invalidCompare) {
		throw new Error("Для --compare выберите полный запуск --format agent или json без правок.")
	}

	const incompatibleSettings =
		values.format !== "agent" ||
		!values.summary ||
		values.fix ||
		values.compare ||
		values.affected ||
		values.changed ||
		values.path !== undefined ||
		values.layer ||
		values.since
	const invalidSettings = values["local-settings"] && incompatibleSettings

	if (invalidSettings) {
		throw new Error("--local-settings требует полной проверки --format agent --summary без записи.")
	}

	const page = seen.has("offset") || seen.has("limit")
	const incompatiblePage = values.format !== "agent" || values.diagnostic || values.summary || values.fix
	const invalidPage = page && incompatiblePage

	if (invalidPage) {
		throw new Error("Параметры страницы требуют --format agent без фильтра замечания, записи и сводки.")
	}

	if (values.format === "agent") {
		pageOptions(values)
		if (values["fix-dry-run"]) {
			throw new Error("Для просмотра исправлений используйте --format json.")
		}
	}

	const invalidVerbose = values.verbose && (values.format !== "ai" || values.summary)

	if (invalidVerbose) {
		throw new Error("Для --verbose укажите --format ai без --summary.")
	}

	const conflict =
		values.diagnostic !== undefined &&
		(values.fix || values["fix-dry-run"] || values.summary || !values.diagnostic)

	if (conflict) {
		throw new Error("--diagnostic требует номер или id и полный отчёт без исправлений.")
	}

	const invalidPreview = values["fix-dry-run"] && (values.fix || values.summary)

	if (invalidPreview) {
		throw new Error("--fix-dry-run несовместим с --fix и --summary.")
	}

	if (positionals[0] === "check") {
		positionals.shift()
	}

	const extraPath = positionals.length > 1

	if (extraPath) {
		throw new Error("Укажите один каталог.")
	}

	return { values, only, exclude, root: positionals[0] ?? process.cwd() }
}

/**
 * Готовит ответ для справочных команд без чтения исходников. Для обычного запуска возвращает `undefined`.
 */
const referenceOutput = (values: TCommandValues) => {
	const json = values.format === "json"

	if (values.coverage) {
		return JSON.stringify(ruleCoverage())
	}

	if (values.version) {
		return json ? JSON.stringify({ version }) : version
	}

	if (values.help) {
		return json ? JSON.stringify({ help }) : help
	}

	if (values.explain !== undefined) {
		const ruleIds = parseRules([values.explain]) ?? []

		if (ruleIds.length !== 1) {
			throw new Error("Укажите одно правило.")
		}

		const rule = explain(ruleIds[0])

		return json
			? JSON.stringify(rule, null, 2)
			: [
					rule.ruleId + " [" + rule.severity + "]",
					rule.title,
					rule.recommendation,
					rule.exceptions,
					rule.documentation + " · " + rule.section,
					"Версия документа " + rule.documentVersion,
				].join("\n")
	}

	if (values["list-rules"]) {
		return json
			? JSON.stringify(rules, null, 2)
			: Object.entries(rules)
					.map(([id, entry]) => {
						return [id, ...entry].join("  ")
					})
					.join("\n")
	}
}

/**
 * Выбирает сообщение об ошибке запуска. Для известных ошибок Node.js указывает путь или параметр команды.
 */
const errorMessage = (error: unknown) => {
	const hasCode = error && typeof error === "object" && "code" in error
	const code = hasCode ? String(error.code) : ""
	const labels: Record<string, string> = {
		ERR_PARSE_ARGS_UNKNOWN_OPTION: "Неизвестный параметр",
		ERR_PARSE_ARGS_INVALID_OPTION_VALUE: "Пропущено или неверно значение параметра",
		ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: "Лишний аргумент",
		ENOENT: "Файл или каталог не найден",
		EACCES: "Нет доступа к файлу",
		ENOTDIR: "Ожидался каталог",
		EISDIR: "Ожидался файл",
	}
	const message = error instanceof Error ? error.message : String(error)
	const hasPath = error && typeof error === "object" && "path" in error
	const detail = hasPath ? String(error.path) : (message.match(/--?[\w-]+/)?.[0] ?? "")

	if (labels[code]) {
		return labels[code] + " " + detail
	}

	return error instanceof SyntaxError ? "Некорректный JSON отчёта." : message
}

/**
 * Выводит ответ команды и задаёт код завершения. Неполная проверка имеет приоритет над ошибками правил.
 */
const main = () => {
	const { values, only, exclude, root } = parseCommand()

	const reference = referenceOutput(values)

	if (reference !== undefined) {
		console.log(reference)

		return
	}

	const report = checkProject({
		path: values.path,
		layer: values.layer,
		timings: values.timings,
		only,
		exclude,
		fixDryRun: values["fix-dry-run"],
		root,
		changed: values.changed,
		affected: values.affected,
		since: values.since,
		fix: values.fix,
	})
	const hasBlockingDiagnostics = report.errors > 0 || (values.strict && report.warnings > 0)
	const strictFailure = hasBlockingDiagnostics && report.status === "passed"

	if (strictFailure) {
		report.status = "failed"
	}
	report.strict = !!values.strict
	const { selection } = report
	const comparison = values.compare ? compare(values.compare, report) : undefined
	const delta = comparison?.available ? { available: true, ...comparison.totals } : comparison

	if (values.format === "agent") {
		const data = agentOutput(
			report,
			selectDiagnostics(report, values.diagnostic),
			selection,
			values,
			comparison?.changes,
		)
		const settings = values["local-settings"] ? report.settings : undefined
		console.log(JSON.stringify({ ...data, delta, settings }))
	} else {
		const detail = comparison?.available
			? { ...delta, resolvedIds: comparison.resolved, changes: Object.fromEntries(comparison.changes) }
			: delta
		const result = {
			...report,

			delta: values.summary ? delta : detail,
		}
		console.log(formatReport(result, values.format, values.summary, values.verbose, values.diagnostic))
	}
	if (report.status === "incomplete") {
		process.exitCode = 2
	} else if (hasBlockingDiagnostics) {
		process.exitCode = 1
	}
}

try {
	main()
} catch (error) {
	console.error(errorMessage(error))
	process.exitCode = 2
}
