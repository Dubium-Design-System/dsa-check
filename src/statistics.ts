import type { IDiagnostic, TRule } from "./core.js"
import type { TStatistics } from "./contracts.js"

/**
 * Подсчитывает замечания за один проход. В статистику включает и выбранные правила без срабатываний.
 */
export const countDiagnostics = (diagnostics: IDiagnostic[], enabled: ReadonlySet<TRule>) => {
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
