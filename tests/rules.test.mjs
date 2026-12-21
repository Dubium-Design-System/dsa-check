import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { rules } from "../dist/index.js"
import { fixture } from "./fixture.mjs"

const additions = {
	"DSA-STYLE-008": [
		"src/demo.ts",
		"/** @deprecated замените на fresh */\nconst old = 2; const result=old",
		"const fresh=2;const result=fresh",
	],
	"DSA-STYLE-009": [
		"src/demo.ts",
		"const run=()=>{\nif(!ready){return}\nsave()\n}",
		"const run=()=>{\nif(!ready){return}\n\nsave()\n}",
	],
	"DSA-REACT-005": [
		"src/demo.tsx",
		"const node=<button onClick={()=>{save();close()}}/>",
		"const node=<button onClick={save}/>",
	],
	"DSA-REACT-006": [
		"src/components/auth/login.tsx",
		"export default function Login(){return <div/>}",
		"export const Login=()=>{return <div/>}",
	],
	"DSA-REACT-007": [
		"src/demo.tsx",
		"export default observer(()=> <div/>)",
		"const Card=observer(()=>{return <div/>}); Card.displayName='Card'",
	],
	"DSA-REACT-008": ["src/demo.tsx", "const view=<><div/>\n<div/></>", "const view=<><div/>\n\n<div/></>"],
	"DSA-DATA-002": ["src/data/demo/view.ts", "type TPart=TOrder['rows'][number]", "type TPart=TRow"],
	"DSA-DATA-003": ["src/components/demo/view.ts", "type TView=TPostDto", "type TView=TPost"],
	"DSA-DATA-004": [
		"src/data/demo-data-004/one.store.ts",
		"export {}",
		"export {}",
		{ "src/data/demo-data-004/two.store.ts": "export {}" },
	],
	"DSA-DATA-005": ["src/pages/demo/page.ts", "fetch('/data')", "store.fetch()"],
	"DSA-ARCH-003": [
		"src/pages/boundary/page.ts",
		"import '../../data/tasks/tasks.schema.ts'",
		"import '../../data/tasks/index.ts'",
		{
			"src/data/tasks/tasks.schema.ts": "export {}",
			"src/data/tasks/index.ts": "export * from './tasks.schema.ts'",
		},
	],
	"DSA-TSDOC-002": [
		"src/contract.ts",
		"/**\n * @param {string} name - Имя\n */\nexport const name='test'",
		"/**\n * Имя.\n */\nexport const name='test'",
	],
}
test("Новые правила · отрицательный и положительный примеры", (context) => {
	const invalid = {},
		valid = {}
	for (const [id, [file, bad, good, more]] of Object.entries(additions)) {
		const unique = file.replace(/demo(?=[./])/, "demo" + id.slice(4).toLowerCase())
		Object.assign(invalid, more, { [unique]: bad })
		if (id === "DSA-DATA-004") {
			valid[unique] = good
		} else {
			Object.assign(valid, more, { [unique]: good })
		}
	}
	const bad = fixture(context, invalid).check()
	const good = fixture(context, valid).check()
	assert.deepEqual(bad.unresolved, [])
	assert.deepEqual(good.unresolved, [])
	for (const id of Object.keys(additions)) {
		assert.ok(
			bad.diagnostics.some((diagnostic) => {
				return diagnostic.ruleId === id
			}),
			id,
		)
		const rejected = good.diagnostics.some((diagnostic) => {
			return diagnostic.ruleId === id
		})
		assert.equal(rejected, false, id)
	}
})
const cases = {
	"DSA-TSDOC-003": [
		"const value=()=>42",
		"/**\n * Возвращает фиксированное значение для проверки.\n */\nconst value=()=>42",
	],
	"DSA-STYLE-001": [
		"async function commit() {}",
		"/**\n * Сохраняет изменения асинхронно.\n */\nconst commit = async () => {}",
	],
	"DSA-STYLE-002": ["rows.map((x) => x.id)", "rows.map((item) => item.id)"],
	"DSA-STYLE-003": [
		"const click = (e: React.MouseEvent) => {}",
		"/**\n * Принимает событие нажатия кнопки.\n */\nconst click = (event: MouseEvent) => {}",
	],
	"DSA-STYLE-004": ["const doc = record.document", "const taskDocument = record.document"],
	"DSA-STYLE-005": ["if (ready) save(); else cancel()", "if (ready) { save() } else { cancel() }"],
	"DSA-STYLE-006": ["items.filter((item) => item.active)", "items.filter((item) => {return item.active})"],
	"DSA-STYLE-007": ["if (!dialog.current?.querySelector(selector)) {}", "if (hasPopup) {}"],
	"DSA-REACT-001": [
		"const Tool = () => <i/>; const Drawer = observer(() => <Tool/>)",
		"/**\n * Показывает инструмент на панели.\n */\nconst Drawer = () => {return <Tool/>}; Drawer.displayName='Drawer'",
	],
	"DSA-REACT-002": [
		"const Panel = memo(() => {return null})",
		"/**\n * Скрывает содержимое панели.\n */\nconst Panel = memo(() => {return null}); Panel.displayName='Panel'",
	],
	"DSA-REACT-003": [
		"const Panel = () => <aside/>",
		"/**\n * Показывает боковую панель.\n */\nconst Panel = () => {return <aside/>}; Panel.displayName='Panel'",
	],
	"DSA-REACT-004": [
		"const view = <div>{busy ? title : open ? name : null}</div>",
		"const view = <div>{open ? title : null}</div>",
	],
	"DSA-DATA-001": [
		"interface Props {} type State = string; enum Size {}",
		"interface IProps {} type TState = string; enum ESize {}",
	],
	"DSA-TSDOC-001": ["/** Комментарий */\nconst owner = true", "/**\n * Комментарий\n */\nconst owner = true"],
}
for (const [id, [invalid, valid]] of Object.entries(cases)) {
	test(id, (context) => {
		const { check, write } = fixture(context, { "sample.tsx": invalid })
		const first = check()
		assert.ok(
			first.diagnostics.some((item) => {
				return item.ruleId === id
			}),
			JSON.stringify(first.diagnostics),
		)
		write("sample.tsx", valid)
		assert.deepEqual(check().diagnostics, [])
	})
}

test("Все 28 правил представлены в реестре", () => {
	assert.deepEqual(
		Object.keys(rules).sort(),
		[...Object.keys(cases), "DSA-ARCH-001", "DSA-ARCH-002", ...Object.keys(additions)].sort(),
	)
})

test("DSA-ARCH-001 · типы, aliases, виджеты, переэкспорт, допустимый фасад", (context) => {
	const { check } = fixture(context, {
		"tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "~/*": ["src/*"] } } }),
		"src/shared/wrong.ts": "import type { ITask } from '~/data/tasks'; export * from '../../src/pages/view'",
		"src/data/tasks/index.ts": "import '@/app/infrastructure/facade/axios'; export interface ITask {}",
		"src/app/infrastructure/facade/axios/index.ts": "export {}",
		"src/pages/view.ts": "import('@/data/tasks')",
		"src/components/tasks/ui/card.ts": "import type {ITask} from '@/data/tasks'; import '@/data/tasks'",
		"src/data/other/index.ts": "const screen = import('@/pages/view')",
	})
	const result = check()
	assert.deepEqual(result.unresolved, [])
	assert.equal(
		result.diagnostics.filter((item) => {
			return item.ruleId === "DSA-ARCH-001"
		}).length,
		4,
	)
	const invalidIndex = result.diagnostics.some((item) => {
		return item.file === "src/data/tasks/index.ts"
	})
	assert.equal(invalidIndex, false)
})

test("DSA-ARCH-002 · цикл через тип, динамический импорт и реэкспорт", (context) => {
	const { write, check } = fixture(context, {
		"one.ts": "export * from './two.js'",
		"two.ts": "import type { TValue } from './three'",
		"three.ts": "import('./one')",
	})
	const result = check()
	assert.deepEqual(result.unresolved, [])
	assert.deepEqual(
		result.diagnostics.map((item) => item.ruleId),
		["DSA-ARCH-002"],
	)
	assert.match(result.diagnostics[0].message, /one.ts.*two.ts.*three.ts.*one.ts/)
	write("three.ts", "export type TValue=string")
	assert.deepEqual(check().diagnostics, [])
})

test("Исключения для координат и внешних имён", (context) => {
	const { check } = fixture(context, {
		"point.ts":
			"/**\n * Объединяет координаты указателя в пару.\n */\nconst locate = (x:number,y:number) => {return [x,y]}; const {x,y}=pointer; const {doc:document}=state; const id=1; const url=''; const api={}; \n/**\n * Передаёт вертикальную координату указателя.\n */\nconst showAt = useCallback((y:number)=>{locate(0,y)},[])",
	})
	assert.deepEqual(check().diagnostics, [])
})

test("Событие DOM и пользовательский аргумент onSelect различаются", (context) => {
	const { check } = fixture(context, {
		"view.tsx":
			"const html=<><button onClick={(click)=>{save(click)}}/>\n\n<Picker onSelect={(value)=>{save(value)}}/></>",
	})
	const result = check()
	assert.deepEqual(
		result.diagnostics.map((item) => item.ruleId),
		["DSA-STYLE-003"],
	)
})

test("Не менять генераторы, this, методы, перегрузки и объявления", (context) => {
	const { check } = fixture(context, {
		"model.ts":
			"/**\n * Выдаёт одно значение.\n */\nfunction* list(){yield 1};\n/**\n * Читает имя из контекста вызова.\n */\nfunction read(){return this.name}; class Model {\n/**\n * Возвращает начальное значение модели.\n */\nread(){return 1}};\n/**\n * Преобразует входное значение в строку.\n */\nfunction parse(value:string):string; function parse(value:unknown){return String(value)}",
		"lib.d.ts": "declare function old(): void",
	})
	assert.deepEqual(check().diagnostics, [])
})

test("Исключения колбэков и JSX без вложенного условия", (context) => {
	const { check } = fixture(context, {
		"ok.tsx":
			"import {useState,lazy} from 'react';import {useStoreInstance} from '@/shared/hooks';const lazyPage = lazy(()=>import('./view')); const store = useStoreInstance(()=>new Store()); const state=useState(()=>getInitial()); const ids=items.map((item)=>item.id); const name=<div title={label || undefined}/>",
		"view.ts": "export {}",
		"src/shared/hooks/index.ts": "export declare const useStoreInstance: any",
	})
	assert.deepEqual(check().diagnostics, [])
})

test("Компоненты · сочетание нарушений в диалоге", (context) => {
	const { check } = fixture(context, {
		"settings-dialog.tsx": [
			"const Tool = () => { return <button/> }",
			"Tool.displayName='Tool'",
			"export const SettingsDialog = observer(() => {",
			" function handleKeyPress(e: React.KeyboardEvent<HTMLDialogElement>) {",
			"   if (e.key === 'Escape' && !panel.current?.querySelector(activeItem)) { close() }",
			" }",
			" return <Tool/>",
			"})",
			"SettingsDialog.displayName='SettingsDialog'",
		].join("\n"),
	})
	const result = check()
	assert.deepEqual(result.diagnostics.map((item) => item.ruleId).sort(), [
		"DSA-REACT-001",
		"DSA-STYLE-001",
		"DSA-STYLE-003",
		"DSA-STYLE-007",
		"DSA-TSDOC-003",
		"DSA-TSDOC-003",
		"DSA-TSDOC-003",
	])
	assert.equal(result.diagnostics[0].line, 1)
	assert.match(result.diagnostics[0].message, /Tool/)
})

test("Без изменений по умолчанию, правки вложенных выражений идемпотентны", (context) => {
	const initial = "if (ready) found=items.find((item)=>item.active); else reset()\n"
	const { check, root } = fixture(context, { "input.ts": initial })
	const read = () => {
		return readFileSync(path.join(root, "input.ts"), "utf8")
	}
	assert.equal(check().errors, 3)
	assert.equal(read(), initial)
	const result = check({ fix: true })
	assert.equal(result.fixed, 3)
	assert.deepEqual(result.diagnostics, [])
	assert.match(read(), /return \(item.active\)/)
	assert.equal(check({ fix: true }).fixed, 0)
})

test("Ошибка синтаксиса прерывает исправление", (context) => {
	const { run, root } = fixture(context, { "input.ts": "if (ready) save()", "broken.ts": "const =" })
	assert.equal(run("--fix").status, 2)
	assert.equal(readFileSync(path.join(root, "input.ts"), "utf8"), "if (ready) save()")
})

test("Сравнение с отчётом и цикл через неизменённый файл", (context) => {
	const { root, write, check } = fixture(context, {
		"one.ts": "export const start=true",
		"two.ts": "export * from './one'",
	})
	const since = path.join(root, "previous.json")
	write("previous.json", JSON.stringify(check()))
	assert.equal(check({ since }).checkedFiles, 0)
	write("one.ts", "export * from './two'")
	const result = check({ since })
	assert.equal(result.checkedFiles, 1)
	assert.equal(result.diagnostics[0].ruleId, "DSA-ARCH-002")
})

test("Git учитывает индекс, рабочую копию и новые файлы", (context) => {
	const { root, write, check } = fixture(context, { "existing.ts": "export {}", "same.ts": "export {}" })
	const git = (...parameters) => {
		execFileSync("git", parameters, { cwd: root })
	}
	git("init", "--quiet")
	git("add", ".")
	git(
		"-c",
		"user.name=DSA test",
		"-c",
		"user.email=test@example.invalid",
		"-c",
		"commit.gpgSign=false",
		"commit",
		"--quiet",
		"-m",
		"fixture",
	)
	write("existing.ts", "function renamed() {}")
	write("new.ts", "export {}")
	git("add", "new.ts")
	write("other.ts", "export {}")
	assert.equal(check({ changed: true }).checkedFiles, 3)
})

test("CLI · JSON, Markdown, фильтр каталогов и коды завершения", (context) => {
	const { run, write } = fixture(context, {
		"src/demo.ts": "const doc = true",
		"dist/skip.js": "function skip(){}",
		"node_modules/module/file.ts": "const a=1",
	})
	const result = run("--format", "json")
	assert.equal(result.status, 0)
	assert.equal(JSON.parse(result.stdout).warnings, 1)
	assert.equal(run("--strict").status, 1)
	assert.match(run("--format", "markdown").stdout, /## src\/demo.ts/)
	write("src/demo.ts", "import './missing'")
	assert.equal(run().status, 2)
})

test("Комментарии в строках не являются TSDoc", (context) => {
	const { check } = fixture(context, { "text.ts": "const sample='/** Текст */'\n/* Комментарий */\nexport {}" })
	assert.deepEqual(check().diagnostics, [])
})

test("Вложенные компоненты, анонимный экспорт и React.memo", (context) => {
	const { check } = fixture(context, {
		"view.tsx": "export default React.memo(() => { const Inner = () => <div/>; return <Inner/> })",
	})
	const ids = check().diagnostics.map((item) => item.ruleId)
	assert.ok(ids.includes("DSA-REACT-001"))
	assert.ok(ids.includes("DSA-REACT-002"))
	assert.ok(ids.includes("DSA-REACT-003"))
})
test("Пустой предикат без автоматического исправления", (context) => {
	const { check } = fixture(context, { "input.ts": "items.filter((item) => { item.visible })" })
	const result = check({ fix: true })
	assert.equal(result.fixed, 0)
	assert.equal(result.diagnostics[0].ruleId, "DSA-STYLE-006")
})
test("React HOC и ленивый импорт не создают лишних компонентов", (context) => {
	const { check } = fixture(context, {
		"sample.tsx":
			"import {lazy} from 'react';const Child=lazy(()=>import('./child'));\n/**\n * Отображает дочерний компонент после загрузки.\n */\nexport const View=memo(observer(()=>{ return <Child/> })); View.displayName='View'",
		"child.tsx":
			"/**\n * Скрывает дочерний элемент.\n */\nexport const Child=()=>{return null};Child.displayName='Child'",
	})
	assert.deepEqual(check().diagnostics, [])
})
test("Кнопка UI Kit и координата указателя", (context) => {
	const { check } = fixture(context, {
		"field.tsx":
			"/**\n * Передаёт событие нажатия на сохранение.\n */\nconst handleClick=(e)=>{save(e)}; const button=<Button onClick={(e)=>{save(e)}}/>;\n/**\n * Возвращает вертикальную координату.\n */\nconst locate=(y:number)=>{return y}",
	})
	assert.deepEqual(
		check().diagnostics.map((item) => item.ruleId),
		["DSA-STYLE-003", "DSA-STYLE-003"],
	)
})

test("Ветка else if, блочный возврат объекта и ASI", (context) => {
	const code =
		"if (ready) foo(); else if (open) bar(); else baz();\nconst results = items.map((item) => ({ id: item.id }))"
	const { check } = fixture(context, { "forms.ts": code })
	const result = check({ fix: true })
	assert.equal(result.fixed, 4)
	assert.deepEqual(result.diagnostics, [])
})
test("CLI возвращает failed в строгом режиме и сохраняет исходник при неполной проверке", (context) => {
	const { run, write, root } = fixture(context, { "demo.ts": "const doc = true" })
	const strict = run("--strict", "--format", "json")
	assert.equal(JSON.parse(strict.stdout).status, "failed")
	const broken = "import './missing'; if (ready) save()"
	write("demo.ts", broken)
	assert.equal(run("--fix").status, 2)
	assert.equal(readFileSync(path.join(root, "demo.ts"), "utf8"), broken)
})

test("Регрессии · компоненты, события, координаты и колбэки", (context) => {
	const { check } = fixture(context, {
		"comparison.ts": "const equalUsers=(x:IUser,y:IUser)=>{return x.id===y.id}",
		"coordinates.ts":
			"interface IEditor {positionAt:(x:number,y:number)=>number};const overText=(target:Element,x:number,y:number)=>{return x>bounds.left&&y<bounds.top}",
		"click.tsx":
			"const handleClick=(mouse)=>{mouse.preventDefault()}; const button=<button onClick={handleClick}/>",
		"dom.ts": "const Card=()=>document.createElement('div');const Other=()=>factory.createElement('div')",
		"react.ts": "import {createElement as create} from 'react'; const Card=()=>create('div')",
		"variable.tsx": "const Card=()=>{const body=<span/>;return body}",
		"display.tsx": "const Card=()=>{return <span/>};const label='Wrong';Card.displayName=label",
		"callback.ts":
			"declare const rows:{valid:boolean,id:number}[];rows.map((row)=>{if(row.valid){return row.id}})",
		"switch.ts": "rows.filter((row)=>{switch(row.id){case 1:return true;default:throw Error()}})",
		"bare.ts": "rows.some((row)=>{if(row.valid){return true}return})",
		"comment.ts": "/** Первая строка\n * Продолжение.\n */\nconst count = 1",
		"src/pages/tasks/index.tsx": "const Page=()=>{return <span/>};Page.displayName='Page';export default Page",
	})
	const result = check()
	const ids = (file) =>
		result.diagnostics
			.filter((item) => {
				const matches = item.file === file && item.severity === "error"

				return matches
			})
			.map((item) => item.ruleId)
	assert.deepEqual(ids("comparison.ts"), ["DSA-TSDOC-003", "DSA-STYLE-002", "DSA-STYLE-002"])
	assert.deepEqual(ids("coordinates.ts"), ["DSA-TSDOC-003"])
	assert.deepEqual(ids("click.tsx"), ["DSA-TSDOC-003", "DSA-STYLE-003"])
	assert.deepEqual(ids("dom.ts"), ["DSA-TSDOC-003", "DSA-TSDOC-003"])
	assert.deepEqual(ids("react.ts"), ["DSA-REACT-002", "DSA-TSDOC-003", "DSA-REACT-003"])
	assert.deepEqual(ids("variable.tsx"), ["DSA-REACT-002", "DSA-TSDOC-003"])
	assert.deepEqual(ids("display.tsx"), ["DSA-TSDOC-003", "DSA-REACT-002"])
	assert.deepEqual(ids("callback.ts"), ["DSA-STYLE-006", "DSA-TSDOC-003"])
	assert.deepEqual(ids("switch.ts"), ["DSA-TSDOC-003"])
	assert.deepEqual(ids("bare.ts"), ["DSA-STYLE-006", "DSA-TSDOC-003"])
	assert.deepEqual(ids("comment.ts"), ["DSA-TSDOC-001"])
	assert.deepEqual(ids("src/pages/tasks/index.tsx"), ["DSA-TSDOC-003"])
})
test("Условия · пять защитных проверок и пропуски из отзыва", (context) => {
	const code = [
		'if (panel.target && "pos" in panel.target) {}',
		"if (date && Number.isFinite(date.getTime())) {}",
		"while(this.deadline!==null && now>=this.deadline){break}",
		"if (savedDate && Number.isFinite(savedDate.getTime())) {}",
		"const previous=current && next===current.parentId ? focus():null",
		"if (!(ready && visible)) { stop() }",
		"for(let index=0;index<limit && running;index++){step()}",
		"setEditing(startEdit || (!next && !record.version))",
		"const inBounds=()=>{return x>=left && x<=right && y>=top && y<=bottom}",
		"tasks.find(task=>{return task.id===taskId||task.children.some(child=>{return child.id===taskId})})",
		"setScrolled(Boolean(title && title.getBoundingClientRect().bottom < event.currentTarget.getBoundingClientRect().top))",
		"if(!items.some(item=>{return item.valid})){}",
		"const flag=Boolean(first && second)",
		"clsx(active && styles.active)",
		"if (user && user.name){}",
		"if(isEditing && !isSaving){}",
	].join("\n")
	const { check } = fixture(context, { "sample.ts": code })
	const report = check({ only: ["DSA-STYLE-007"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[6, 7, 8, 9, 10, 11, 12, 16],
	)
	assert.equal(report.diagnostics[2].reason, "mixed-logical-operators")
	assert.equal(report.diagnostics[1].reason, "loop-compound-condition")
	assert.equal(report.diagnostics[5].reason, "dom-read")
	assert.equal(report.statistics["DSA-STYLE-007"].warnings, 8)
})
test("Архитектура · страницы, вложенные модули, алиасы, типы", (context) => {
	const { check } = fixture(context, {
		"src/pages/tasks/page.tsx":
			"import '../profile/page.tsx'; import './local';import type {TPostDto as TPost} from '@/data/posts'; import '@/data/auth/login/login.store'",
		"src/pages/tasks/local.ts": "export {}",
		"src/pages/profile/page.tsx": "export {}",
		"src/data/posts/index.ts": "export type {TPostDto} from './post.dto'",
		"src/data/posts/post.dto.ts": "export type TPostDto=string",
		"src/data/auth/login/index.ts": "export * from './login.store'",
		"src/data/auth/login/login.store.ts": "export {}",
		"src/data/auth/profile/profile.store.ts": "export {}",
		"src/pages/tasks/extra.ts": "import axios from 'axios'; import type { AxiosResponse } from 'axios'",
	})
	const result = check()
	assert.deepEqual(result.unresolved, [])
	assert.equal(result.statistics["DSA-DATA-003"].errors, 2)
	assert.equal(result.statistics["DSA-DATA-004"].errors, 0)
	assert.equal(result.statistics["DSA-DATA-005"].errors, 1)
	assert.equal(result.statistics["DSA-ARCH-001"].errors, 1)
	assert.equal(result.statistics["DSA-ARCH-003"].errors, 1)
})
test("CLI 0.2 · фильтры, объяснение, сводка, AI и избирательный fix", (context) => {
	const { run, check, root } = fixture(context, {
		"input.ts": "if (active && required) save(); items.map(item=>format(item))",
	})
	const only = run("--only", "DSA-STYLE-007", "--format", "ai")
	assert.equal(only.status, 0)
	assert.match(only.stdout, /Рекомендация/)
	assert.match(only.stdout, /active && required/)
	assert.match(only.stdout, /workflow\/code-style/)
	assert.equal(run("--only", "DSA-UNKNOWN").status, 2)
	assert.equal(run("--exclude", "DSA-STYLE-005,DSA-STYLE-006").status, 0)
	assert.match(run("--explain", "DSA-ARCH-003").stdout, /публичную/)
	const summary = JSON.parse(run("--summary", "--format", "json").stdout)
	assert.equal(summary.diagnostics, undefined)
	assert.equal(Object.keys(summary.statistics).length, 28)
	assert.equal(summary.coverage.branches, 1)
	const result = check({ fix: true, only: ["DSA-STYLE-005"] })
	assert.equal(result.fixed, 1)
	assert.match(readFileSync(path.join(root, "input.ts"), "utf8"), /item=>format/)
	assert.equal(check().errors, 1)
})
test("Парсер TSDoc сохраняет координаты и типы, устаревшие свойства", (context) => {
	const { check } = fixture(context, {
		"lib.ts":
			"/**\n * @param {string} input - Имя\n */\nexport const run=(input:string)=>{return input}\ninterface IModel {\n/**\n * @deprecated Используйте next.\n */\nold:string\n}\ndeclare const model:IModel\nconst value=model.old",
		"other.ts": "type TValue<TObject,TKey extends keyof TObject>=TObject[TKey]",
	})
	const result = check()
	assert.ok(
		result.diagnostics.some((item) => {
			const found = item.ruleId === "DSA-TSDOC-002" && item.line === 2 && item.endColumn > item.column

			return found
		}),
	)
	assert.ok(
		result.diagnostics.some((item) => {
			const found = item.ruleId === "DSA-STYLE-008" && item.line === 12

			return found
		}),
	)
	assert.equal(result.statistics["DSA-DATA-002"].errors, 0)
})

test("Возврат из колбэков · ветви, циклы, перехват, finally и вложенные функции", (context) => {
	const sample = [
		"items.map(item=>{if(item){return 1}else{throw Error()}})",
		"items.find(item=>{try{return item.ready}catch(error){log(error)}})",
		"items.map(item=>{try{return item.id}finally{clear()}})",
		"items.every(item=>{for(const child of item.children){return child.ready}})",
		"items.filter(item=>{switch(item.kind){case 1:break;default:return true}})",
		"items.map(item=>{const nested=()=>{return item}; nested()})",
		"items.map(item=>{try{return item}finally{return}})",
		"items.find(item=>{for(;;){if(item.ready){return true}}})",
		"items.some(item=>{if(item.ready){return true}return false})",
	]
	const { check } = fixture(context, { "flow.ts": sample.join("\n") })
	const report = check({ only: ["DSA-STYLE-006"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[2, 4, 5, 6, 7],
	)
})
test("Динамическое имя, смешанный текст JSX и деструктуризация внешних полей", (context) => {
	const { check } = fixture(context, {
		"card.tsx":
			"const userName='Alex';\n/**\n * Отображает приветствие текущему пользователю.\n */\nconst Card=()=>{return <div>Hello <b>{userName}</b>!</div>}; Card.displayName=getLabel()",
		"keys.ts": "const {attrs}=node; const other=node.attrs",
	})
	const result = check()
	assert.equal(result.errors, 0)
	assert.deepEqual(
		result.diagnostics.map((item) => item.reason),
		["dynamic-label", "destructuring"],
	)
	assert.match(result.diagnostics[1].message, /attrs: attributes/)
})
test("Проверка алиасов и конфигурации, исключений типов, методов и подсказок", (context) => {
	const { check, write } = fixture(context, {
		"src/data/domain/index.ts": "export type {TFile} from './contract.dto'",
		"src/data/domain/contract.dto.ts": "export type TFile=string",
		"src/data/domain/list.api.ts":
			"import type {AxiosRequestConfig} from 'axios'; import {api} from '@/app/infrastructure/facade/axios';api.get('/items')",
		"src/app/infrastructure/facade/axios/index.ts":
			"import axios from 'axios'; export const api=axios.create()",
		"src/pages/home/page.ts":
			"import {api} from '@/app/infrastructure/facade/axios';\n/**\n * Запрашивает список элементов.\n */\nconst load=()=>api.get('/items')",
		"src/components/post/editor.tsx": "const label=<button onClick={()=>{save()}}/>",
		"src/data/other/model/list.store.ts": "export {}",
		"src/data/other/model/action.store.ts": "export {}",
	})
	const report = check()
	assert.equal(report.errors, 2)
	assert.equal(report.statistics["DSA-ARCH-001"].errors, 1)
	assert.equal(report.warnings, 1)
	assert.equal(report.statistics["DSA-DATA-005"].errors, 1)
	assert.equal(report.statistics["DSA-DATA-003"].warnings, 1)
	assert.equal(report.diagnostics[0].confidence, "medium")
	assert.ok(report.diagnostics[0].documentVersion)
	write("tsconfig.json", "{INVALID")
	assert.throws(() => {
		check()
	})
})
