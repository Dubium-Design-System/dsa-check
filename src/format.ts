import { readFileSync } from "node:fs"
import { join } from "node:path"
import { explain, type TRule, type IDiagnostic, type IReport } from "./index.js"

/**
 * Читает строки с теми же разделителями, что и TypeScript, для привязки фрагментов к координатам отчёта.
 */
const sourceLines = (root: string, file: string) => {
	return readFileSync(join(root, file), "utf8").split(/\r\n|[\n\r\u2028\u2029]/)
}

type TNumbered = IDiagnostic & { number: number }

/**
 * Группирует замечания по правилам для передачи в ИИ. В подробном режиме
 * добавляет фрагменты исходников и ограничения на изменение кода.
 */
const formatAI = (report: IReport, verbose: boolean, diagnostics: TNumbered[]) => {
	const output: string[] = []
	const files = new Map<string, string[]>()

	for (const [ruleId, items] of Object.entries(
		Object.groupBy(diagnostics, (item) => {
			return item.ruleId
		}),
	)) {
		if (!items?.length) {
			continue
		}

		const guide = ruleId === "PARSE" ? undefined : explain(ruleId as TRule)
		output.push("", "RULE " + ruleId + " · " + (guide?.title ?? "Синтаксис"))
		if (guide) {
			output.push(
				guide.documentation + " · " + guide.section + " · " + guide.documentVersion.slice(0, 12),
				"Рекомендация · " + guide.recommendation,
			)
		}

		let previous = ""

		for (const item of items) {
			if (previous !== item.file) {
				previous = item.file
				output.push("", "FILE " + item.file)
				if (!files.has(item.file)) {
					files.set(item.file, sourceLines(report.root, item.file))
				}
			}

			const lines = files.get(item.file)!
			const range =
				"#" + item.number + " " + item.line + ":" + item.column + "-" + item.endLine + ":" + item.endColumn
			const excerpt = lines.slice(item.line - 1, item.endLine)
			const last = excerpt.length - 1

			if (last >= 0) {
				excerpt[last] = excerpt[last].slice(0, item.endColumn - 1)
				excerpt[0] = excerpt[0].slice(item.column - 1)
			}

			const fragment = excerpt.join("\n").trim() || lines[item.line - 1]?.trim() || item.evidence.join(" ")
			output.push(
				range +
					" " +
					item.id +
					" " +
					item.severity +
					" · " +
					item.reason +
					" · " +
					item.confidence +
					" · " +
					(item.scope ?? "модуль") +
					" · " +
					(item.fixable ? "--fix" : "вручную"),
			)
			if (verbose) {
				output.push(
					"Риск кода · " + item.codeRisk,
					"Риск правки · " + item.risk + " · " + item.changeRisk,
					"Источник уровня · " +
						(item.severitySource === "context" ? "уточнён по контексту" : "правило"),
					item.message,
					"Основание · " + item.evidence.join(" | "),
					"Сохранить · " + item.preserve.join(", "),
					"Действие · " + item.action,
				)
				if (item.expectedType) {
					output.push("Ожидается · " + item.expectedType)
				}

				if (item.scopeRange) {
					output.push("Границы функции · " + item.scopeRange.line + "–" + item.scopeRange.endLine)
				}

				if (item.ownerRange) {
					output.push("Границы владельца · " + item.ownerRange.line + "–" + item.ownerRange.endLine)
				}

				if (item.boundary) {
					output.push("Публичный API · " + JSON.stringify(item.boundary))
				}
				output.push("Контекст", ...lines.slice(Math.max(0, item.line - 3), item.endLine + 2))
				if (guide) {
					output.push(guide.exceptions)
				}

				for (const link of item.related ?? []) {
					output.push(link.file + ":" + link.line + ":" + link.column)
				}
			} else {
				output.push(fragment.length > 300 ? fragment.slice(0, 300) + "…" : fragment)
				output.push(item.message)
				if (item.action !== item.message) {
					output.push("Действие · " + item.action)
				}
			}
		}
	}

	return output
}

/**
 * Нумерует замечания до отбора по номеру или идентификатору. Сообщает, если запрошенного замечания нет.
 */
export const selectDiagnostics = (report: IReport, requested?: string) => {
	/**
	 * Оставляет весь список или одно замечание с запрошенным номером либо идентификатором.
	 */
	const matchesRequest = (item: TNumbered) => {
		const selected = requested === undefined || item.id === requested || String(item.number) === requested

		return selected
	}

	const diagnostics = report.diagnostics
		.map((item, index) => {
			return { ...item, number: index + 1 }
		})
		.filter(matchesRequest)

	const unknownDiagnostic = requested !== undefined && !diagnostics.length

	if (unknownDiagnostic) {
		throw new Error("Замечание не найдено. Проверьте номер или id.")
	}

	return diagnostics
}

/**
 * Собирает общие счётчики, время и неразрешённые импорты для текстовых форматов.
 */
const reportHeader = (report: IReport, markdown: boolean, requested?: string) => {
	const output = [
		(markdown ? "# " : "") + "DSA Check " + report.version + " · " + report.status,
		"",
		report.root,
		"",
		"Файлы " +
			report.checkedFiles +
			" из " +
			report.scannedFiles +
			" · Правила " +
			report.rules +
			" · Ошибки " +
			report.errors +
			" · Предупреждения " +
			report.warnings +
			" · Исправления " +
			report.fixed,
	]

	if (report.timings) {
		for (const [group, elapsed] of Object.entries(report.timings)) {
			output.push(
				group + " · " + (group === "catalogDeclarations" ? String(elapsed) : elapsed.toFixed(2) + " мс"),
			)
		}
	}

	if (requested) {
		output.push("Одно замечание из " + report.diagnostics.length + ". Счётчики относятся ко всей выборке.")
	}

	for (const missing of report.unresolved) {
		output.push("Не разрешён импорт " + missing)
	}

	return output
}

/**
 * Группирует замечания по файлам для терминала и Markdown. Для
 * одного замечания добавляет обоснование и рекомендации.
 */
const formatByFile = (report: IReport, diagnostics: TNumbered[], markdown: boolean, requested?: string) => {
	const output: string[] = []
	let previous = ""
	let lines: string[] = []

	for (const item of diagnostics) {
		if (item.file !== previous) {
			output.push("", (markdown ? "## " : "") + item.file, "")
			previous = item.file

			if (markdown) {
				lines = sourceLines(report.root, item.file)
			}
		}

		output.push(
			(markdown ? "- " : "") +
				"#" +
				item.number +
				" " +
				item.id +
				" " +
				item.line +
				":" +
				item.column +
				"  " +
				item.severity +
				"  " +
				item.ruleId +
				"  " +
				item.message +
				(item.fixable ? " [--fix]" : ""),
		)
		if (requested) {
			output.push(
				"Основание · " + item.evidence.join(" | "),
				"Действие · " + item.action,
				"Риск · " + item.risk,
				"Сохранить · " + item.preserve.join(", "),
			)
		}

		if (markdown) {
			const snippet = lines[item.line - 1]?.trim().slice(0, 180) ?? ""
			output.push("", "    ~~~ts", "    " + snippet, "    ~~~", "")
		}
	}

	return output
}

/**
 * Присваивает номера до фильтрации и формирует отчёт для терминала,
 * Markdown, JSON или ИИ. Сообщает об ошибке, если запрошенного замечания нет.
 */
export const formatReport = (
	report: IReport,
	format: string,
	summary = false,
	verbose = false,
	requested?: string,
) => {
	const diagnostics = selectDiagnostics(report, requested)

	if (format === "json") {
		return JSON.stringify(
			summary
				? { ...report, files: undefined, diagnostics: undefined }
				: { ...report, diagnostics, requestedDiagnostic: requested },
			null,
			2,
		)
	}

	const markdown = format === "markdown"
	const output = reportHeader(report, markdown, requested)

	if (summary) {
		for (const [id, count] of Object.entries(report.statistics)) {
			output.push(id + " · Ошибки " + count.errors + " · Предупреждения " + count.warnings)
		}

		return output.join("\n")
	}

	for (const change of report.preview ?? []) {
		output.push("", "--- " + change.file, change.before, "+++ " + change.file, change.after)
	}

	if (format === "ai") {
		return [...output, ...formatAI(report, verbose, diagnostics)].join("\n")
	}

	return [...output, ...formatByFile(report, diagnostics, markdown, requested)].join("\n")
}
