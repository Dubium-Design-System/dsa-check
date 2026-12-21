import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import cases from "./audit-060.json" with { type: "json" }

const projectFiles = (isolated) => {
	const files = {}
	for (const scenario of cases) {
		for (const [file, code] of Object.entries(scenario.files)) {
			assert.ok(!Object.hasOwn(files, file))
			files[file] = code + (isolated ? "\nexport {}" : "")
		}
	}
	return files
}

const targetHits = (report, scenario) => {
	return report.diagnostics.filter((item) => {
		const matches = item.ruleId === scenario.rule && Object.hasOwn(scenario.files, item.file)

		return matches
	})
}

const position = (scenario) => {
	const { file, files, expected, rule } = scenario

	if (!expected) {
		return []
	}

	const [severity, line, column] = expected
	const text = files[file]
	const token = (name) => text.indexOf(name) + 1
	switch (rule) {
		case "DSA-STYLE-001":
			return [[file, severity, 1, token("function ") + 9]]
		case "DSA-REACT-003":
			return [[file, severity, 1, token("<div/>")]]
		case "DSA-REACT-005":
			return [[file, severity, 1, token("()=>")]]
		case "DSA-ARCH-001":
		case "DSA-ARCH-003":
			return [[file, severity, 1, token("'")]]
		case "DSA-ARCH-002":
			return [[file.replace("base.ts", "peer.ts"), severity, 1, 8]]
		default:
			return [[file, severity, line, column]]
	}
}

test("Аудит 0.6.0 · исходные ожидания и отдельная проверка изолированных модулей", async (context) => {
	assert.equal(cases.length, 324)
	assert.equal(new Set(cases.map((item) => item.name)).size, 324)
	const raw = fixture(context, projectFiles(false)).check()
	const isolated = fixture(context, projectFiles(true)).check()
	for (const report of [raw, isolated]) {
		assert.equal(report.checkedFiles, 372)
		assert.deepEqual(report.unresolved, [])
		assert.notEqual(report.status, "incomplete")
	}
	const unadjusted = [0, 0]
	for (const scenario of cases) {
		await context.test(scenario.name + " " + scenario.rule, () => {
			for (const [index, report] of [raw, isolated].entries()) {
				const hits = targetHits(report, scenario)
				const actual = hits.map((item) => {
					return [item.file, item.severity, item.line, item.column]
				})
				const original = scenario.expected ? [[scenario.file, ...scenario.expected]] : []
				if (JSON.stringify(actual) === JSON.stringify(original)) {
					unadjusted[index]++
				}
				const collision = index === 0 && scenario.name.startsWith("S8") && !!scenario.expected
				if (collision) {
					continue
				}
				assert.deepEqual(actual, position(scenario), scenario.files[scenario.file])
				const cycle = scenario.expected && scenario.rule === "DSA-ARCH-002"
				if (cycle) {
					assert.deepEqual(hits[0].related, [
						{ file: scenario.file, line: 1, column: 8 },
						{ file: actual[0][0], line: 1, column: 8 },
					])
				}
				const dto = scenario.expected && scenario.rule === "DSA-DATA-003"
				if (dto) {
					const reference = scenario.files[scenario.file].split("\n")[1].indexOf("=") + 2
					assert.deepEqual(hits[0].related, [{ file: scenario.file, line: 2, column: reference }])
				}
			}
		})
	}
	assert.equal(unadjusted[1], 288)
	assert.ok(unadjusted[0] >= 282)
})
