import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fixture } from "./fixture.mjs"

const rule = "DSA-TSDOC-003"
const description = "/**\n * Возвращает код для выбора текущего элемента.\n */\n"
const missing = "missing-function-doc"
const complex = "complex-inline-callback"

test("TSDOC-003 · привязка комментария, охват и исключения", async (context) => {
	const scenarios = [
		["tiny.ts", "const read=()=>1", [missing]],
		["public.ts", "export const read=()=>1", [missing]],
		["local.ts", description + "const outer=()=>{const nested=()=>1;return nested()}", [missing]],
		["typed.mts", "export const read:()=>number=()=>1", [missing]],
		["assertion.cts", "const read=((()=>1) as ()=>number)", [missing]],
		["declaration.ts", "function read(){return 1}", [missing]],
		["expression.ts", "const read=function fetchCode(){return 1}", [missing]],
		["anonymous.ts", "export default ()=>1", [missing]],
		["named.ts", "use(function select(item){return item.id})", [missing]],
		[
			"methods.ts",
			"class Model{constructor(){} #read(){return 1} private load=()=>1; get code(){return 1} set code(value:number){}}",
			[missing, missing, missing, missing, missing],
		],
		["object.ts", "const api={read(){return 1},load:()=>1}", [missing, missing]],
		["assignment.ts", "let read:()=>number;read=()=>1", [missing]],
		["hook.ts", "const useCode=()=>useState(()=>1)", [missing]],
		["component.tsx", "const Card=()=>{return <article/>}", [missing]],
		[
			"wrapper.tsx",
			"import {memo as cache,forwardRef} from 'react';const Card=cache(forwardRef(()=>null))",
			[missing],
		],
		[
			"observer.tsx",
			"import {observer as watch} from 'mobx-react-lite';" +
				"\n" +
				description +
				"export const Card=watch(()=>{return <span/>})",
			[],
		],
		["handler.tsx", "import {useCallback as bind} from 'react';const submit=bind(()=>save(),[])", [missing]],
		["named-argument.ts", "const select=(item)=>item.id;items.map(select)", [missing]],
		[
			"wrapped.tsx",
			description + "export const Card=memo(observer(()=>{if(ok){return <b/>}return null}))",
			[],
		],
		["exported.ts", description + "export const read=()=>1", []],
		["default.ts", description + "export default function read(){return 1}", []],
		[
			"property.ts",
			"const api={\n" + description + "get code(){return 1},\n" + description + "read:()=>1}",
			[],
		],
		["pair.ts", "class Model{\n" + description + "get code(){return 1}\nset code(value:number){}}", [missing]],
		["separate.ts", description + "const first=()=>1,second=()=>2", [missing]],
		["adjacent.ts", description + "const first=1\nconst second=()=>2", [missing]],
		["tags.ts", "/**\n * @param item - Элемент\n */\nconst read=(item)=>item.id", [missing]],
		["empty.ts", "/**\n *\n */\nconst read=()=>1", [missing]],
		["ordinary.ts", "// Возвращает код.\n/* Возвращает код. */\nconst read=()=>1", [missing]],
		["literal.ts", "const text='/** Описание */'\nconst read=()=>1", [missing]],
		["same-line.ts", "/** Возвращает код. */\nconst read=()=>1", []],
		["crlf.ts", "\uFEFF" + description.replaceAll("\n", "\r\n") + "export const read=()=>1", []],
		[
			"abstract.ts",
			"abstract class Model{abstract read():number};interface IModel{read():number};declare function read():number;type TRead=()=>number",
			[],
		],
		[
			"overloads.ts",
			description +
				"function read(code:number):number;function read(code:string):string;function read(code:unknown){return code}",
			[],
		],
		[
			"overload-body.ts",
			"function read(code:number):number;\n" + description + "function read(code:unknown){return code}",
			[],
		],
		[
			"overload-missing.ts",
			"function read(code:number):number;function read(code:unknown){return code}",
			[missing],
		],
		[
			"anonymous-map.ts",
			"items.map(item=>item.id);items.filter(item=>{return item.enabled});items.forEach(item=>{save(item)})",
			[],
		],
		["jsx.tsx", "const view=<button onClick={()=>{save()}}/>", []],
		["cleanup.ts", "useEffect(()=>{return ()=>{disconnect()}},[])", []],
		["wrapped-map.ts", "items.map(((item)=>item.id) as Mapper)", []],
		["branch.ts", "items.filter(item=>{if(item.active){return true}return false})", [complex]],
		["two.tsx", "const view=<button onClick={()=>{save();close()}}/>", [complex]],
		["conditional.tsx", "const view=<button onClick={()=>ready&&save()}/>", [complex]],
		["package.ts", "/**\n * Утилиты отображения.\n * @packageDocumentation\n */\nconst read=()=>1", [missing]],
		[
			"nested-wrapper.tsx",
			"import {memo as cache,forwardRef} from 'react';\n" +
				description +
				"export const Card=cache(forwardRef(()=>null))",
			[],
		],
		[
			"scope.ts",
			description + "const outer=()=>{\n" + description + "const nested=()=>1;return nested()}",
			[],
		],
		["ternary.ts", "items.map(item=>item.active?1:0)", [complex]],
		["comma.ts", "run(()=>(save(),close()))", [complex]],
		["await.ts", "run(async()=>{await save()})", [complex]],
		["promise.ts", "run(()=>save().then(close))", [complex]],
		["callback.ts", description + "const list=items.filter(item=>{save();return item.enabled})", [complex]],
		["unrelated.ts", "import {memo} from 'other';const data=memo(()=>1)", []],
		["plain.js", "const read=()=>1", []],
		["plain.jsx", "const Card=()=> <div/>", []],
	]
	const inputs = Object.fromEntries(
		scenarios.map(([file, source]) => {
			return [file, source + "\nexport {}"]
		}),
	)
	const { check } = fixture(context, inputs)
	const report = check({ only: [rule] })
	assert.equal(report.checkedFiles, scenarios.length)
	assert.notEqual(report.status, "incomplete")
	assert.deepEqual(report.unresolved, [])
	const all = check()
	assert.deepEqual(
		report.diagnostics,
		all.diagnostics.filter((item) => {
			return item.ruleId === rule
		}),
	)
	for (const [file, source, expected] of scenarios) {
		await context.test(file, () => {
			const selected = report.diagnostics.filter((item) => {
				return item.file === file
			})
			assert.deepEqual(
				selected.map((item) => item.reason),
				expected,
				source,
			)
			for (const item of selected) {
				assert.equal(item.fixable, false)
				assert.equal(item.severity, "error")
				assert.equal(item.documentation, "tsdoc/SKILL.md")
				assert.ok(item.documentVersion)
			}
		})
	}
	const layout = all.diagnostics.filter((item) => {
		return item.file === "same-line.ts"
	})
	assert.deepEqual(
		layout.map((item) => item.ruleId),
		["DSA-TSDOC-001"],
	)
})
test("TSDOC-003 · CLI, координаты, отсутствие автогенерации и отдельная проверка", (context) => {
	const source = "export const read=()=>1\n"
	const { check, run, root, write } = fixture(context, { "src/read.ts": source })
	const complete = check()
	const selected = check({ only: [rule] })
	assert.deepEqual(selected.diagnostics, complete.diagnostics)
	assert.deepEqual(check({ exclude: [rule] }).diagnostics, [])
	assert.equal(run("--only", rule).status, 1)
	const help = JSON.parse(run("--explain", rule, "--format", "json").stdout)
	assert.equal(help.section, "Обязательное документирование функций")
	assert.match(help.recommendation, /texttodoc/)
	const item = selected.diagnostics[0]
	assert.deepEqual([item.line, item.column, item.endColumn], [1, 14, 18])
	assert.equal(item.scope, "read")
	assert.equal(item.documentVersion, help.documentVersion)
	const fixed = check({ only: [rule], fix: true })
	assert.equal(fixed.fixed, 0)
	assert.equal(readFileSync(path.join(root, "src/read.ts"), "utf8"), source)
	write("src/read.ts", description + source)
	assert.equal(run("--strict").status, 0)
})
