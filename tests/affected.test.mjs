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

test("Settings inherited from another file invalidate the previous selection", (t) => {
	const { root, write, check } = fixture(t, {
		"tsconfig.json": '{"extends":"./base.json"}',
		"base.json": '{"compilerOptions":{"paths":{"@data":["./b.ts"]}}}',
		"a.ts": 'import "@data"',
		"b.ts": "export {}",
		"c.ts": 'import "./a"',
	})
	const only = ["DSA-ARCH-002"]
	const since = join(root, "before.json")
	const before = check({ only })
	assert.ok(before.settings["base.json"])
	write("before.json", JSON.stringify(before))
	assert.equal(check({ only, since, affected: true }).checkedFiles, 0)
	write("base.json", '{"compilerOptions":{"paths":{"@data":["./c.ts"]}}}')
	const after = check({ only, since, affected: true })
	assert.equal(after.checkedFiles, 3)
	assert.equal(after.errors, 1)
	write("tsconfig.json", '{"compilerOptions":{"paths":{"@data":["./b.ts"]}}}')
	assert.equal(check({ only, since, affected: true }).checkedFiles, 3)
})

test("Missing local module with a dotted name stops comparison and writes", (t) => {
	const { root, check, write, run } = fixture(t, {
		"a.ts": "import './user.constants';import './theme.css';import './icon.svg?url';if(true) save()",
		"user.constants.ts": "import './a'",
		"theme.css": "",
		"icon.svg": "<svg/>",
	})
	const only = ["DSA-ARCH-002"]
	const before = check({ only })
	assert.equal(before.errors, 1)
	assert.equal(before.unresolved.length, 0)
	write("before.json", JSON.stringify(before))
	unlinkSync(join(root, "user.constants.ts"))
	const baseline = join(root, "before.json")
	const result = check({ affected: true, since: baseline, only })
	assert.deepEqual(result.unresolved, ["a.ts → ./user.constants"])
	const response = run("--format", "agent", "--compare", baseline, "--only", only[0])
	assert.equal(response.status, 2)
	assert.equal(JSON.parse(response.stdout).delta.available, false)
	const fix = check({ fix: true, only: ["DSA-STYLE-005"] })
	assert.equal(fix.status, "incomplete")
	assert.equal(fix.fixed, 0)
	assert.equal(fix.files["a.ts"], before.files["a.ts"])
})

for (const loader of ["import", "require", "(require)", "((require))"]) {
	test("Parenthesized " + loader + " literal keeps cycles and transitive consumers", (t) => {
		const { root, check, write } = fixture(t, {
			"a.ts": "import './b'",
			"b.ts": loader + "((('./a')));if(true) act()",
		})
		const only = ["DSA-ARCH-002", "DSA-STYLE-005"]
		const before = check({ only })
		assert.equal(before.errors, 2)
		write("base.json", JSON.stringify(before))
		write("a.ts", "import './b';export {}")
		const after = check({ only, since: join(root, "base.json"), affected: true })
		assert.equal(after.checkedFiles, 2)
		assert.deepEqual(after.statistics, before.statistics)
		write("b.ts", loader + "((variable));if(true) act()")
		assert.equal(check({ only }).statistics[only[0]].errors, 0)
	})
}

test("Coverage matches the selected files, even after fallback from an empty selection", (t) => {
	const { root, check, write } = fixture(t, {
		"a.ts": "import './types'",
		"types.d.ts": "export {}",
		"b.ts": "if(true) run()",
	})
	const only = ["DSA-STYLE-005"]
	const since = join(root, "before.json")
	const baseline = check({ only })
	assert.equal(baseline.status, "failed")
	write("before.json", JSON.stringify(baseline))
	write("a.ts", "import './types';export {}")
	const one = check({ only, since, affected: true })
	assert.equal(one.checkedFiles, 1)
	assert.deepEqual(one.coverage, check({ only, path: "a.ts" }).coverage)
	write("a.ts", "import './types'")
	unlinkSync(join(root, "types.d.ts"))
	const expanded = check({ only, since, affected: true })
	const all = check({ only })
	assert.equal(expanded.status, "incomplete")
	assert.equal(expanded.checkedFiles, 2)
	assert.equal(expanded.errors, 1)
	assert.deepEqual(expanded.coverage, all.coverage)
	assert.deepEqual(expanded.diagnostics, all.diagnostics)
})

test("A local function named require does not create a module edge", (t) => {
	const { check } = fixture(t, {
		"a.ts": "import './b'",
		"b.ts": "const require=(name:string)=>name;(require)('./a');export {}",
	})
	assert.equal(check({ only: ["DSA-ARCH-002"] }).errors, 0)
})
test("Shadowed require stays local even with style-only filters", (t) => {
	const { check } = fixture(t, {
		"a.ts": "export {}; const require=(name:string)=>name;(require)('./missing');if(true) run()",
	})
	const result = check({ only: ["DSA-STYLE-005"] })
	assert.equal(result.status, "failed")
	assert.deepEqual(result.unresolved, [])
	assert.equal(result.errors, 1)
})

test("TSDoc inheritance boundaries invalidate an otherwise unchanged graph", (t) => {
	const schema = "https://developer.microsoft.com/json-schemas/tsdoc/v0/tsdoc.schema.json"
	const { root, write, check } = fixture(t, {
		"a.ts": "export {}",
		"inner/b.ts": "/**\n * @teamTag\n */\nexport const value=1",
		"tsdoc.json": JSON.stringify({
			$schema: schema,
			tagDefinitions: [{ tagName: "@teamTag", syntaxKind: "modifier" }],
		}),
	})
	const only = ["DSA-TSDOC-002"]
	const before = check({ only })
	const since = join(root, "before.json")
	assert.equal(before.errors, 0)
	write("before.json", JSON.stringify(before))
	write("inner/package.json", "{}")
	const after = check({ only, since, affected: true })
	assert.equal(after.checkedFiles, 2)
	assert.equal(after.errors, 1)
})

for (const [specifier, file] of [
	["user.constants", "src/user.constants.ts"],
	["./user.css", "user.css.ts"],
	["./user.json", "user.json.ts"],
	["@/user.graphql", "src/user.graphql.ts"],
]) {
	test("A deleted module cannot become an asset: " + specifier, (t) => {
		const { root, check, write, run } = fixture(t, {
			"tsconfig.json": '{"compilerOptions":{"paths":{"*.constants":["./src/*.constants"]}}}',
			"a.ts": "import '" + specifier + "';if(true) save()",
			[file]: file.startsWith("src/") ? "import '../a'" : "import './a'",
		})
		const only = ["DSA-ARCH-002"]
		const report = check({ only })
		assert.equal(report.errors, 1)
		write("before.json", JSON.stringify(report))
		unlinkSync(join(root, file))
		const response = run("--format", "agent", "--compare", join(root, "before.json"), "--only", only[0])
		assert.equal(response.status, 2)
		assert.deepEqual(JSON.parse(response.stdout).delta, { available: false })
		const fix = check({ fix: true, only: ["DSA-STYLE-005"] })
		assert.equal(fix.status, "incomplete")
		assert.equal(fix.fixed, 0)
	})
}
test("Existing resource aliases are still valid", (t) => {
	const { check } = fixture(t, {
		"a.ts": "import '@/theme.css';import './icon.svg?url'",
		"src/theme.css": "",
		"icon.svg": "<svg/>",
	})
	assert.equal(check({ only: ["DSA-ARCH-002"] }).status, "passed")
})
