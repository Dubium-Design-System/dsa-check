import { readFileSync } from "node:fs"
import type { IReport, IDiagnostic } from "./index.js"
import { ruleCoverage } from "./registry.js"

/**
 * Отклоняет сводки и отчёты, по которым нельзя установить полный набор прежних нарушений.
 */
const validate = (valid: unknown) => {
	if (!valid) {
		throw new Error("Для --compare нужен совместимый полный JSON того же проекта, версии и набора правил.")
	}
}

/**
 * Сравнивает состав правил независимо от порядка параметров CLI.
 */
const ids = (report: IReport) => {
	return Object.keys(report.statistics).sort().join(",")
}

/**
 * Восстанавливает индексы по полному набору записей. Не доверяет итоговым счётчикам входного файла.
 */
const previousIndex = (filename: string, report: IReport) => {
	const before = JSON.parse(readFileSync(filename, "utf8"))
	const valid =
		before?.root === report.root &&
		before.version === report.version &&
		before.checkedFiles === before.scannedFiles
	const complete =
		Array.isArray(before?.diagnostics) &&
		before?.unresolved?.length === 0 &&
		["passed", "failed"].includes(before.status)

	validate(valid)
	validate(complete)
	validate(before.statistics)
	validate(before.files)
	validate(!before.requestedDiagnostic)
	validate((before.registry ?? ruleCoverage().registry) === ruleCoverage().registry)
	validate((before.selection ?? "project") === "project")
	validate(ids(before) === ids(report))
	validate(before.rules === report.rules)
	validate(before.scannedFiles > 0)
	validate(Object.keys(before.files).length === before.scannedFiles)
	for (const hash of Object.values(before.files)) {
		validate(typeof hash === "string")
		validate(/^[a-f0-9]{64}$/.test(String(hash)))
	}
	const index = new Map<string, IDiagnostic>()
	const counters = structuredClone(before.statistics)
	let errors = 0

	for (const item of before.diagnostics as IDiagnostic[]) {
		validate(Object.hasOwn(before.files, item.file))
		validate(Object.hasOwn(counters, item.ruleId))
		validate(/^d-[0-9a-f]{16}-[1-9]\d*$/.test(item.id))
		validate(!index.has(item.id))
		validate(["error", "warning"].includes(item.severity))
		const counter = counters[item.ruleId]

		if (item.severity === "error") {
			errors++
			counter.errors--
		} else {
			counter.warnings--
		}
		index.set(item.id, item)
	}
	for (const key of Object.keys(counters)) {
		validate(counters[key].errors === 0)
		validate(counters[key].warnings === 0)
	}
	validate(errors === before.errors)
	validate(index.size - errors === before.warnings)

	return index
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
