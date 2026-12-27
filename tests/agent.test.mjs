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
