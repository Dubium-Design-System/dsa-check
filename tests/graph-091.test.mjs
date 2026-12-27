import { test } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { fixture } from "./fixture.mjs"

const cycle = "DSA-ARCH-002"
const boundary = "DSA-ARCH-003"
const contracts = "DSA-DATA-003"
const hitFiles = (report) => {
	return report.diagnostics.map((item) => item.file)
}

for (const reverse of [false, true]) {
	test("03 · Цикл в выборке, обратный порядок " + reverse, (context) => {
		const folder = "src/shared/graph/"
		const prefix = folder + "selected/"
		const imports = ["import './c'", "import './selected/d'"]
		if (reverse) {
			imports.reverse()
		}
		const files = {
			[prefix + "a.ts"]: "import '../b'",
			[folder + "b.ts"]: imports.join("\n"),
			[folder + "c.ts"]: "import './b'",
			[prefix + "d.ts"]: "import '../c'",
		}
		const { root, check, write } = fixture(context, files)
		const baseline = check({ only: [cycle] })
		write("report.json", JSON.stringify(baseline))
		write(prefix + "a.ts", files[prefix + "a.ts"] + "\n")
		write(prefix + "d.ts", files[prefix + "d.ts"] + "\n")
		for (const filter of [
			{ path: prefix },
			{ path: prefix + "d.ts" },
			{ since: path.join(root, "report.json") },
		]) {
			const report = check({ only: [cycle], ...filter })
			assert.equal(report.errors, 1)
			const [issue] = report.diagnostics
			assert.equal(issue.related.length, 3)
			const edges = issue.related.map((point) => {
				return point.file + ":" + point.line
			})
			assert.deepEqual(
				edges.sort(),
				[prefix + "d.ts:1", folder + "c.ts:1", folder + "b.ts:" + (reverse ? 1 : 2)].sort(),
			)
		}
		assert.equal(check({ only: [cycle], path: prefix + "a.ts" }).errors, 0)
	})
}

test("04 · Суффиксы ролей не скрывают неразрешённые пути", (context) => {
	const files = {
		"src/main.ts":
			"import './a.store';import './b.types';import '@/data/c.api';import './real.store';import './theme.css';if (ready) save()",
		"src/real.store.ts": "export {}",
		"src/theme.css": "",
	}
	const { check } = fixture(context, files)
	const report = check({ fixDryRun: true })
	assert.equal(report.status, "incomplete")
	assert.equal(report.preview, undefined)
	assert.deepEqual(report.unresolved, [
		"src/main.ts → ./a.store",
		"src/main.ts → ./b.types",
		"src/main.ts → @/data/c.api",
	])
})

for (const [name, bridge] of [
	["список", "export type {BooksStore} from './books'"],
	["звёздочка", "export type * from './books'"],
	["псевдоним", "export {type BooksStore} from './books'"],
	["локальное имя", "import type {BooksStore} from './books';export {BooksStore}"],
]) {
	test("05 · Экспорт только типа через два модуля · " + name, (context) => {
		const { check, write } = fixture(context, {
			"src/data/books/books.ts": "export class BooksStore {}",
			"src/data/books/bridge.ts": bridge,
			"src/data/books/index.ts": "export {BooksStore} from './bridge'",
			"src/pages/view.ts": "import {BooksStore} from '@/data/books/books'; new BooksStore()",
			"src/pages/types.ts": "import type {BooksStore} from '@/data/books/books';type TModel=BooksStore",
		})
		const review = () => {
			return check({ only: [boundary], path: "src/pages" })
		}
		const report = review()
		assert.deepEqual(
			report.diagnostics.map((item) => item.reason),
			["private-import", "type-only-export"],
		)
		assert.match(report.diagnostics[1].message, /значени/)
		write("src/data/books/bridge.ts", "export {BooksStore} from './books'")
		assert.deepEqual(
			review().diagnostics.map((item) => item.reason),
			["private-import", "private-import"],
		)
	})
}

test("17 · Дополнение Window и собственный интерфейс", (context) => {
	const { check } = fixture(context, {
		"src/global.ts":
			"export {}; declare global {interface Window {flag:boolean}}\ninterface Feature {name:string}",
	})
	const report = check({ only: ["DSA-DATA-001"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[2],
	)
})
test("18 · Квалификатор встроенного импорта и свойства модели", (context) => {
	const { check } = fixture(context, {
		"src/data/books/index.ts":
			"export class BooksStore{};export interface IBook {id:string};export const item=5",
		"src/components/books/ui/view.ts":
			"type TStore=import('@/data/books').BooksStore;type TId=import('@/data/books').IBook['id'];type TNumber=(typeof import('@/data/books'))['item']",
		"src/data/books/internal.ts": "export class BooksStore{}",
		"src/pages/books.ts": "export type TStore=import('@/data/books/internal').BooksStore",
	})
	const report = check({ only: ["DSA-ARCH-001", boundary, "DSA-DATA-002"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.ruleId),
		["DSA-ARCH-001", "DSA-DATA-002", boundary],
	)
	assert.equal(report.diagnostics[2].reason, "missing-export")
	assert.equal(report.diagnostics[2].boundary.exports[0].sameSymbol, false)
})
test("19 · Функция с суффиксом Dto и настоящий транспортный тип", (context) => {
	const { check } = fixture(context, {
		"src/shared/tools/index.ts":
			"export const inspectDto=()=>1;export function decodeDto(){return 2};export type TBookDto={id:string}",
		"src/pages/tools.ts":
			"import {inspectDto,decodeDto,type TBookDto} from '@/shared/tools'; inspectDto(); decodeDto()",
	})
	const result = check({ only: [contracts] })
	assert.deepEqual(hitFiles(result), ["src/pages/tools.ts", "src/shared/tools/index.ts"])
	for (const item of result.diagnostics) {
		assert.match(item.message, /TBookDto/)
	}
	const consumer = check({ only: [contracts], path: "src/pages" })
	assert.equal(consumer.errors, 1)
	assert.match(consumer.diagnostics[0].message, /TBookDto/)
})
test("20 · Локальные переменные и публичные параметры хранилища", (context) => {
	const { check } = fixture(context, {
		"src/data/book/book.store.ts": [
			"type TBookDto={id:string}",
			"class BooksStore {",
			"save = () => {const book:TBookDto={id:'1'};return book.id}",
			"read(){const book:TBookDto={id:'1'};return book.id}",
			"constructor(public item:TBookDto, private hidden:TBookDto){}",
			"set value(input:TBookDto){this.item=input}",
			"private set secret(input:TBookDto){this.hidden=input}",
			"}",
		].join("\n"),
	})
	assert.deepEqual(
		check({ only: [contracts] }).diagnostics.map((item) => item.line),
		[5, 6],
	)
})
test("21 · Публичные интерфейсы, локальные модели и встроенный импорт DTO", (context) => {
	const { check } = fixture(context, {
		"src/data/robots/robots.dto.ts": "export type TRobotDto={id:string}",
		"src/data/robots/robots.types.ts":
			"import type {TRobotDto} from './robots.dto';export interface IRobot { payload: TRobotDto; parent?:IRobot };interface IPrivate {field:TRobotDto};export interface IValid {name:string;parent?:IValid}",
		"src/data/robots/index.ts":
			"export type {IRobot,IValid} from './robots.types'\nexport type TPublic=import('./robots.dto').TRobotDto",
	})
	const result = check({ only: [contracts] })
	assert.deepEqual(
		result.diagnostics.map((item) => item.line),
		[1, 2],
	)
	assert.deepEqual(hitFiles(result), ["src/data/robots/index.ts", "src/data/robots/index.ts"])
})
test("22 · Смешанный импорт клиента и import equals", (context) => {
	const { check } = fixture(context, {
		"src/app/infrastructure/facade/axios/index.ts": "export default {get(){}};export const helper=1",
		"src/data/posts/import.cts": "import axios = require('axios');axios.create()",
		"src/data/posts/mixed.ts": "import api, {helper} from '@/app/infrastructure/facade/axios';api.get()",
		"src/data/posts/types.cts": "import type axios = require('axios')",
		"src/data/posts/plain.ts": "import {helper} from '@/app/infrastructure/facade/axios'",
	})
	assert.deepEqual(hitFiles(check({ only: ["DSA-DATA-005"] })), [
		"src/data/posts/import.cts",
		"src/data/posts/mixed.ts",
	])
})
test("29 · Название модуля совпадает с папкой роли", (context) => {
	const { check, write } = fixture(context, {
		"src/data/model/index.ts": "export {get} from './model.api'",
		"src/data/model/model.api.ts": "export const get=()=>1",
	})
	const only = ["DSA-DATA-004"]
	assert.equal(check({ only }).errors, 0)
	write("src/data/model/extra.api.ts", "export const save=()=>2")
	assert.equal(check({ only }).errors, 2)
})

test("19 · Типизированная функция с именем DTO и переменная-ссылка на неё", (context) => {
	const { check } = fixture(context, {
		"src/shared/tools/index.ts":
			"export declare const inspectDto:(model:unknown)=>number;export const mapDto=inspectDto",
		"src/pages/report.ts": "import {inspectDto,mapDto} from '@/shared/tools';mapDto(inspectDto(1))",
	})
	assert.deepEqual(check({ only: [contracts] }).diagnostics, [])
})
test("18 · Индексированный typeof import проверяет экспорт класса, не поле модели", (context) => {
	const { check } = fixture(context, {
		"src/data/tools/index.ts": "export class ToolsStore{}",
		"src/components/view/ui/view.ts": "type TStore=(typeof import('@/data/tools'))['ToolsStore']",
	})
	const report = check({ only: ["DSA-ARCH-001", "DSA-DATA-002"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.ruleId),
		["DSA-ARCH-001"],
	)
})
