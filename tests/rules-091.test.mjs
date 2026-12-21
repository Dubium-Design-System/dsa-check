import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"

const locations = (report) => {
	return report.diagnostics.map((item) => {
		return [item.file, item.line, item.ruleId]
	})
}

test("06 · Конструкторы, псевдонимы, импорт и затенение", (context) => {
	const { check } = fixture(context, {
		"library.js": "export function Entry(){}\nexport const Wrapper=function(){}",
		"usage.js":
			"import {Entry as Item,Wrapper} from './library.js'; const Alias=Item; new Alias();new Wrapper()",
		"control.js": "export function Entry(){};Entry()",
	})
	const report = check({ only: ["DSA-STYLE-001"] })
	assert.deepEqual(locations(report), [["control.js", 1, "DSA-STYLE-001"]])
})
test("07 · В do…while условие остаётся после тела и при continue", (context) => {
	const { check } = fixture(context, {
		"loops.ts":
			"let count=0; do {count++;continue} while(count!==0 && count<2)\nwhile(count!==0 && count<2){count++}",
	})
	const report = check({ only: ["DSA-STYLE-007"] })
	assert.equal(report.diagnostics.length, 2)
	assert.match(report.diagnostics[0].action, /после тела.*continue/)
	assert.doesNotMatch(report.diagnostics[1].action, /после тела/)
})
test("08 · Реэкспорты React сохраняют правила, локальные реализации остаются отдельными", (context) => {
	const { check } = fixture(context, {
		"src/bridge.ts": "export {lazy,useState,memo as wrap} from 'react'",
		"src/api.ts": "export {lazy as load,useState,wrap} from './bridge'",
		"src/own.ts": "export const lazy=(loader:unknown)=>loader",
		"src/own-use.ts": "import {lazy} from './own';lazy(()=>import('./screen'))",
		"src/screen.ts": "export default 1",
		"src/example.tsx":
			"import {load,useState,wrap} from './api';load(()=>import('./screen'));useState(()=>Date.now());export default wrap(()=>{return <main/>})",
		"src/direct.tsx":
			"import {lazy,useState,memo} from 'react';lazy(()=>import('./screen'));useState(()=>Date.now());export default memo(()=>{return <main/>})",
	})
	const only = ["DSA-STYLE-006", "DSA-REACT-002", "DSA-REACT-006", "DSA-REACT-007"]
	const report = check({ only })
	const byFile = (file) => {
		return report.diagnostics
			.filter((item) => {
				return item.file === file
			})
			.map((item) => item.ruleId)
	}
	assert.deepEqual(byFile("src/example.tsx"), only.slice(1))
	assert.deepEqual(byFile("src/direct.tsx"), only.slice(1))
	assert.deepEqual(byFile("src/own-use.ts"), ["DSA-STYLE-006"])
	for (const id of only) {
		const selection = check({ only: [id] })
		assert.deepEqual(
			selection.diagnostics,
			report.diagnostics.filter((item) => {
				return item.ruleId === id
			}),
		)
	}
})
test("10 · Событие отличается от массива событий", (context) => {
	const { check } = fixture(context, {
		"events.ts":
			"const count=(clicks:MouseEvent[])=>clicks.length\nconst size=(clicks:Array<MouseEvent>)=>clicks.length\nconst handler=(click:MouseEvent)=>click.target",
	})
	const report = check({ only: ["DSA-STYLE-003"] })
	assert.deepEqual(locations(report), [["events.ts", 3, "DSA-STYLE-003"]])
})
test("11 · Подсказка сохраняет остаток, переименованный ключ и значение по умолчанию", (context) => {
	const { check } = fixture(context, {
		"rest.ts": "const {id,...attrs}=obj",
		"default.ts": "const {attrs={}}=obj",
		"alias.ts": "const {config:attrs=[]}=obj",
	})
	const result = check({ only: ["DSA-STYLE-004"] })
	const messages = result.diagnostics.map((item) => item.message)
	assert.equal(messages.length, 3)
	assert.match(messages[0], /config: attributes = \[\]/)
	assert.match(messages[1], /attrs: attributes = \{\}/)
	assert.match(messages[2], /\.\.\.attributes/)
})
test("12 · Конструктор принимает колбэк, обычное свойство возвращает флаг", (context) => {
	const { check } = fixture(context, {
		"case.ts":
			"const app={isReady:()=>true};app.isReady()\nnew Promise<void>(resolve=>resolve())\nnew Promise<void>(resolve=>{resolve()})\nitems.some(item=>item.ready)",
	})
	const report = check({ only: ["DSA-STYLE-006"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[2, 4],
	)
})
test("13 · Устаревший JSX-атрибут и вызов перегруженной функции в скобках", (context) => {
	const { check } = fixture(context, {
		"overload.ts":
			"/** @deprecated */\ndeclare function read(value:number):number\ndeclare function read(value:string):string\n;read('name');\n(read)('name');\nread(1);\n(read)(1)",
		"view.tsx":
			"interface IProps {\n/** @deprecated */\nold?:boolean;current?:boolean }\ndeclare const Panel:(props:IProps)=>any;const view=<Panel old current/>;\ndeclare const panel:IProps;panel.old",
	})
	const result = check({ only: ["DSA-STYLE-008"] })
	assert.deepEqual(
		result.diagnostics.map((item) => item.line),
		[6, 7, 4, 5],
	)
})
test("14 · Компонент возвращает массив JSX через map, фабрика преобразует данные", (context) => {
	const { check } = fixture(context, {
		"src/options.tsx":
			"const Rows=()=>[1].map(id=>{return <li key={id}/>}); export default Rows;const Panel=()=>{return <Rows/>};Panel.displayName='Panel'",
		"src/factory.tsx": "const Factory=()=>[1].map(id=>{return {id}});export default Factory",
	})
	const only = ["DSA-REACT-001", "DSA-REACT-002", "DSA-REACT-003", "DSA-REACT-006"]
	const result = check({ only })
	assert.deepEqual(result.diagnostics.map((item) => item.ruleId).sort(), only)
	assert.ok(
		result.diagnostics.every((item) => {
			return item.file === "src/options.tsx"
		}),
	)
})
test("15 · Скобки у получателя displayName", (context) => {
	const { check } = fixture(context, {
		"valid.tsx": "export const Card=()=>{return <div/>};(Card).displayName='Card'",
		"invalid.tsx": "export const Menu=()=>{return <div/>};(Menu).displayName='Card'",
	})
	assert.deepEqual(locations(check({ only: ["DSA-REACT-002"] })), [["invalid.tsx", 1, "DSA-REACT-002"]])
})
test("16 · Анонимный класс React вне страницы и в точке входа страницы", (context) => {
	const code =
		"import {Component} from 'react';export default class extends Component {render(){return <main/>}}"
	const { check } = fixture(context, {
		"src/pages/account/page.tsx": code,
		"src/components/view.tsx": code,
		"src/plain.tsx": "export default class { read(){return 1} }",
	})
	assert.deepEqual(locations(check({ only: ["DSA-REACT-006"] })), [
		["src/components/view.tsx", 1, "DSA-REACT-006"],
	])
})
test("28 · Время и часовой пояс образуют фразу", (context) => {
	const { check } = fixture(context, {
		"sample.tsx":
			"const label=<p><strong>12:30</strong> <abbr>UTC</abbr></p>\nconst group=<div><Button/><Input/></div>",
	})
	assert.deepEqual(locations(check({ only: ["DSA-REACT-008"] })), [["sample.tsx", 2, "DSA-REACT-008"]])
})

test("07 · Проверка вложенного while не наследует совет для внешнего do", (context) => {
	const { check } = fixture(context, {
		"repeat.ts": "let item=0;do {while(item!==0 && item<2){item++}}while(ready)",
	})
	const result = check({ only: ["DSA-STYLE-007"] })
	assert.equal(result.warnings, 1)
	assert.doesNotMatch(result.diagnostics[0].action, /после тела/)
})
test("08 · Локальный импорт с последующим экспортом сохраняет реальную функцию React", (context) => {
	const { check } = fixture(context, {
		"src/hooks.ts": "import {useState as init} from 'react'; export {init as begin}",
		"src/main.ts": "import {begin} from './hooks'; begin(()=>Date.now())",
	})
	assert.deepEqual(check({ only: ["DSA-STYLE-006"] }).diagnostics, [])
})
