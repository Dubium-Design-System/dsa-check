import { readFileSync } from "node:fs"
import type { IReport } from "./contracts.js"
import type { IDiagnostic } from "./core.js"
import { rules, type TRule } from "./core.js"
import { contract, ruleCoverage, fingerprint } from "./registry.js"
import { isDeepStrictEqual } from "node:util"
import { countDiagnostics } from "./statistics.js"

/**
 * Отклоняет сводки и отчёты, по которым нельзя установить полный набор прежних нарушений.
 */
const validate = (valid: unknown) => {
	if (!valid) {
		throw new Error("Для --compare и --since нужен совместимый полный JSON без противоречий в итогах.")
	}
}

/**
 * Сравнивает состав правил независимо от порядка параметров CLI.
 */
const ids = (report: IReport) => {
	return Object.keys(report.statistics).sort().join(",")
}

/**
 * Сверяет снимок и итоги с полным набором диагностик. Старый формат без метаданных
 * допускается только для выбора по хешам, когда нет ни одного поля нового контракта.
 */
export const validateBaseline = (before: IReport, allowLegacy = false) => {
	const modern = ["contract", "registry", "selection", "snapshot", "strict", "settings"].some((key) => {
		return Object.hasOwn(before, key)
	})
	const legacy = allowLegacy && !modern
	if (!legacy) {
		validate(before.contract === contract)
		validate(before.registry === ruleCoverage().registry)
		validate(before.selection === "project")
		validate(typeof before.strict === "boolean")
		validate(before.snapshot === fingerprint(before.files))
		validate(before.settings)
		validate(typeof before.settings === "object")
		validate(!Array.isArray(before.settings))
		for (const hash of Object.values(before.settings)) {
			validate(typeof hash === "string")
			validate(/^(?:[a-f0-9]{64}|absent|directory)$/.test(hash))
		}
	}
	validate(!Object.hasOwn(before, "requestedDiagnostic"))
	validate(Array.isArray(before.diagnostics))
	validate(Array.isArray(before.unresolved))
	validate(before.unresolved.length === 0)
	validate(before.checkedFiles === before.scannedFiles)
	validate(before.scannedFiles > 0)
	validate(before.files)
	validate(typeof before.files === "object")
	validate(!Array.isArray(before.files))
	validate(Object.keys(before.files).length === before.scannedFiles)
	for (const hash of Object.values(before.files)) {
		validate(typeof hash === "string")
		validate(/^[a-f0-9]{64}$/.test(hash))
	}
	const enabled = new Set(Object.keys(before.statistics) as TRule[])
	validate(enabled.size > 0)
	validate(enabled.size === before.rules)
	for (const id of enabled) {
		validate(Object.hasOwn(rules, id))
	}
	const index = new Map<string, IDiagnostic>()
	for (const item of before.diagnostics) {
		validate(typeof item.file === "string")
		validate(Object.hasOwn(before.files, item.file))
		validate(typeof item.ruleId === "string")
		validate(typeof item.reason === "string")
		validate(item.reason.length > 0)
		validate(Object.hasOwn(before.statistics, item.ruleId))
		validate(typeof item.id === "string")
		validate(/^d-[0-9a-f]{16}-[1-9]\d*$/.test(item.id))
		validate(!index.has(item.id))
		validate(["error", "warning"].includes(item.severity))
		index.set(item.id, item)
	}
	for (const id of index.keys()) {
		const [prefix, hash, counter] = id.split("-")
		const occurrence = Number(counter)
		validate(Number.isSafeInteger(occurrence))
		if (occurrence > 1) {
			validate(index.has([prefix, hash, occurrence - 1].join("-")))
		}
	}
	const totals = countDiagnostics(before.diagnostics, enabled)
	for (const key of ["statistics", "byFile", "byLayer", "byReason", "errors"] as const) {
		validate(isDeepStrictEqual(totals[key], before[key]))
	}
	validate(index.size - totals.errors === before.warnings)
	const failed = before.errors > 0 || (before.strict && before.warnings > 0)
	validate(before.status === (failed ? "failed" : "passed"))

	return index
}

/**
 * Проверяет совместимость проектов и наборов правил до сравнения.
 */
const previousIndex = (filename: string, report: IReport) => {
	const before = JSON.parse(readFileSync(filename, "utf8"))
	validate(before?.root === report.root)
	validate(before.version === report.version)
	validate(ids(before) === ids(report))

	return validateBaseline(before)
}

/**
 * Сопоставляет идентификаторы. Переход предупреждения в ошибку учитывает как регрессию.
 */
export const compare = (filename: string, report: IReport) => {
	if (report.status === "incomplete") {
		return { available: false } as const
	}

	const index = previousIndex(filename, report)
	let introduced = 0
	let remaining = 0
	let regressions = 0
	const changes = new Map<string, string>()

	for (const item of report.diagnostics) {
		const old = index.get(item.id)
		const regression = item.severity === "error" && old?.severity !== "error"

		if (regression) {
			regressions++
		}

		if (old) {
			validate(old.ruleId === item.ruleId)
			validate(old.file === item.file)
			remaining++
			index.delete(item.id)
			changes.set(item.id, regression ? "escalated" : "remaining")
		} else {
			introduced++
			changes.set(item.id, "introduced")
		}
	}

	return {
		available: true,
		changes,
		totals: { introduced, remaining, resolved: index.size, regressions },
		resolved: [...index.keys()],
	} as const
}
