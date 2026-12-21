import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { commitEdits } from "../dist/edits.js"
import { fixture } from "./fixture.mjs"

const braces = "DSA-STYLE-005"

for (const [label, bytes] of [
	["Windows-1251", [207, 240, 232, 226, 229, 242]],
	["Latin-1", [233, 116, 233]],
]) {
	test("01 · Отказ до первой записи · " + label, (context) => {
		const bad = Buffer.concat([Buffer.from("// "), Buffer.from(bytes), Buffer.from("\nif(ready) run()")])
		const valid = Buffer.from("if(ready) save()")
		const { root, check, run } = fixture(context, { "a.ts": valid, "b.ts": bad })
		for (const mode of [{ fix: true }, { fixDryRun: true }]) {
			const report = check({ only: [braces], ...mode })
			assert.equal(report.status, "incomplete")
			assert.equal(report.fixed, 0)
			assert.equal(report.preview, undefined)
			assert.ok(
				report.diagnostics.some((item) => {
					return item.reason === "invalid-encoding"
				}),
			)
		}
		assert.equal(run("--fix", "--path", "a.ts", "--only", braces).status, 2)
		assert.deepEqual(readFileSync(path.join(root, "a.ts")), valid)
		assert.deepEqual(readFileSync(path.join(root, "b.ts")), bad)
	})
}
test("01 · Корректные UTF-8, U+FFFD и BOM сохраняются", (context) => {
	const prefix = "\uFEFF// Привет �\r\n"
	const { root, check } = fixture(context, { "code.ts": prefix + "if(ready) run()" })
	assert.equal(check({ fix: true, only: [braces] }).fixed, 1)
	assert.equal(readFileSync(path.join(root, "code.ts"), "utf8"), prefix + "if(ready) { run() }")
})
for (const field of ["path", "since"]) {
	test("02 · Пустой фильтр " + field + " не разрешает запись", (context) => {
		const text = "if(ready) run()"
		const { root, check, run } = fixture(context, { "a.ts": text, "b.ts": text })
		assert.throws(() => {
			check({ [field]: "", fix: true })
		}, /непустой/)
		assert.throws(() => {
			check({ [field]: "", fixDryRun: true })
		}, /непустой/)
		assert.equal(run("--" + field, "", "--fix").status, 2)
		for (const file of ["a.ts", "b.ts"]) {
			assert.equal(readFileSync(path.join(root, file), "utf8"), text)
		}
		assert.equal(check({ path: "a.ts", only: [braces], fix: true }).fixed, 1)
		assert.equal(readFileSync(path.join(root, "b.ts"), "utf8"), text)
	})
}
test("09 · AI и Markdown сохраняют границы строк TypeScript", (context) => {
	const files = {}
	const breaks = ["\n", "\r\n", "\r", "\u2028", "\u2029"]
	for (const [index, separator] of breaks.entries()) {
		files["line" + index + ".ts"] = "const ready=true" + separator + "if(ready) run" + index + "()"
	}
	files["bom.ts"] = "\uFEFFif(ready) first()"
	const { run } = fixture(context, files)
	for (const format of ["markdown", "ai"]) {
		const output = run("--only", braces, "--format", format)
		assert.equal(output.status, 1, output.stderr)
		for (const index of breaks.keys()) {
			assert.ok(output.stdout.includes("run" + index + "()"))
		}
		assert.ok(output.stdout.includes("first()"))
	}
})

test("01 · При повторной сверке разные байты не совпадают даже при одинаковом строковом представлении", (context) => {
	const invalid = Buffer.from([47, 47, 32, 255])
	const { root } = fixture(context, { "one.ts": invalid })
	const original = new Map([["one.ts", "// �"]])
	const proposed = new Map([["one.ts", "// OK"]])
	assert.throws(() => {
		commitEdits(root, original, proposed)
	}, /изменён/)
	assert.deepEqual(readFileSync(path.join(root, "one.ts")), invalid)
})
