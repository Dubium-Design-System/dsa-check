import { test } from "node:test"
import assert from "node:assert/strict"
import { unlinkSync } from "node:fs"
import { join } from "node:path"
import { fixture } from "./fixture.mjs"

test("DC-005. Changed source, barrel, dependent and isolated file", (t) => {
	const { write, root, check, run } = fixture(t, {
		"src/value.ts": "export const value = true",
		"src/index.ts": "export {value} from './value'",
		"src/use.ts": "import {value} from './index'; if(value) show()",
		"src/other.ts": "if(false) hide()",
	})
	const since = join(root, "base.json")
	write("base.json", JSON.stringify(check()))
	const options = { since, affected: true, only: ["DSA-STYLE-005"] }
	assert.equal(check(options).checkedFiles, 0)
	write("src/value.ts", "export const value=false")
	const result = check(options)
	assert.equal(result.checkedFiles, 3)
	assert.deepEqual(
		result.diagnostics.map((d) => d.file),
		["src/use.ts"],
	)
	assert.equal(check({ since }).checkedFiles, 1)
	assert.equal(JSON.parse(run("--affected", "--since", since, "--format", "agent").stdout).selection, "affected")
	for (const extra of [{ fix: true }, { fixDryRun: true }, { path: "src" }, { layer: "data" }])
		assert.throws(() => check({ ...options, ...extra }))
	unlinkSync(join(root, "src/value.ts"))
	const broken = check(options)
	assert.equal(broken.checkedFiles, 3)
	assert.equal(broken.status, "incomplete")
})

test("DC-005. Cycles and deleted files cannot hide checks", (t) => {
	const { write, root, check } = fixture(t, {
		"a.ts": "import './b'",
		"b.ts": "import './a'",
		"c.ts": "if(true) run()",
		"d.ts": "export {}",
	})
	const since = join(root, "baseline.json")
	write("baseline.json", JSON.stringify(check()))
	write("a.ts", "import './b'; export {}")
	assert.equal(check({ since, affected: true }).checkedFiles, 2)
	unlinkSync(join(root, "d.ts"))
	assert.equal(check({ since, affected: true }).checkedFiles, 3)
})
