import { test } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { readFileSync, readdirSync } from "node:fs"
import { fixture } from "./fixture.mjs"
import { checkProject, rules, version } from "../dist/index.js"

test("Все исходники анализатора проходят собственные правила, включая документацию функций", () => {
	const root = fileURLToPath(new URL("../", import.meta.url))
	const source = new URL("../src/", import.meta.url)
	const expected = readdirSync(source, { recursive: true })
		.filter((file) => {
			return file.endsWith(".ts")
		})
		.map((file) => {
			return "src/" + file.replaceAll("\\", "/")
		})
		.sort()
	const report = checkProject({ root, path: "src" })
	assert.ok(expected.length > 0)
	assert.deepEqual(
		Object.keys(report.files)
			.filter((file) => {
				return file.startsWith("src/")
			})
			.sort(),
		expected,
	)
	assert.equal(report.checkedFiles, expected.length)
	assert.equal(report.rules, Object.keys(rules).length)
	assert.ok(Object.hasOwn(report.statistics, "DSA-TSDOC-003"))
	assert.deepEqual(report.unresolved, [])
	assert.deepEqual(report.diagnostics, [])
	assert.equal(report.status, "passed")
})

test("Версия библиотеки и CLI совпадает с версией локального пакета", (context) => {
	const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
	const { run } = fixture(context, { "src/index.ts": "export {}" })
	assert.equal(version, manifest.version)
	const output = run("--version", "--format", "json")
	assert.equal(output.status, 0)
	assert.deepEqual(JSON.parse(output.stdout), { version })
})

test("Выбор файла сохраняет снимок и диагностику, а номер в CLI считается внутри выборки", (context) => {
	const { run, check } = fixture(context, {
		"src/first.ts": "export const first = () => {return 1}",
		"src/second.ts": "export const second = () => {return 2}",
	})
	const options = { only: ["DSA-TSDOC-003"] }
	const full = check(options)
	const selected = check({ ...options, path: "src/second.ts" })
	assert.equal(full.diagnostics.length, 2)
	assert.equal(selected.checkedFiles, 1)
	assert.equal(selected.scannedFiles, 2)
	assert.deepEqual(selected.files, full.files)
	assert.deepEqual(selected.diagnostics, full.diagnostics.slice(1))
	const result = run(
		"--path",
		"src/second.ts",
		"--only",
		options.only[0],
		"--format",
		"json",
		"--diagnostic",
		"1",
	)
	assert.equal(result.status, 1)
	const report = JSON.parse(result.stdout)
	assert.deepEqual(report.diagnostics, JSON.parse(JSON.stringify([{ ...full.diagnostics[1], number: 1 }])))
	assert.deepEqual(report.byReason, { "missing-function-doc": 1 })
})

test("Синтаксическая ошибка за пределами выборки блокирует исправления и предпросмотр", (context) => {
	const { check, root } = fixture(context, {
		"src/selected.ts": "if (ready) start()",
		"src/other.ts": "const broken = ",
	})
	const filename = root + "/src/selected.ts"
	const original = readFileSync(filename, "utf8")
	for (const mode of [{ fixDryRun: true }, { fix: true }]) {
		const report = check({ path: "src/selected.ts", ...mode })
		assert.equal(report.status, "incomplete")
		const syntaxError = report.diagnostics.find((item) => {
			return item.ruleId === "PARSE"
		})
		const fixable = report.diagnostics.find((item) => {
			return item.fixable
		})
		assert.equal(syntaxError?.file, "src/other.ts")
		assert.equal(fixable?.file, "src/selected.ts")
		assert.equal(report.preview, undefined)
		assert.equal(report.fixed, 0)
		assert.equal(readFileSync(filename, "utf8"), original)
	}
})

test("Обёртки и инициализаторы учитывают исходное имя, модуль и импорт типа", (context) => {
	const { check } = fixture(context, {
		"src/allowed.tsx": 'import {default as Library} from "react"; Library.useState(()=>1)',
		"src/other.tsx": 'import {default as Library} from "external"; Library.useState(()=>1)',
		"src/types.tsx": 'import type {useState as initialize} from "react"; initialize(()=>1)',
		"src/real.tsx": 'import {default as Library} from "react"; const Panel=Library.memo(()=> <i/>)',
		"src/unrelated.tsx": 'import {default as Library} from "external"; const Panel=Library.memo(()=> <i/>)',
	})
	const initializers = check({ only: ["DSA-STYLE-006"] })
	const components = check({ only: ["DSA-REACT-002"] })
	assert.deepEqual(
		initializers.diagnostics.map((item) => item.file),
		["src/other.tsx", "src/types.tsx", "src/unrelated.tsx"],
	)
	assert.deepEqual(
		components.diagnostics.map((item) => item.file),
		["src/real.tsx"],
	)
})
