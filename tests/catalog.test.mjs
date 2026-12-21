import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import path from "node:path"
import ts from "typescript"
import { compactCatalog } from "../dist/catalog.js"
import { fixture } from "./fixture.mjs"

const folder = "node_modules/my-catalog/"
const input = "import {E100,E101} from 'my-catalog'; E100({value:2}); E101({value:1}).old"
const createCatalog = (kind) => {
	const files = {
		"src/demo.ts": input,
		[folder + "package.json"]: JSON.stringify({ name: "my-catalog", types: "./index.d.ts" }),
		[folder + "types.d.ts"]:
			"export interface IInput {value:number\n/** @deprecated old */\nold?:number}\nexport interface __DsaCatalogSignature0 extends IInput {}\nexport interface ISecond extends IInput {}",
	}
	const entries = []
	for (let index = 0; index < 512; index++) {
		const name = "E" + index
		entries.push("export { default as " + name + ' } from "./' + name + '.js";')
		const collision = kind === "first" || (kind === "last" && index === 511)
		const distinct = kind === "multiple" && index % 2 === 1
		const alias = collision ? "__DsaCatalogSignature0" : distinct ? "ISecond" : "IInput"
		const tag = index === 100 ? "/** @deprecated use another */\n" : ""
		files[folder + name + ".d.ts"] =
			"import type { " +
			alias +
			' } from "./types.js";\n' +
			tag +
			"export declare const " +
			name +
			": ({ value }: " +
			alias +
			') => import("./types.js").' +
			alias +
			";\nexport default " +
			name +
			";\n"
	}
	files[folder + "index.d.ts"] = entries.join("\n").padStart(24576, "\n")

	return files
}
const inspectTypes = (root, packed) => {
	const options = {
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		types: [],
		skipLibCheck: false,
		strict: true,
		target: ts.ScriptTarget.Latest,
		module: ts.ModuleKind.ESNext,
	}
	const index = path.join(root, folder, "index.d.ts")
	const host = ts.createCompilerHost(options, true)
	const read = host.readFile
	host.readFile = (file) => {
		const replace = file === index && packed

		return replace ? packed.source : read(file)
	}
	const demo = path.join(root, "src/demo.ts")
	const program = ts.createProgram([demo], options, host)
	const checker = program.getTypeChecker()
	const source = program.getSourceFile(demo)
	const declarations = program.getSourceFile(index)
	const errors = [
		...program.getSemanticDiagnostics(source),
		...program.getSemanticDiagnostics(declarations),
	].map((item) => item.code)
	const calls = [source.statements[1].expression, source.statements[2].expression.expression]
	const signatures = calls.map((call) => {
		const signature = checker.getResolvedSignature(call)

		return [
			checker.signatureToString(signature),
			checker.typeToString(checker.getReturnTypeOfSignature(signature)),
			signature.getJsDocTags().map((item) => item.name),
		]
	})
	const field = checker.typeToString(checker.getTypeAtLocation(source.statements[2].expression))

	return { errors, signatures, field }
}
for (const kind of ["single", "multiple", "first", "last"]) {
	test("Каталог · совпадение типов, вызовов и @deprecated · " + kind, (context) => {
		const files = createCatalog(kind)
		const { root, check } = fixture(context, files)
		const file = path.join(root, folder, "index.d.ts")
		const packed = compactCatalog(file, files[folder + "index.d.ts"], {}, (name) => {
			return readFileSync(name, "utf8")
		})
		const conflict = kind === "first" || kind === "last"
		const count = conflict ? 0 : 512
		assert.equal(packed?.count ?? 0, count)
		const standard = inspectTypes(root)
		assert.deepEqual(standard.errors, [])
		assert.equal(standard.field, "number | undefined")
		assert.deepEqual(inspectTypes(root, packed), standard)
		const before = check({ compactDeclarations: false, only: ["DSA-STYLE-008"] })
		const after = check({ timings: true, only: ["DSA-STYLE-008"] })
		assert.equal(after.timings.catalogDeclarations, count)
		assert.deepEqual(after.diagnostics, before.diagnostics)
		assert.deepEqual(
			after.diagnostics.map((item) => item.column),
			[39, 72],
		)
	})
}
test("Каталог · конфликт позднего импорта, заголовка или экспорта исключает объединение всего файла", (context) => {
	const files = createCatalog("single")
	const { root } = fixture(context, files)
	const file = path.join(root, folder, "index.d.ts")
	const entry = files[folder + "index.d.ts"]
	const read = (name) => files[folder + path.basename(name)]
	const merge = (source) => compactCatalog(file, source, {}, read)
	assert.equal(merge(entry).count, 512)
	assert.equal(merge("export type __DsaCatalogSignature0='a'|'b';\n" + entry), undefined)
	assert.equal(merge('export type { IInput as E511 } from "./types.js";\n' + entry), undefined)
	assert.equal(merge(entry.replaceAll("E511", "E510")), undefined)
	const last = folder + "E511.d.ts"
	const original = files[last]
	files[last] = original.replace("./types.js", "./other.js")
	assert.equal(merge(entry), undefined)
	files[last] = original.replaceAll("IInput", "E0")
	assert.equal(merge(entry), undefined)
})
