import { contract, ruleCoverage, fingerprint } from "./registry.js"
import { version, type IContext, type IDiagnostic, type TRule } from "./core.js"
import type { IReport, TSelection, TCoverage } from "./contracts.js"
import type { TSnapshot } from "./snapshot.js"

import { countDiagnostics } from "./statistics.js"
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
	selection: TSelection,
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
		contract,
		registry: ruleCoverage().registry,
		strict: false,
		snapshot: fingerprint(files),
		selection,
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
