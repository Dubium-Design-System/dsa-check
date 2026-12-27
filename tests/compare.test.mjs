import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { fixture } from "./fixture.mjs"
import { compare } from "../dist/compare.js"
test("DC-004. Compare compatible inventories and never infer fixes from incomplete analysis", (t) => {
	const file = "src/a.ts"
	const { write, root, run, check } = fixture(t, { [file]: "if(true) doWork()", "src/b.ts": "if(false) skip()" })
	const options = ["--only", "DSA-STYLE-005"]
	const before = JSON.parse(run(...options, "--format", "json").stdout)
	const base = join(root, "before.json")
	const save = (data) => write("before.json", JSON.stringify(data))
	save(before)
	write(file, "if(true){doWork()}")
	write("src/c.ts", "if(true) wait()")
	const current = check({ only: ["DSA-STYLE-005"] })
	const response = run(...options, "--format", "agent", "--compare", base)
	assert.equal(response.status, 1, response.stderr)
	const data = JSON.parse(response.stdout)
	assert.deepEqual(data.delta, { available: true, introduced: 1, resolved: 1, remaining: 1, regressions: 1 })
	assert.deepEqual(
		data.items.map((d) => d.change),
		["remaining", "introduced"],
	)
	assert.equal(run(...options, "--compare", base, "--format", "json", "--changed").status, 2)
	for (const patch of [
		{ root: "another" },
		{ version: "0" },
		{ errors: 0 },
		{ checkedFiles: 1 },
		{ diagnostics: [] },
		{ registry: "other" },
		{ statistics: {} },
		{ selection: "subset" },
	]) {
		save({ ...before, ...patch })
		assert.throws(() => compare(base, current))
	}
	save(before)
	write(file, "const =")
	const bad = run(...options, "--format", "agent", "--compare", base)
	assert.equal(bad.status, 2)
	assert.deepEqual(JSON.parse(bad.stdout).delta, { available: false })
})
test("DC-004. Same id escalated to error counts once", (t) => {
	const { check, write, root } = fixture(t, { "a.ts": "if(true) first()" })
	const after = check({ only: ["DSA-STYLE-005"] })
	const old = structuredClone(after)
	old.diagnostics[0].severity = "warning"
	old.status = "passed"
	old.errors = 0
	old.warnings = 1
	old.statistics["DSA-STYLE-005"] = { errors: 0, warnings: 1 }
	write("base.json", JSON.stringify(old))
	assert.deepEqual(compare(join(root, "base.json"), after).totals, {
		introduced: 0,
		resolved: 0,
		remaining: 1,
		regressions: 1,
	})
})
