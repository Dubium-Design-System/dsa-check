import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import scenarios from "./audit-050.json" with { type: "json" }

test("Аудит 0.5.0 · все 162 пары без исключений", async (context) => {
	assert.equal(scenarios.length, 324)
	assert.equal(new Set(scenarios.map((item) => item.name)).size, 324)
	const inputs = Object.assign({}, ...scenarios.map((item) => item.files))
	const report = fixture(context, inputs).check()
	assert.equal(report.checkedFiles, 384)
	assert.deepEqual(report.unresolved, [])
	assert.notEqual(report.status, "incomplete")
	for (const scenario of scenarios) {
		await context.test(scenario.name + " " + scenario.rule, () => {
			const hits = report.diagnostics.filter((item) => {
				const wanted = item.ruleId === scenario.rule && Object.hasOwn(scenario.files, item.file)

				return wanted
			})
			const actual = hits.map((item) => {
				return [item.file, item.severity, item.line, item.column]
			})
			assert.deepEqual(
				actual,
				scenario.expected ? [[scenario.file, ...scenario.expected]] : [],
				scenario.files[scenario.file],
			)
		})
	}
})

test("REACT-002 · повторные записи, области видимости и достижимость", (context) => {
	const inputs = {}
	const expected = []
	const sample = (name, code, component = false) => {
		const file = name + ".tsx"
		inputs[file] =
			"const Build=()=>{" +
			code +
			";return node};" +
			(component ? "const ui=<Build/>" : "Build().id") +
			";export {}"
		if (component) {
			expected.push(file)
		}
	}
	const base = "let node:any=<b/>;node=<i/>;"
	sample("array", base + "[node]=[{id:1}]")
	sample("single", "let node:any=<b/>;[node]=[{id:1}]")
	sample("object", base + "({node}={node:{id:1}})")
	sample("alias", base + "({result:node}={result:{id:1}})")
	sample("nested", base + "[{result:node}]=[{result:{id:1}}]")
	sample("loop", base + "for(node of [{id:1}]){}")
	sample("key", base + "for(node in {key:1}){}")
	sample("ordinary", base + "node={id:1}")
	sample("called", base + "const change=()=>{node={id:1}};change()")
	sample("unassigned", "let node;if(ok){node=<i/>}")
	sample("partial", base + "if(ok){node={id:1}}")
	sample("both", "let node;if(ok){node=<i/>}else{node=<b/>}", true)
	sample("unused", base + "const change=()=>{node={id:1}}", true)
	sample("shadow", base + "{let node:any;[node]=[{id:1}]}", true)
	sample("unreachable", base + "if(false){node={id:1}}", true)
	sample("exits", base + "if(ok){node={id:1};throw Error()}", true)
	sample("later", base + "node={id:1};node=<i/>", true)
	sample("same", base, true)
	const report = fixture(context, inputs).check({ only: ["DSA-REACT-002"] })
	assert.deepEqual(report.diagnostics.map((item) => item.file).sort(), expected.sort())
})

test("STYLE-006 · обязательная сигнатура, неизвестный контракт и finally", (context) => {
	const known = "const rows=[1];"
	const first = "rows.filter(item=>{try{if(item){return true}"
	const last = "}finally{if(!item){return false}}})"
	const inputs = {
		"array.ts": known + "rows.filter(item=>{notify()})",
		"typed.ts": "declare const rows:{map(cb:()=>number):void};rows.map(()=>{notify()})",
		"void.ts": "const rows={map(handler:()=>void){handler()}};rows.map(()=>{notify()})",
		"unknown.ts": "declare const rows:any;rows.map(()=>{notify()})",
		"missing.ts": "rows.map(()=>{notify()})",
		"complete.ts": known + first + last,
		"mutated.ts": known + first + "item=1" + last,
		"unstable.ts":
			known + "rows.filter(item=>{try{if(test()){return true}}finally{if(!test()){return false}}})",
		"empty.ts": known + first + last.replace("return false", "return"),
		"same.ts": known + first + last.replace("!item", "item"),
	}
	const sources = Object.fromEntries(
		Object.entries(inputs).map(([name, body]) => {
			return [name, body + ";export {}"]
		}),
	)
	const report = fixture(context, sources).check({ only: ["DSA-STYLE-006"] })
	const observed = Object.fromEntries(
		report.diagnostics.map((item) => {
			return [item.file, item.severity]
		}),
	)
	assert.deepEqual(observed, {
		"array.ts": "error",
		"typed.ts": "error",
		"missing.ts": "warning",
		"unknown.ts": "warning",
		"mutated.ts": "error",
		"unstable.ts": "error",
		"empty.ts": "error",
		"same.ts": "error",
	})
})

test("STYLE-007 · стабильность чтения и число отрицаний", (context) => {
	const inputs = {}
	const expected = []
	const add = (name, expression, warning) => {
		const file = name + ".ts"
		inputs[file] = "const slot={get value(){return Math.random()}};const read=()=>" + expression + ";export {}"
		if (warning) {
			expected.push(file)
		}
	}
	const expressions = [
		"items[index++]",
		"items[++index]",
		"box[next()]",
		"slot.value",
		"slot['value']",
		"items[index+=1]",
		"items[index]",
		"box['key']",
		"size",
	]
	for (const [index, value] of expressions.entries()) {
		add("range" + index, value + ">=0 && " + value + "<9", index < 6)
	}
	add("keyGetter", "slot[key]>=0 && slot[key]<9", true)
	inputs["keyGetter.ts"] = "const key='value';" + inputs["keyGetter.ts"]
	add("optional", "slot?.value>=0 && slot?.value<9", true)
	add("optionalIndex", "items?.[index]>=0 && items?.[index]<9", false)
	add("other", "box.value>=0 && different.value<9", true)
	for (const count of [1, 2, 3, 4]) {
		add("negate" + count, "!".repeat(count) + "store.can()", count >= 3)
	}
	const report = fixture(context, inputs).check({ only: ["DSA-STYLE-007"] })
	assert.deepEqual(report.diagnostics.map((item) => item.file).sort(), expected.sort())
	assert.equal(
		report.diagnostics.filter((item) => {
			return item.reason === "excessive-negation"
		}).length,
		2,
	)
})

test("DATA-005 · происхождение глобального клиента, константные ключи и затенение", (context) => {
	const files = {}
	const matches = []
	const add = (name, code, expected = true) => {
		const file = "src/pages/" + name + ".ts"
		files[file] = code + ";export {}"
		if (expected) {
			matches.push(file)
		}
	}
	add("direct", "self.fetch('/')")
	add("alias", "const send=self.fetch;send('/')")
	add("object", "const {fetch:request}=self;request('/')")
	add("receiver", "const host=self;const method='fetch';host[method]('/')")
	add("key", "const key='fetch';window[key]('/')")
	add("binding", "const key='fetch';const {[key]:request}=globalThis;request('/')")
	add("shadow", "const self={fetch(){}};self.fetch('/')", false)
	add("local", "const task=(window:any)=>window.fetch('/')", false)
	add("opaque", "declare const key:string;window[key]('/')", false)
	const { check } = fixture(context, files)
	const only = check({ only: ["DSA-DATA-005"] }).diagnostics
	assert.deepEqual(only.map((item) => item.file).sort(), matches.sort())
	assert.deepEqual(
		only,
		check().diagnostics.filter((item) => {
			return item.ruleId === "DSA-DATA-005"
		}),
	)
})

test("ARCH-001 · ограничения ключей для пространства имён", (context) => {
	const files = { "src/data/cart/index.ts": "export class CartStore{}; export class Helper{}" }
	const keys = ["'CartStore'", "'Helper'|'CartStore'", "TKey", "keyof typeof Cart", "'Helper'", "TOther"]
	const names = []
	for (const [index, key] of keys.entries()) {
		const file = "src/components/shop/ui/view" + index + ".ts"
		files[file] =
			"import type * as Cart from '../../../data/cart/index';type TKey='CartStore';type TOther='Helper';type TView<Key extends " +
			key +
			">=(typeof Cart)[Key]"
		if (index < 4) {
			names.push(file)
		}
	}
	const { check } = fixture(context, files)
	const only = check({ only: ["DSA-ARCH-001"] }).diagnostics
	assert.deepEqual(
		only.map((item) => item.file),
		names,
	)
	assert.deepEqual(
		only,
		check().diagnostics.filter((item) => {
			return item.ruleId === "DSA-ARCH-001"
		}),
	)
})

test("Метаданные · диапазоны вложенной функции и именованной обёртки", (context) => {
	const files = {}
	for (const name of ["memo", "forwardRef", "observer", "custom"]) {
		const moduleName = name === "observer" ? "mobx-react-lite" : name === "custom" ? "local" : "react"
		files[name + ".tsx"] =
			"import {" +
			name +
			" as wrap} from '" +
			moduleName +
			"'\nconst Card=wrap(()=>{\n const list=items.filter(item=>{\n return item.valid && enabled\n })\n return <div/>\n})"
	}
	const { check } = fixture(context, files)
	const only = check({ only: ["DSA-STYLE-007"] }).diagnostics
	assert.equal(only.length, 4)
	for (const item of only) {
		assert.deepEqual(item.scopeRange, { line: 3, endLine: 5 })
		assert.deepEqual(item.ownerRange, item.file === "custom.tsx" ? undefined : { line: 2, endLine: 7 })
	}
})

test("STYLE-009 · геометрия, граница перед комментарием, локальные операции", (context) => {
	const files = {
		"assign.ts": "const top=Math.max(bounds.top,offset)\nObject.assign(area.style,{top})",
		"attribute.ts":
			"const left=Math.min(width,box.right)\n// Связанный комментарий\ndom.setAttribute('data-measure','')",
		"property.ts": "const lower=bottom-box.bottom-gap\npanel.style.setProperty('--width',width)",
		"height.ts": "const space=Math.max(0,limit)\npanel.style.setProperty('--height',space)",
		"correct.ts": "const top=Math.max(bounds.top,offset)\n\nObject.assign(area.style,{top})",
		"receiver.ts": "const element=document.createElement('span')\nelement.setAttribute('title','text')",
		"transaction.ts": "const offset=tr.mapping.map(to)\ndispatch?.(tr.insert(offset,block))",
		"ignore.ts":
			"let output=0;const store={ignore(value){output=value}}\nconst index=rows.findIndex(match)\nstore.ignore(index)",
		"effect.ts": "let total=0;const finish=()=>{return total++}\nconst job=ready?make():read()\nfinish()",
		"pure.ts": "const finish=()=>1\nconst job=ready?make():read()\nfinish()",
	}
	const inputs = Object.fromEntries(
		Object.entries(files).map(([file, code]) => {
			return [file, code + "\nexport {}"]
		}),
	)
	const report = fixture(context, inputs).check({ only: ["DSA-STYLE-009"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.file),
		["assign.ts", "attribute.ts", "effect.ts", "height.ts", "ignore.ts", "property.ts"],
	)
	assert.match(report.diagnostics[1].action, /перед комментарием на строке 2/)
	assert.equal(report.diagnostics[1].line, 3)
	assert.ok(
		report.diagnostics.every((item) => {
			return item.evidence.length > 1
		}),
	)
})

test("REACT-008 · разметка и текст в массиве, включая копию с дополнительными полями", (context) => {
	const inputs = {}
	for (const [name, transform] of [
		["direct", ""],
		["copy", ".map(item=>({...item,date:1}))"],
	]) {
		inputs[name + ".tsx"] =
			"const items=[{icon:<Icon/>,title:'Now'},{icon:<Clock/>,title:'Later'}]" +
			transform +
			";const list=items.map(item=><button>\n{item.icon}\n{item.title}\n<small>{format(item)}</small>\n</button>);export {}"
	}
	inputs["text.tsx"] =
		"const items=[{icon:'a',title:'b'}]; const view=items.map(item=><p>{item.icon}\n{item.title}\n<small>word</small></p>);export {}"
	const { check } = fixture(context, inputs)
	const only = check({ only: ["DSA-REACT-008"] }).diagnostics
	assert.deepEqual(
		only.map((item) => {
			return [item.file, item.line]
		}),
		[
			["copy.tsx", 3],
			["copy.tsx", 4],
			["direct.tsx", 3],
			["direct.tsx", 4],
		],
	)
	assert.deepEqual(
		only,
		check().diagnostics.filter((item) => {
			return item.ruleId === "DSA-REACT-008"
		}),
	)
})

test("Побочные эффекты · вложенные вызовы с числовым и логическим результатом", (context) => {
	const cases = {
		mutate: "let total=0;const first=()=>++total;const second=()=>{total=0;return true}",
		delegate: "let total=0;const update=()=>total++;const first=()=>update();const second=()=>update()>0",
		pure: "const first=()=>1;const second=()=>true",
	}
	const inputs = {}
	for (const [name, code] of Object.entries(cases)) {
		inputs[name + ".tsx"] =
			code +
			";const view=<button onClick={()=>send(first(),second())}/>;const value=()=>ready&&first();export {}"
	}
	const report = fixture(context, inputs).check({ only: ["DSA-REACT-005", "DSA-STYLE-007"] })
	assert.deepEqual(
		report.diagnostics.map((item) => {
			return [item.file, item.reason]
		}),
		[
			["delegate.tsx", "nested-actions"],
			["mutate.tsx", "nested-actions"],
			["pure.tsx", "compound-condition"],
		],
	)
})

test("REACT-008 · передача через обёртку, порядок spread и непрерывный текст", (context) => {
	const files = {}
	const add = (name, attributes, other = "") => {
		files[name + ".tsx"] =
			"const Field=({lead})=><div>{lead}\n<button/></div>;const Wrap=({icon})=><Field lead={icon}/>;const view=<Wrap " +
			attributes +
			"/>;" +
			other +
			";export {}"
	}
	add("direct", "icon={<Icon/>}")
	add("before", "{...props} icon={<Icon/>}")
	add("after", "icon={<Icon/>} {...props}")
	add("mixed", "icon={<Icon/>}", "const text=<Wrap icon='text'/>")
	files["space.tsx"] = "const view=<p><b>Word</b>{' '}<i>next</i></p>"
	const only = fixture(context, files).check({ only: ["DSA-REACT-008"] })
	assert.deepEqual(
		only.diagnostics.map((item) => item.file),
		["before.tsx", "direct.tsx"],
	)
})
