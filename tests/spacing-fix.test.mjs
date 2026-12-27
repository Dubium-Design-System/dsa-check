import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fixture } from "./fixture.mjs"
test("DC-006. Add one blank line before return, preserving bytes and avoiding comments and JSX", (t) => {
	const file = "src/a.ts"
	const before = "\uFEFFexport const total = () => {\r\n\tconst value = 3\r\n\treturn value\r\n}\r\n"
	const after = before.replace("\r\n\treturn", "\r\n\r\n\treturn")
	const untouched = {
		"src/view.tsx": "const View = () => <><b />\n<i /></>",
		"src/note.ts": "const get = () => {\n const total = 3\n // why\n return total\n}",
		"src/short.ts": "const get=()=>{const val=1; return val}",
	}
	const { check, root, write } = fixture(t, { [file]: before, ...untouched })
	const only = ["DSA-STYLE-009", "DSA-REACT-008"]
	const read = (name) => readFileSync(join(root, name), "utf8")
	assert.deepEqual(check({ only, fixDryRun: true }).preview, [{ file, before, after }])
	assert.equal(read(file), before)
	assert.equal(check({ only, fix: true }).fixed, 1)
	assert.equal(read(file), after)
	assert.equal(check({ only, fix: true }).fixed, 0)
	for (const [name, content] of Object.entries(untouched)) assert.equal(read(name), content)
	write(file, before)
	write("src/broken.ts", "const =")
	assert.equal(check({ only, fix: true }).status, "incomplete")
	assert.equal(read(file), before)
})
