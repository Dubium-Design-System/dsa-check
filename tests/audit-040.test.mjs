import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import scenarios from "./audit-040.json" with { type: "json" }

// Одиночное отрицание простого вызова допустимо. В шести примерах rows не объявлен.
const simpleMethod = new Set(["S7-0+"])
const unknownContract = new Set(["S6-0+", "S6-1+", "S6-2+", "S6-3+", "S6-4+", "S6-5+"])
test("Аудит 0.4.0 · 162 пары из отчёта, проверка правил, уровней и координат", async (context) => {
	assert.equal(scenarios.length, 324)
	assert.equal(new Set(scenarios.map((item) => item.name)).size, 324)
	const inputs = Object.assign({}, ...scenarios.map((item) => item.files))
	const report = fixture(context, inputs).check()
	assert.notEqual(report.status, "incomplete")
	assert.equal(report.checkedFiles, 372)
	for (const scenario of scenarios) {
		await context.test(scenario.name + " " + scenario.rule, () => {
			const items = report.diagnostics.filter((item) => {
				const targetRule = item.ruleId === scenario.rule && Object.hasOwn(scenario.files, item.file)

				return targetRule
			})

			if (simpleMethod.has(scenario.name)) {
				assert.deepEqual(scenario.expected, ["warning", 1, 16])
				assert.deepEqual(items, [])
				return
			}

			if (unknownContract.has(scenario.name)) {
				assert.deepEqual(scenario.expected, ["error", 1, 10])
				assert.deepEqual(
					items.map((item) => {
						return [item.reason, item.severity, item.line, item.column]
					}),
					[["unknown-callback-contract", "warning", 1, 10]],
				)
				return
			}

			const actual = items.map((item) => {
				return [item.severity, item.line, item.column]
			})
			assert.deepEqual(actual, scenario.expected ? [scenario.expected] : [], scenario.files[scenario.file])
		})
	}
})

test("Фабрики кортежей, массивы разметки и повторная запись JSX", (context) => {
	const inputs = {
		"pair.tsx": "const PairText=()=>[<div/>, 'meta'] as const;const [view,label]=PairText()",
		"factory.tsx": "const MakePair=()=>[<b/>,()=>{}] as const;const [view,run]=MakePair();run()",
		"alias.tsx": "const save=()=>true;const Build=()=>[<i/>,save] as const",
		"plain.tsx": "const Build=()=>[<i/>,{kind:'metadata'}]",
		"array.tsx": "const MakePair=()=>[<b/>,<i/>];const view=<MakePair/>",
		"row.tsx": "const Row=()=>{let node=<b/>;node=<i/>;return node};const view=<Row/>",
		"null.tsx": "const View=()=>{let node=<b/>;node=null;return node}",
		"nested.tsx": "const Pair=()=>[<i/>,[<i/>,()=>{}]]",
		"mixed.tsx": "const Cards=()=>[<b/>,null,2,'text'];const view=<Cards/>",
	}
	const report = fixture(context, inputs).check({ only: ["DSA-REACT-001", "DSA-REACT-002", "DSA-REACT-003"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.file),
		["array.tsx", "array.tsx", "mixed.tsx", "mixed.tsx", "row.tsx"],
	)
})

test("Возвраты · методы массивов и пользовательские контракты", (context) => {
	const methods = [
		"map",
		"filter",
		"some",
		"every",
		"find",
		"findIndex",
		"findLast",
		"findLastIndex",
		"flatMap",
		"sort",
		"toSorted",
		"reduce",
		"reduceRight",
	]
	const files = {}
	for (const method of methods) {
		const final = method.startsWith("reduce") ? ",0" : ""
		files[method + ".ts"] =
			"const items=[1,0,2];items." +
			method +
			"((item,index)=>{if(index){return item}}" +
			final +
			");export {}"
		files[method + ".good.ts"] =
			"const items=[1,0,2];items." + method + "((item,index)=>{return item+index}" + final + ");export {}"
		files[method + ".void.ts"] =
			"declare const store:{" +
			method +
			"(handler:()=>void):void};store." +
			method +
			"(()=>{log()});export {}"
	}
	files["global.ts"] = "declare function map(handler:()=>void):void;map(()=>{log()});export {}"
	files["custom.ts"] =
		"declare const model:{map(handler:()=>number):void};model.map(()=>{if(ok){return 1}});export {}"
	files["forEach.ts"] = "[1,2].forEach((value)=>{log(value)})"
	const report = fixture(context, files).check({ only: ["DSA-STYLE-006"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.file).sort(),
		[
			...methods.map((method) => {
				return method + ".ts"
			}),
			"custom.ts",
		].sort(),
	)
})

test("ARCH-001 · индексированные типы и псевдонимы пространства имён", (context) => {
	const files = {
		"src/data/cart/index.ts": "export class CartStore {}; export class Helper {}; export interface IModel {}",
	}
	const types = [
		"Cart.CartStore",
		"InstanceType<(typeof Cart)['CartStore']>",
		"InstanceType<TSpace[TKey]>",
		"(typeof Cart)['CartStore'|'Helper']",
		"Cart.IModel",
		"(typeof Cart)['Helper']",
	]
	for (const [index, value] of types.entries()) {
		files["src/components/shop/ui/card" + index + ".ts"] =
			"import type * as Cart from '../../../data/cart/index';type TSpace=typeof Cart;type TKey='CartStore';type TView=" +
			value
	}
	const result = fixture(context, files).check({ only: ["DSA-ARCH-001"] })
	assert.deepEqual(result.unresolved, [])
	assert.deepEqual(
		result.diagnostics.map((item) => {
			return item.file.slice(-4)
		}),
		["0.ts", "1.ts", "2.ts", "3.ts"],
	)
})
test("REACT-008 · текст, JSX-свойства и самостоятельные элементы внутри span", (context) => {
	const files = {
		"phrase.tsx": "const view=<p>Hello <b>New</b>\n<em>York</em>!</p>",
		"spaced.tsx": "const view=<p><b>New</b>{' '}<em>York</em></p>",
		"interactive.tsx": "const view=<div><span><button/></span><span><input/></span></div>",
		"control.tsx": "const view=<div><span><button/></span>\n\n<span><input/></span></div>",
		"prop.tsx":
			"const Row=({icon})=>{return <p>{icon}<span>York</span></p>};const view=<Row icon={<b>New</b>}/>;export {}",
		"image.tsx":
			"const Row=({icon})=>{return <div>{icon}<span>Name</span></div>};const view=<Row icon={<Icon/>}/>;export {}",
	}
	const report = fixture(context, files).check({ only: ["DSA-REACT-008"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.file),
		["image.tsx", "interactive.tsx"],
	)
})
test("STYLE-007 · вызовы, приведение к boolean, диапазон и побочные действия", (context) => {
	const source = [
		"const one=()=>!source.user.read()",
		"const two=()=>!source['user'].read()",
		"const three=()=>!source.user['read']()",
		"const flag=()=>!!source.user.read()",
		"const within=()=>value>=lower&&value<upper",
		"let total=0;const save=()=>{total++;return true};const run=()=>ok&&save()",
		"const test=()=>{let count=0;count++;return count>0};const valid=()=>ok&&test()",
		"const clear=()=>{store.ready=false;return true};const reset=()=>ok&&clear()",
		"const many=()=>!(first||second||third||fourth)",
	].join("\n")
	const report = fixture(context, { "conditions.ts": source }).check({ only: ["DSA-STYLE-007"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[1, 2, 3, 7, 9],
	)
	assert.deepEqual(report.diagnostics.at(-1).evidence, ["first", "second", "third", "fourth"])
})
test("Разделение этапов и связанных изменений", (context) => {
	const source = [
		"const start=()=>{const command=media?make():read()\nclose()\nrun(command)}",
		"const choose=()=>{const index=items.findIndex(match)\nstore.setDisliked(id,true)}",
		"const setup=()=>{const element=document.createElement('div')\nelement.className='panel'}",
		"const transfer=()=>{const target=record.positions.map(to)\ndispatch(record.insert(target,item))}",
		"const separate=()=>{const index=items.findIndex(match)\n\nstore.setDisliked(id,true)}",
	].join("\n")
	const report = fixture(context, { "actions.ts": source }).check({ only: ["DSA-STYLE-009"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[2, 5],
	)
})
test("REACT-005 · вложенные действия, вычисления и последовательности", (context) => {
	const cases = [
		"send(clear(),save())",
		"send(size,limit)",
		"send(size(),measure())",
		"const first=(go(),stop())",
		"ok&&save()",
	]
	const report = fixture(context, {
		"actions.tsx": cases
			.map((body, index) => {
				return "const view" + index + "=<button onClick={()=>{" + body + "}}/>"
			})
			.join("\n"),
	}).check({ only: ["DSA-REACT-005"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.reason),
		["nested-actions", "sequence", "conditional-action"],
	)
})
test("Диагностика · ближайшая функция и владелец, согласованность форматов", (context) => {
	const { check, run } = fixture(context, {
		"input.ts":
			"class Store {\nget filtered(){\nreturn data.filter(item=>{\nreturn item.active&&item.ready\n})\n}\n}",
	})
	const report = check({ only: ["DSA-STYLE-007"] })
	const item = report.diagnostics[0]
	assert.deepEqual(item.scopeRange, { line: 3, endLine: 5 })
	assert.deepEqual(item.ownerRange, { line: 2, endLine: 6 })
	const hasRisks = item.changeRisk && item.codeRisk
	assert.ok(hasRisks)
	assert.equal(item.severitySource, "rule")
	const output = run("--format", "ai", "--only", "DSA-STYLE-007")
	assert.ok(output.stdout.includes(item.id))
})
test("Идентификаторы · удаление соседа, пробелы, комментарии, разные условия", (context) => {
	const { check, write } = fixture(context, { "id.ts": "const run=()=>{if(ok) go();if(ready) go();}" })
	const diagnostics = () => check({ only: ["DSA-STYLE-005"] }).diagnostics
	const [first, second] = diagnostics()
	assert.notEqual(first.id, second.id)
	write("id.ts", "const run = () => { if (ready) go( /* comment */ ); }")
	assert.equal(diagnostics()[0].id, second.id)
})
test("ARCH-003 · публичный символ, декларация и проверка цикла", (context) => {
	const files = {
		"src/shared/ui/index.ts": "export * from './label'",
		"src/shared/ui/label.ts": "export const Label=1",
		"src/pages/test/page.ts": "import {Label} from '../../shared/ui/label'",
	}
	const report = fixture(context, files).check({ only: ["DSA-ARCH-003"] })
	assert.deepEqual(report.diagnostics[0].boundary, {
		entry: "src/shared/ui/index.ts",
		cycle: false,
		exports: [{ name: "Label", sameSymbol: true, declaration: "src/shared/ui/label.ts" }],
	})
})
test("Расширения исходников и исключения", (context) => {
	const files = {}
	for (const extension of ["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts"]) {
		files["file." + extension] = "export {}"
		files["file.generated." + extension] = "export {}"
	}
	for (const extension of ["mtsx", "ctsx", "mjsx", "cjsx", "d.ts", "d.cts", "d.mts", "min.js"]) {
		files["invalid." + extension] = "export {}"
	}
	const report = fixture(context, files).check({ only: ["DSA-STYLE-001"], timings: true })
	assert.equal(report.checkedFiles, 8)
	for (const name of [
		"discover",
		"read",
		"hash",
		"configuration",
		"program",
		"checker",
		"markupProps",
		"deprecatedNames",
	]) {
		assert.ok(report.timings[name] >= 0)
	}
})

test("Оптимизация деклараций · сигнатуры и устаревшие символы совпадают с обычной программой", (context) => {
	const prefix = "node_modules/my-catalog/"
	const files = {
		"example.ts": "import {Entry100,Entry101} from 'my-catalog'; Entry100({value:2}); Entry101({value:1})",
		[prefix + "types.d.ts"]: "export interface IInput{value:number}",
		[prefix + "package.json"]: JSON.stringify({ name: "my-catalog", types: "./index.d.ts" }),
	}
	const entries = []
	for (let index = 0; index < 600; index++) {
		const name = "Entry" + index
		entries.push("export { default as " + name + ' } from "./' + name + '.js";')
		const description = index === 100 ? "/** @deprecated Use next. */" : ""
		files[prefix + name + ".d.ts"] =
			'import type { IInput } from "./types.js";\n' +
			description +
			"\nexport declare const " +
			name +
			': ({ value }: IInput) => import("./types.js").IInput;\nexport default ' +
			name +
			";"
	}
	files[prefix + "index.d.ts"] = entries.join("\n")
	const { check, write } = fixture(context, files)
	const original = check({ compactDeclarations: false, timings: true })
	const compact = check({ timings: true })
	assert.equal(original.timings.catalogDeclarations, 0)
	assert.equal(compact.timings.catalogDeclarations, 600)
	assert.deepEqual(compact.diagnostics, original.diagnostics)
	assert.ok(
		compact.diagnostics.some((item) => {
			return item.ruleId === "DSA-STYLE-008"
		}),
	)
	write(prefix + "Entry599.d.ts", files[prefix + "Entry599.d.ts"] + "\nexport type TExtra=number")
	assert.equal(check({ timings: true }).timings.catalogDeclarations, 0)
})

test("STYLE-004 · одиночный запуск сохраняет подсказку о ключе объекта", (context) => {
	const file = "src/data/sample/types.ts"
	const { check } = fixture(context, { [file]: "const headerCols=3;export const value={headerCols}" })
	const selected = check({ only: ["DSA-STYLE-004"] })
	const complete = check().diagnostics.filter((item) => {
		return item.ruleId === "DSA-STYLE-004"
	})

	assert.deepEqual(selected.diagnostics, complete)
	assert.match(complete[0].action, /headerCols: headerColumns/)
})

test("STYLE-006 · решение по сигнатуре перегрузки и без правок void", (context) => {
	const { check } = fixture(context, {
		"input.ts": [
			"declare function map(handler:()=>void, mode:'run'): void",
			"declare function map(handler:()=>number, mode:'read'): number",
			"map(()=>{log()},'run')",
			"map(()=>{log()},'read')",
			"map(()=>log(),'run')",
		].join("\n"),
	})
	const result = check({ only: ["DSA-STYLE-006"] })
	const items = result.diagnostics.map((item) => {
		return [item.line, item.reason, item.fixable]
	})

	assert.deepEqual(items, [
		[4, "incomplete-return", false],
		[5, "dsa-style-006", false],
	])
})

test("Публичная точка входа · цикл сохраняется в JSON", (context) => {
	const { check } = fixture(context, {
		"src/pages/shop/page.ts": "import { label } from '../../shared/ui/label'",
		"src/shared/ui/label.ts": "export const label=1",
		"src/shared/ui/index.ts": "export * from './label'; import '../../pages/shop/page'",
	})
	const report = check({ only: ["DSA-ARCH-003"] })
	const item = report.diagnostics[0]

	assert.equal(item.reason, "entry-cycle")
	assert.equal(item.boundary.cycle, true)
	assert.equal(item.boundary.exports[0].sameSymbol, true)
})
