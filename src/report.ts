import { version, type IContext, type IDiagnostic, type TRule } from "./core.js"
import type { IReport, TStatistics, TCoverage } from "./contracts.js"
import type { TSnapshot } from "./snapshot.js"

/**
 * Подсчитывает замечания за один проход. В статистику включает и выбранные правила без срабатываний.
 */
const countDiagnostics = (diagnostics: IDiagnostic[], enabled: ReadonlySet<TRule>) => {
	let errors = 0
	const statistics: TStatistics = {}

	for (const rule of enabled) {
		statistics[rule] = { errors: 0, warnings: 0 }
	}

	const byFile: Record<string, number> = {}
	const byLayer: Record<string, number> = {}
	const byReason: Record<string, number> = {}

	for (const item of diagnostics) {
		const count = (statistics[item.ruleId] ??= { errors: 0, warnings: 0 })
		count[item.severity === "error" ? "errors" : "warnings"]++
		if (item.severity === "error") {
			errors++
		}

		const layer = item.file.startsWith("src/") ? item.file.split("/")[1] : "other"
		byFile[item.file] = (byFile[item.file] ?? 0) + 1
		byLayer[layer] = (Object.hasOwn(byLayer, layer) ? byLayer[layer] : 0) + 1
		byReason[item.reason] = (byReason[item.reason] ?? 0) + 1
	}

	return { errors, statistics, byFile, byLayer, byReason }
}

/**
 * Собирает отчёт по выборке. Отмечает проверку как неполную при ошибках
 * кодировки, синтаксиса или разрешения локальных импортов в проекте.
 */
export const createReport = (
	snapshot: TSnapshot,
	contexts: ReadonlyMap<string, IContext>,
	enabled: ReadonlySet<TRule>,
	coverage: TCoverage,
	invalid: boolean,
	unresolved: string[],
	start: number,
	settings: Record<string, string>,
): IReport => {
	const { root, paths, selected, files, timings } = snapshot

	/**
	 * Сохраняет замечания выбранных файлов, синтаксические ошибки проекта и сведения о циклах.
	 */
	const includeDiagnostic = (item: IDiagnostic) => {
		const included = selected.has(item.file) || item.ruleId === "PARSE" || item.ruleId === "DSA-ARCH-002"

		return included
	}

	/**
	 * Упорядочивает замечания по пути, позиции и правилу, чтобы нумерация не зависела от порядка обхода.
	 */
	const compareDiagnostics = (left: IDiagnostic, right: IDiagnostic) => {
		return (
			left.file.localeCompare(right.file) ||
			left.line - right.line ||
			left.column - right.column ||
			left.ruleId.localeCompare(right.ruleId)
		)
	}

	const diagnostics = [...contexts.values()]
		.flatMap((context) => {
			return context.diagnostics.filter(includeDiagnostic)
		})
		.sort(compareDiagnostics)

	const incomplete = invalid || unresolved.length > 0
	const { errors, statistics, byFile, byLayer, byReason } = countDiagnostics(diagnostics, enabled)

	return {
		durationMs: Math.round(performance.now() - start),
		timings,
		byFile,
		byLayer,
		byReason,
		statistics,
		coverage,
		version,
		root,
		status: incomplete ? "incomplete" : errors ? "failed" : "passed",
		rules: enabled.size,
		scannedFiles: paths.length,
		checkedFiles: selected.size,
		files,
		settings,
		errors,
		warnings: diagnostics.length - errors,
		unresolved,
		diagnostics,
		fixed: 0,
	}
}
