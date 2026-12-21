import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"

const functionDocumentationRule = "DSA-TSDOC-003"

test("23 · Комментарий между токенами, текст JSX и строковые литералы", (context) => {
	const { check } = fixture(context, {
		"view.tsx": "const text=<span>/** @notDefined */</span>",
		"string.ts": "const message='/** @notDefined */'",
		"object.ts": "const item={/** @notDefined */field:1}",
		"argument.ts": "declare function show(/** @notDefined */ value:string):void",
		"trailing.ts": "export {} /** @notDefined */",
	})
	for (const id of ["DSA-TSDOC-001", "DSA-TSDOC-002"]) {
		const report = check({ only: [id] })
		assert.deepEqual(
			report.diagnostics.map((item) => item.file),
			["argument.ts", "object.ts", "trailing.ts"],
		)
	}
})

test("24 · Колбэк в тернарном аргументе и сохранённая функция", (context) => {
	const { check } = fixture(context, {
		"simple.ts": "run(ready ? ()=>1 : undefined)",
		"nested.ts": "run(ready ? (enabled ? ()=>1 : undefined) : undefined)",
		"complex.ts": "run(ready ? change=>{send(change);clear()} : undefined)",
		"commented.ts":
			"run(ready ?\n/**\n * Выполняет все записи при сохранении.\n */\n()=>{save();send()} : undefined)",
		"named.ts": "const callback=ready?()=>1:undefined",
	})
	const report = check({ only: [functionDocumentationRule] })
	assert.deepEqual(
		report.diagnostics.map((item) => {
			return [item.file, item.reason]
		}),
		[
			["commented.ts", "complex-inline-callback"],
			["complex.ts", "complex-inline-callback"],
			["named.ts", "missing-function-doc"],
		],
	)
})
test("25 · Условные записи и чистые предикаты", (context) => {
	const { check } = fixture(context, {
		"case.ts": [
			"let hits=0",
			"[1].forEach(value=>{ value && hits++ })",
			"[1].forEach(value=>{ value && (hits=42) })",
			"[1].some(value=>{ return value && hits })",
			"[1].forEach(value=>{ value || save() })",
		].join(";\n"),
	})
	assert.deepEqual(
		check({ only: [functionDocumentationRule] }).diagnostics.map((item) => item.line),
		[2, 3, 5],
	)
})
test("26 · Синхронный then и промис по строковому ключу", (context) => {
	const { check } = fixture(context, {
		"checks.ts": [
			"declare const step:{then():number}",
			"declare const load:Promise<number>",
			"const key='then'",
			"[1].map(()=>step.then())",
			"[1].map(()=>load[key](Number))",
			"[1].map(()=>load.then(Number))",
		].join(";\n"),
	})
	assert.deepEqual(
		check({ only: [functionDocumentationRule] }).diagnostics.map((item) => item.line),
		[5, 6],
	)
})
test("27 · Настоящий тег пакета и его упоминание в коде", (context) => {
	const { check } = fixture(context, {
		"tag.ts": "/**\n * Документация проекта.\n * @packageDocumentation\n */\nexport const read=()=>1",
		"text.ts":
			"/**\n * Ищет тег `@packageDocumentation`.\n */\nexport const check=(text:string)=>text.includes('@packageDocumentation')",
	})
	assert.deepEqual(
		check({ only: [functionDocumentationRule] }).diagnostics.map((item) => item.file),
		["tag.ts"],
	)
})
