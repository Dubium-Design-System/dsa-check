import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import { rules, ruleCoverage } from "../dist/index.js"

test("DC-002. Coverage contains every rule exactly once and distinguishes manual work", (t) => {
	const { run } = fixture(t, {})
	const result = run("--coverage", "--format", "json")
	const data = JSON.parse(result.stdout)
	assert.equal(result.status, 0)
	assert.deepEqual(data, ruleCoverage())
	assert.equal(data.contract, "dsa-agent/1")
	assert.equal(data.rules.length, 28)
	assert.deepEqual(
		data.rules.map((r) => r.id),
		Object.keys(rules).sort(),
	)
	assert.ok(data.manual.length)
	for (const rule of data.rules) {
		assert.match(rule.documentVersion, /^[a-f0-9]{64}$/)
		assert.ok(
			rule.level === "full"
				? rule.condition && rule.manual === null
				: rule.level === "partial" && rule.manual,
		)
	}
	assert.equal(run("--coverage", "--fix").status, 2)
})
test("DC-003. Pages preserve totals, status and file identity without source", (t) => {
	const { run, root, write } = fixture(t, {
		"src/example.ts": "const veryPrivateName=true; if(veryPrivateName) act(); if(veryPrivateName) act()",
	})
	const read = (...args) => {
		const response = run("--format", "agent", "--only", "DSA-STYLE-005", ...args)
		assert.equal(response.status, 1, response.stderr)
		assert.ok(!response.stdout.includes("veryPrivateName") && !response.stdout.includes(root))
		return JSON.parse(response.stdout)
	}
	const first = read("--limit", "1")
	const second = read("--offset", String(first.nextOffset))
	assert.equal(first.nextOffset, 1)
	assert.equal(second.nextOffset, null)
	assert.equal(first.snapshot, second.snapshot)
	assert.notEqual(first.items[0].id, second.items[0].id)
	assert.deepEqual(first.statistics["DSA-STYLE-005"], [2, 0])
	const detail = read("--diagnostic", first.items[0].id)
	assert.ok(detail.items[0].action && detail.items[0].preserve.length)
	assert.equal(detail.errors, 2)
	assert.equal(read("--summary").items, undefined)
	assert.equal(read("--path", "src").selection, "subset")
	write("src/example.ts", "if(true) act()")
	assert.notEqual(first.snapshot, read().snapshot)
	for (const args of [
		["--limit", "0"],
		["--limit", "51"],
		["--offset", "9"],
		["--diagnostic", "unknown"],
	])
		assert.equal(run("--format", "agent", ...args).status, 2)
})

test("Agent details exclude literals, identifiers and custom tags from diagnostic messages", (t) => {
	const { run, write } = fixture(t, { "a.ts": "export {}" })
	for (const [rule, source] of [
		["DSA-STYLE-004", "const { cfg = load('" + "privateMarker".repeat(3000) + "') } = values"],
		["DSA-STYLE-001", "function privateMarker() {return 1}"],
		["DSA-TSDOC-002", "/**\n * @privateMarker\n */\nexport const value=1"],
		["DSA-STYLE-005", "const privateMarker = ;"],
	]) {
		write("a.ts", source)
		const result = run("--format", "agent", "--only", rule, "--diagnostic", "1")
		const detail = JSON.parse(result.stdout)
		assert.ok(detail.items[0].action)
		assert.ok(!result.stdout.includes("privateMarker"))
		assert.ok(result.stdout.length < 2000)
	}
})

test("Settings are opt-in metadata for a local read-only project check", (t) => {
	const { run } = fixture(t, { "a.ts": "export {}", "tsconfig.json": "{}" })
	const args = ["--format", "agent", "--summary"]
	const summary = JSON.parse(run(...args).stdout)
	assert.equal(summary.settings, undefined)
	const { settings, ...other } = JSON.parse(run(...args, "--local-settings").stdout)
	assert.deepEqual(other, summary)
	assert.match(settings["tsconfig.json"], /^[a-f0-9]{64}$/)
	for (const extra of [["--fix"], ["--affected"], ["--path", "a.ts"]]) {
		assert.equal(run(...args, "--local-settings", ...extra).status, 2)
	}
	assert.equal(run("--format", "agent", "--local-settings").status, 2)
})
