import type { IReport, IDiagnostic } from "./index.js"
import { explain } from "./explain.js"
import { contract, ruleCoverage, fingerprint } from "./registry.js"

interface IPage {
	offset?: string
	limit?: string
	summary?: boolean
	diagnostic?: string
	strict?: boolean
}

/**
 * Проверяет целое число в строковом параметре страницы.
 */
const malformedNumber = (value: string | undefined) => {
	const malformed = value !== undefined && !/^(0|[1-9]\d*)$/.test(value)

	return malformed
}

/**
 * Проверяет границы страницы до запуска анализа и записи исправлений.
 */
export const pageOptions = (options: IPage) => {
	const limit = Number(options.limit ?? 10)
	const offset = Number(options.offset ?? 0)
	const invalid = [options.limit, options.offset].some(malformedNumber)
	const outOfRange =
		invalid || !Number.isSafeInteger(offset) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50

	if (outOfRange) {
		throw new Error("Укажите целые limit от 1 до 50 и offset от нуля.")
	}

	return { limit, offset }
}

/**
 * Оставляет координаты вместо исходного кода. Подробная запись открывается по идентификатору.
 */
const position = (item: IDiagnostic, detail: boolean) => {
	const { id, ruleId, file, line, column, endLine, endColumn, reason, severity, fixable } = item
	const { preserve, risk, confidence, ownerRange } = item
	const action =
		ruleId === "PARSE" ? "Исправьте синтаксис и повторите проверку." : explain(ruleId).recommendation
	const extra = detail ? { action, preserve, risk, confidence, ownerRange } : {}

	return { id, ruleId, file, line, column, endLine, endColumn, reason, severity, fixable, ...extra }
}

/**
 * Считает итог всей выборки независимо от отображаемой страницы.
 */
export const agentOutput = (
	report: IReport,
	diagnostics: IDiagnostic[],
	selection: string,
	options: IPage,
	changes?: ReadonlyMap<string, string>,
) => {
	const { version, status, scannedFiles, checkedFiles, errors, warnings, fixed, files } = report
	const { limit, offset } = pageOptions(options)
	const end = offset + limit
	const pastEnd = offset > 0 && offset >= diagnostics.length

	if (pastEnd) {
		throw new Error("Страница за пределами отчёта.")
	}

	const items = options.summary
		? undefined
		: diagnostics.slice(offset, end).map((item) => {
				return { ...position(item, !!options.diagnostic), change: changes?.get(item.id) }
			})
	const totals = Object.entries(report.statistics).map(([id, count]) => {
		return [id, [count.errors, count.warnings]]
	})
	const more = items && end < diagnostics.length
	const nextOffset = more ? end : null

	return {
		contract,
		version,
		registry: ruleCoverage().registry,
		snapshot: fingerprint(files),
		selection,
		status,
		strict: !!options.strict,
		scannedFiles,
		checkedFiles,
		errors,
		warnings,
		fixed,
		unresolved: report.unresolved.length,
		statistics: Object.fromEntries(totals),
		items,
		nextOffset,
	}
}
