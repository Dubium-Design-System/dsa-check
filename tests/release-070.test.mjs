import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import ts from "typescript"
import path from "node:path"

const samples = []
let targets = ["STYLE-006"]
const sample = (name, code, expected = {}, dependencies = {}) => {
	const file = "src/components/" + name + "/example.tsx"
	samples.push({ name, file, code: code + "\nexport {}", expected, dependencies, targets })
}
const style = { "STYLE-006": 1 }
const state = "import {useState as useLocal} from 'react';"
sample("state", state + "useLocal(()=>Date.now())")
sample("lazy", "import {lazy as load} from 'react';load(()=>import('mod'))")
sample("alias", state + "const make=useLocal;make(()=>Date.now())")
sample("namespace", "import * as R from 'react';R.useState(()=>Date.now())")
sample("defaultAs", "import {default as R} from 'react';R.useState(()=>Date.now())")
sample("quotedKey", "import * as R from 'react';const {'useState': local}=R;local(()=>Date.now())")
sample(
	"computedKey",
	"import * as R from 'react';const key='useState';const {[key]: local}=R;local(()=>Date.now())",
)
sample("default", "import R from 'react';R['useState'](()=>Date.now())")
sample("shadow", state + "const run=(useState:Function)=>useState(()=>Date.now())", style)
sample("local", "declare function useState(callback:()=>number):number;useState(()=>Date.now())", style)
sample("foreign", "import {lazy} from 'foreign';lazy(()=>import('mod'))", style)
sample("wrapper", "import {lazyWithRetry as lazy} from '../../shared/retry';lazy(()=>import('mod'))", style, {
	"src/shared/retry.ts": "export const lazyWithRetry=loader=>loader()",
})
sample("foreignState", "import {useState} from 'foreign';useState(()=>Date.now())", style)
sample("side", "import {useState} from 'react';useState(()=>(save(),Date.now()))", style)
sample("second", "import {useState} from 'react';useState(1,()=>Date.now())", style)
sample(
	"store",
	"import {useStoreInstance as useLocal} from '@/shared/hooks';useLocal(()=>new TaskStore())",
	{},
	{ "src/shared/hooks/index.ts": "export const useStoreInstance=init=>init()" },
)
sample(
	"stores",
	"import * as Hooks from '../../shared/hooks/index';Hooks.useStoreInstance(()=>({store:new Store()}))",
)
sample(
	"packageStore",
	"import {useStoreInstance} from 'other/src/shared/hooks';useStoreInstance(()=>new Store())",
	style,
)
sample("fakeStore", "import {useStoreInstance} from 'other';useStoreInstance(()=>new Fake())", style)
sample(
	"wrongStore",
	"import {useStoreInstance} from '@/shared/hooks';useStoreInstance(()=>({store:build()}))",
	style,
)
targets = ["STYLE-006"]
const both = "if(item){return 1}if(!item){return 2}"
sample("both", "[1].map(item=>{" + both + "})")
sample("reversed", "[1].map(item=>{if(!item){return 1}if(item){return 2}})")
sample("throws", "[1].map(item=>{if(item){throw Error()}if(!item){return 2}})")
sample("changed", "[1].map(item=>{if(item){return 1}item=1;if(!item){return 2}})", style)
sample("unstable", "[1].map(item=>{if(read()){return 1}if(!read()){return 2}})", style)
sample("empty", "[1].map(item=>{if(item){return}if(!item){return 2}})", style)
sample("partial", "[1].map(item=>{if(item){if(ready){return 1}}if(!item){return 2}})", style)
targets = ["REACT-003"]
sample("view", "const Card=({item})=>{if(item){return <i/>}if(!item){return <b/>}};Card.displayName='Card'")
sample("partialView", "const Card=({item})=>{if(item){return <i/>}};Card.displayName='Card'", { "REACT-003": 1 })

targets = ["DATA-002"]
const palette = "import type * as Palette from '../../data/tones';"
const types = {
	"src/data/tones/index.ts":
		"export class Blue{};export class BlueStore{};export interface IOrder{customer:string};export const order={customer:1}",
}
sample("module", palette + "type TView=(typeof Palette)['Blue']", {}, types)
sample("moduleAlias", palette + "type TBinding=typeof Palette;type TView=TBinding['Blue']")
sample("indexedProduct", palette + "type TView=(typeof Palette)['order']['customer']", { "DATA-002": 1 })
sample("indexedAlias", palette + "type TFields=typeof Palette;type TView=TFields['order']['customer']", {
	"DATA-002": 1,
})
sample("moduleDirect", palette + "type TView=typeof Palette.Blue")
sample("product", palette + "type TView=Palette.IOrder['customer']", { "DATA-002": 1 })
sample("value", palette + "type TView=(typeof Palette.order)['customer']", { "DATA-002": 1 })

targets = ["REACT-001", "REACT-002", "REACT-003"]
const noLabel = { "REACT-002": 1 }
for (const [name, write] of Object.entries({
	direct: "node=<i/>",
	array: "[node]=[<i/>]",
	aliased: "({view:node}={view:<i/>})",
	plainObject: "({node}={node:<i/>})",
	nested: "[{view:node}]=[{view:<i/>}]",
	skip: "[,node]=[{},<i/>]",
	shorthandRhs: "const card=<i/>;({card:node}={card})",
	defaultArray: "[node=<b/>]=[<i/>]",
	defaultObject: "({node=<b/>}={node:<i/>})",
	absentArray: "[node=<i/>]=[]",
	absentObject: "({node=<i/>}={})",
	nestedDefault: "({item:node=<i/>}={item:undefined})",
	last: "[node,node]=[{},<i/>]",
})) {
	for (const initializer of ["", "=<b/>"]) {
		sample(
			name + (initializer ? "Init" : "Blank"),
			"const Card=()=>{let node:any" + initializer + ";" + write + ";return node};const ui=<Card/>",
			noLabel,
		)
	}
}
for (const [name, write] of Object.entries({
	factory: "[node]=[{id:1}]",
	callbackWrite: "[1].forEach(id=>{node={id}})",
	callbackAlias: "const change=(id)=>{node={id}};[1].forEach(change)",
	factoryObj: "({value:node}={value:{id:1}})",
	unknownWrite: "[node]=getPair()",
	rest: "[node]=[...source,<i/>]",
	spreadDefault: "({node=<i/>}={...source})",
	realObject: "[node=<i/>]=[{id:1}]",
	defaultOther: "({node=<i/>}={node:{id:1}})",
	overwrite: "[node,node]=[<i/>,{}]",
})) {
	sample(name, "const Build=()=>{let node:any=<b/>;" + write + ";return node};Build().id")
}
for (const [name, body] of Object.entries({
	tryWrite: "try{node={id};return node}catch{return {id}}",
	switchWrite: "switch(id){case 0:node={id};return node;default:return {id}}",
	loopWrite: "while(true){node={id};return node}",
	readFor: "for(node of [{id}]){return node}",
})) {
	sample(name, "const Build=(id:number)=>{let node:any;[node]=[<i/>];" + body + "};Build(0).id")
}
sample("pairRead", "const Build=()=>{let node:any;[node]=[[<i/>,1] as const];return node};const [view,id]=Build()")
sample(
	"arrayView",
	"const Build=()=>{let node:any;[node]=[[<i/>,1] as const];return node};const view=<Build/>",
	noLabel,
)
sample(
	"tryMarkup",
	"const Build=()=>{let node:any;try{node=<i/>;return node}catch{throw Error()}};const view=<Build/>",
	noLabel,
)
targets = ["REACT-008"]
const jsx = { "REACT-008": 2 }
sample("header", "const view=<>\n{active&&<Icon/>}\n{section.label}\n{show&&<span><Icon/></span>}\n</>", jsx)
sample("headerSpace", "const view=<>\n{active&&<Icon/>}\n\n{section.label}\n\n{show&&<span/>}\n</>")
sample("conditionalText", "const view=<p>\n{show&&<b>Before</b>}\n{section.label}\n{show&&<i>After</i>}\n</p>")
sample(
	"unionLabel",
	"const section:{label:'Dark'|'Light'}={label:'Dark'};const view=<>\n{show&&<Icon/>}\n{section.label}\n{show&&<Mark/>}\n</>",
	jsx,
)
sample("sentence", "const view=<p><b>A</b>\n{section.label}\n<i>B</i></p>")
sample("space", "const view=<><Icon/>\n{' '}\n<Icon/></>")
sample("suffix", "const suffix=active?' ↻':'';const view=<><Icon/>\n{suffix}\n<Icon/></>")
const field = "const Field=({lead})=><div>\n{lead}\n<button/>\n</div>;"
const wrap = "const Wrap=({icon:input})=><Field lead={input}/>;"
const outer = "const Outer=props=><Wrap icon={props.icon}/>;"
const deep = "const Layer=({image})=><Outer icon={image}/>;"
for (const [name, body] of Object.entries({
	none: "<Field lead={<Icon/>}/>",
	one: wrap + "<Wrap icon={<Icon/>}/>",
	two: wrap + outer + "<Outer icon={<Icon/>}/>",
	three: wrap + outer + deep + "<Layer image={<Icon/>}/>",
})) {
	sample(name, field + body, { "REACT-008": 1 })
}
sample("mixed", field + wrap + outer + "const left=<Outer icon={<Icon/>}/>;const right=<Outer icon='a'/>")
sample(
	"recursive",
	field +
		"const First=({icon})=><Second icon={icon}/>;const Second=({icon})=><><First icon={icon}/>\n\n<Field lead={icon}/></>;const child=<First icon={<Icon/>}/>",
)

targets = ["STYLE-007"]
const compound = { "STYLE-007": 1 }
for (const [name, expression] of Object.entries({
	range: "size",
	parens: "(size)",
	cast: "(size as number)",
	nonNull: "size!",
})) {
	sample(name, "const read=(size:number)=>size>=0&&" + expression + "<9")
}
sample("path", "const read=()=>obj.size>=0&&obj['size']<9")
sample("bounds", "const read=()=>obj.size>=0&&other.size<9", compound)
sample("sideIndex", "const read=()=>items[index++]>=0&&items[index++]<9", compound)
sample(
	"badBound",
	"let size=1;const bound={get min(){size=0;return 1}};const read=()=>size>=bound.min&&size<9",
	compound,
)
sample(
	"unionGuard",
	"let size=2;const pure={get min(){return 1}};const dirty={get min(){size++;return 1}};const bound=ready?pure:dirty;const read=()=>size>=bound.min&&size<10",
	compound,
)
sample("goodBound", "let size=1;const bound={get min(){return 1}};const read=()=>size>=bound.min&&size<9")
sample(
	"badBoundKey",
	"let size=1;const bound={get min(){size=0;return 1}};const read=()=>size>=bound['min']&&size<9",
	compound,
)
sample(
	"accessor",
	"const slot={get value(){return Math.random()}};const read=()=>slot.value>=0&&slot.value<9",
	compound,
)

targets = ["STYLE-007", "REACT-005"]
const effects = (name, code, local) => {
	const first = "const first=()=>{" + code + "};"
	sample(
		name,
		first + "const read=()=>ready&&first();const button=<button onClick={()=>send(first(),first())}/>",
		local ? compound : { "REACT-005": 1 },
	)
}
effects("wrappedMutation", "const item={value:1};(item).value++;return item.value", true)
effects("customClear", "const item={clear:()=>{external.value++}};item.clear();return 2", false)
effects("fresh", "const state={value:0};state.value++;return state.value", true)
effects("escapes", "const state={value:0};expose(state);state.value++;return state.value", false)
effects("outerState", "outer.value++;return 1", false)
effects("captured", "const state={value:0};const next=()=>state;state.value++;return next().value", false)
effects("returnState", "const state={value:0};state.value++;return state", false)
effects("localList", "const list=[];list.push(1);return list.length", true)
sample("parameter", "const first=(model)=>{model.value++;return 1};const read=()=>ready&&first(state)")
sample(
	"thisField",
	"class Store{count=0;first(){this.count++;return this.count} run(){return ready&&this.first()}}",
)
targets = ["STYLE-009"]
sample("css", "const top=bounds.bottom+8\npanel.style.top=top+'px'\npanel.style.left='1px'", { "STYLE-009": 1 })
sample("cssMethod", "const top=bounds.bottom+8\npanel.style.setProperty('top',top+'px')", { "STYLE-009": 1 })
sample("cssSpace", "const top=bounds.bottom+8\n\npanel.style.top=top+'px'")
sample("create", "const panel=document.createElement('div')\npanel.style.top='0'")
targets = ["STYLE-007"]
sample("substring", "const read=(text:string)=>ready&&text.includes('a')", compound)
sample("member", "const read=(values:number[])=>ready&&values.includes(1)", compound)
sample("custom", "const read=(target:{includes(value:number):boolean})=>ready&&target.includes(1)", compound)
sample("unknown", "const read=(target:any)=>ready&&target.includes(1)", compound)

test("0.7.0 · правила и контрольные пары", async (context) => {
	const inputs = {}
	for (const entry of samples) {
		assert.ok(!Object.hasOwn(inputs, entry.file))
		Object.assign(inputs, entry.dependencies, { [entry.file]: entry.code })
	}
	inputs["src/components/shop/ui/store.ts"] =
		"import type * as Cart from '../../../data/tones';type TStore=(typeof Cart)['BlueStore']"
	const { check } = fixture(context, inputs)

	const report = check()
	assert.notEqual(report.status, "incomplete")
	assert.deepEqual(report.unresolved, [])
	const messages = {}
	for (const item of report.diagnostics) {
		if (!messages[item.file]) {
			messages[item.file] = []
		}
		messages[item.file].push(item)
	}
	for (const entry of samples) {
		await context.test(entry.name, () => {
			const hits = messages[entry.file] ?? []
			for (const id of entry.targets) {
				const actual = hits.filter((item) => {
					return item.ruleId === "DSA-" + id
				}).length
				const target = entry.expected[id] ?? 0

				assert.equal(actual, target, id + " · " + entry.code)
			}
		})
	}
	const store = messages["src/components/shop/ui/store.ts"]
	assert.deepEqual(
		store.map((item) => item.ruleId),
		["DSA-ARCH-001"],
	)
	for (const [name, pattern] of [
		["substring", /подстрок/i],
		["member", /коллекц|массив/i],
		["custom", /includes/],
		["unknown", /includes/],
	]) {
		const items = messages["src/components/" + name + "/example.tsx"]
		const lookup = items.find((item) => {
			return item.ruleId === "DSA-STYLE-007"
		})
		assert.match(lookup.message, pattern)
		const neutral = name === "unknown" || name === "custom"
		if (neutral) {
			assert.doesNotMatch(lookup.message, /подстрок|коллекц|массива/)
		}
	}
})
test("Публичный DTO · одна запись для псевдонима, разные экспорты сохраняются", (context) => {
	const file = "src/data/cart/index.ts"
	const { check } = fixture(context, {
		[file]: "type TCartDto={id:number}\nexport type TViewDto=TCartDto\nexport type TEditDto=TCartDto",
	})
	const report = check({ only: ["DSA-DATA-003"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[2, 3],
	)
	for (const item of report.diagnostics) {
		assert.equal(item.column, 13)
		assert.deepEqual(item.related, [{ file, line: item.line, column: 22 }])
	}
})
test("Колбэки с одноимённым локальным идентификатором и импортом различаются", (context) => {
	const file = "src/example.ts"
	const { check } = fixture(context, {
		[file]: "import {useState as init} from 'react'\ninit(()=>Date.now())\nconst use=(init:Function)=>{init(()=>Date.now())}\ninit(()=>(save(),Date.now()))",
	})
	const full = check()
	for (const id of ["DSA-STYLE-006", "DSA-TSDOC-003"]) {
		const filtered = check({ only: [id] })
		assert.deepEqual(
			filtered.diagnostics,
			full.diagnostics.filter((item) => {
				return item.ruleId === id
			}),
		)
		assert.deepEqual(
			filtered.diagnostics.map((item) => item.line),
			[3, 4],
		)
	}
})
test("Типизация · компилятор различает два if и if/else при noImplicitReturns", (context) => {
	const { root } = fixture(context, {
		"flow.ts":
			"export const rows=[1].map(item=>{" +
			both +
			"})\nexport const safe=[1].map(item=>{if(item){return 1}else{return 2}})",
	})
	const filename = path.join(root, "flow.ts")
	for (const strict of [true, false]) {
		for (const noImplicitReturns of [true, false]) {
			const program = ts.createProgram([filename], {
				target: ts.ScriptTarget.ESNext,
				noEmit: true,
				types: [],
				strict,
				noImplicitReturns,
				skipLibCheck: true,
			})
			const source = program.getSourceFile(filename)
			const errors = program.getSemanticDiagnostics(source)
			assert.deepEqual(
				errors.map((item) => item.code),
				noImplicitReturns ? [7030] : [],
			)
			const checker = program.getTypeChecker()
			const results = source.statements.map((statement) => {
				return checker.typeToString(
					checker.getTypeAtLocation(statement.declarationList.declarations[0].name),
				)
			})
			assert.equal(results[0].includes("undefined"), strict)
			assert.equal(results[1].includes("undefined"), false)
		}
	}
})

test("Ревью · ссылки на DTO внутри ограничений и параметров по умолчанию", (context) => {
	const file = "src/data/ship/index.ts"
	const { check } = fixture(context, {
		[file]: "type TShipDto={name:string}\nexport type TShip<T extends TShipDto = TShipDto> = T",
	})
	const hits = check({ only: ["DSA-DATA-003"] }).diagnostics
	assert.equal(hits.length, 1)
	assert.equal(hits[0].column, 29)
	assert.deepEqual(hits[0].related, [{ file, line: 2, column: 40 }])
})

test("Ревью · TSDoc на компоненте через локальный псевдоним memo", (context) => {
	const file = "src/Card.tsx"
	const source =
		"import {memo} from 'react'; const memoize=memo;\n/**\n * Выводит заголовок при наличии текста.\n */\nconst Title=memoize(({title})=>{if(!title){return null}return <b>{title}</b>});Title.displayName='Title'"
	const alias = source.replace(
		"import {memo} from 'react'; const memoize=memo;",
		"import * as React from 'react';const {memo:memoize}=React;",
	)
	const { check } = fixture(context, {
		[file]: source,
		"src/Alias.tsx": alias,
		"src/Bracket.tsx": alias.replace("const {memo:memoize}=React", "const memoize=React['memo']"),
	})
	assert.deepEqual(check({ only: ["DSA-TSDOC-003", "DSA-REACT-002", "DSA-STYLE-006"] }).diagnostics, [])
})

test("TSDOC-003 · встроенный выброс ошибки и отдельные асинхронные действия", (context) => {
	const { check } = fixture(context, {
		"throws.ts":
			"run(async()=>{throw unauthorized()})\nrun(async()=>{throw await readError()})\nrun(()=>{clear();throw Error()})",
	})
	const items = check({ only: ["DSA-TSDOC-003"] }).diagnostics
	assert.deepEqual(
		items.map((item) => item.line),
		[2, 3],
	)
})

test("Полностью документированные сценарии не дают побочных блокировок", (context) => {
	const { check } = fixture(context, {
		"src/data/colors/index.ts": "export class Blue {}",
		"src/components/summary/example.tsx": [
			"import type * as Colors from '../../data/colors'",
			"import {useState as useLocal} from 'react'",
			"export type TBlue = (typeof Colors)['Blue']",
			"/**",
			" * Вычисляет время первого отображения компонента.",
			" */",
			"export const useClock=()=>{",
			" const [now]=useLocal(()=>Date.now())",
			"",
			" return now",
			"}",
		].join("\n"),
	})
	assert.deepEqual(check().diagnostics, [])
})

test("Идентификатор оставшегося колбэка не переходит к соседу при снятии диагностики", (context) => {
	const file = "src/subscriptions.ts"
	const second = "subscribe(()=>{prepare();send()})"
	const { check, write } = fixture(context, { [file]: "subscribe(()=>{load();show()})\n" + second })
	const select = () => check({ only: ["DSA-TSDOC-003"] }).diagnostics
	const before = select()
	assert.equal(before.length, 2)
	write(file, "subscribe(()=>{show()})\n" + second)
	const after = select()
	assert.equal(after.length, 1)
	assert.equal(after[0].id, before[1].id)
	assert.notEqual(after[0].id, before[0].id)
})
