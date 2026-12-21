import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { version } from "../dist/index.js"
import { fixture } from "./fixture.mjs"
import { applyEdits, commitEdits } from "../dist/edits.js"

test("Модули · собственный require, перенос экспортов, API страниц и shared, тип store", (context) => {
	const { check } = fixture(context, {
		"src/pages/main/page.ts":
			"import '@/shared/helpers/private';import {Item} from '@/data/catalog/item';import {load} from '@/data/books/read';import {use} from '@/data/auth/login/model/use'",
		"src/shared/helpers/private.ts": "export {}",
		"src/app/main.ts": "import '@/pages/main/internal';import '@/pages/main/page'",
		"src/pages/main/internal.ts": "export {}",
		"src/data/catalog/index.ts": "export {Item} from './intermediate'",
		"src/data/catalog/intermediate.ts": "export {Item} from './item'",
		"src/data/catalog/item.ts": "export const Item=1",
		"src/data/books/index.ts": "export const load=0",
		"src/data/books/read.ts": "export const load=1",
		"src/data/auth/login/index.ts": "export {use} from './model/use'",
		"src/data/auth/login/model/use.ts": "export const use=true",
		"src/components/foo/ui/view.ts": "import type {TasksStore as Model} from '@/data/tasks'",
		"src/data/tasks/index.ts": "export class TasksStore{}",
		"src/shared/users/index.ts": "export {Card as default} from './card'",
		"src/shared/users/card.tsx": "export const Card=()=>{return <div/>}",
		"first.ts": "export const require=(label:string)=>label;require('./second')",
		"second.ts": "import './first'",
	})
	const report = check()
	assert.deepEqual(report.unresolved, [])
	const hits = (id) =>
		report.diagnostics.filter((item) => {
			return item.ruleId === "DSA-" + id
		})
	assert.deepEqual(hits("ARCH-002"), [])
	assert.deepEqual(
		hits("ARCH-003")
			.map((item) => {
				return item.reason
			})
			.sort(),
		["missing-entry", "missing-entry", "missing-export", "private-import", "private-import"],
	)
	assert.equal(hits("ARCH-001").length, 1)
	assert.equal(hits("REACT-006").length, 1)
})
test("Замена импорта через index создала бы цикл", (context) => {
	const report = fixture(context, {
		"src/shared/one/index.ts": "import {value} from '../two/inner';export const result=value",
		"src/shared/two/index.ts": "export * from './inner';export * from '../one'",
		"src/shared/two/inner.ts": "export const value=1",
	}).check({ only: ["DSA-ARCH-003"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.reason),
		["entry-cycle"],
	)
})
test("Группировка ролей учитывает границы вложенных модулей", (context) => {
	const files = {
		"src/data/shop/index.ts": "export * from './extra/b.schema'",
		"src/data/shop/extra/b.schema.ts": "export {}",
		"src/data/shop/a.schema.ts": "export {}",
		"src/data/shop/model/main.vm.ts": "export {}",
		"src/data/shop/view.vm.ts": "export {}",
		"src/data/shop/fake.mock.ts": "export {}",
		"src/data/shop/mock/valid.mock.ts": "export {}",
		"src/data/shop/nested/index.ts": "export {}",
		"src/data/shop/nested/c.schema.ts": "export {}",
	}
	for (const role of ["types", "api", "mapper"]) {
		files["src/data/shop/first." + role + ".ts"] = "export {}"
		files["src/data/shop/" + role + "/second." + role + ".ts"] = "export {}"
	}
	const report = fixture(context, files).check({ only: ["DSA-DATA-004"] })
	assert.equal(report.errors, 7)
	assert.ok(
		report.diagnostics.every((item) => {
			const parentModule = !item.file.includes("nested")

			return parentModule
		}),
	)
})
test("TSDoc · конфигурация, наследование, граница пакета и ошибка", (context) => {
	const comment = "/**\n * Описание.\n * @teamTag\n */\nexport const value=42"
	const schema = "https://developer.microsoft.com/json-schemas/tsdoc/v0/tsdoc.schema.json"
	const { check, write } = fixture(context, {
		"tsdoc.json": JSON.stringify({ $schema: schema, extends: ["./base.json"] }),
		"base.json": JSON.stringify({
			$schema: schema,
			tagDefinitions: [{ tagName: "@teamTag", syntaxKind: "modifier" }],
		}),
		"src/input.ts": comment,
		"inner/package.json": "{}",
		"inner/input.ts": comment,
	})
	const report = check({ only: ["DSA-TSDOC-002"] })
	assert.deepEqual(
		report.diagnostics.map((item) => {
			return [item.file, item.line]
		}),
		[["inner/input.ts", 3]],
	)
	write("tsdoc.json", "{broken")
	assert.throws(() => {
		check()
	}, /tsdoc.json/)
	assert.equal(check({ only: ["DSA-STYLE-005"] }).errors, 0)
})
test("CLI · справочные режимы и конфликты", (context) => {
	const { run } = fixture(context, { "file.ts": "export {}" })
	for (const parameters of [
		"--help --format yaml",
		"--list-rules --format yaml",
		"--explain DSA-STYLE-007 --format yaml",
		"--list-rules --only BAD",
		"--list-rules --explain DSA-STYLE-007",
		"--format json --format text",
		"--fix --fix-dry-run",
		"--verbose",
		"--bad",
		"--only",
		"--help --fix",
	]) {
		const result = run(...parameters.split(" "))
		assert.equal(result.status, 2, parameters)
		assert.match(result.stderr, /[А-Яа-я]/)
	}
	assert.equal(run("--version").stdout.trim(), version)
	const guide = JSON.parse(run("--explain", "DSA-ARCH-003", "--format", "json").stdout)
	assert.match(guide.exceptions, /цикл/)
})
test("AI · краткий и подробный вывод, статистика JSON и различимые ошибки --since", (context) => {
	const { run, check, write, root } = fixture(context, {
		"src/pages/main/page.ts": "const handle=()=>{if(ready&&active){return 1}}",
	})
	const compact = run("--format", "ai").stdout
	assert.match(compact, /RULE DSA-STYLE-007/)
	assert.match(compact, /handle/)
	assert.match(run("--format", "ai", "--verbose").stdout, /Контекст/)
	const report = check()
	assert.equal(report.byLayer.pages, 2)
	assert.equal(report.byReason["missing-function-doc"], 1)
	assert.equal(report.byFile["src/pages/main/page.ts"], 2)
	assert.equal(report.byReason["compound-condition"], 1)
	assert.ok(report.durationMs >= 0)
	const since = path.join(root, "report.json")
	for (const [patch, expected] of [
		[{ version: "0.2.0" }, /версия/],
		[{ root: "external" }, /Корень/],
		[{ files: undefined }, /суммы/],
	]) {
		write("report.json", JSON.stringify({ ...report, ...patch }))
		assert.throws(() => {
			check({ since })
		}, expected)
	}
})
test("Предпросмотр идентичен записи, сохраняются BOM, CRLF и режим файла", (context) => {
	const before = "\uFEFFif (ready) save()\r\n"
	const { root, run, check } = fixture(context, { "one.ts": before, "two.ts": "rows.map(row=>format(row))" })
	const file = path.join(root, "one.ts")
	fs.chmodSync(file, 0o640)
	const result = run("--fix-dry-run", "--format", "json")
	assert.equal(result.status, 1)
	const report = JSON.parse(result.stdout)
	assert.equal(report.fixed, 0)
	assert.equal(report.preview.length, 2)
	assert.equal(fs.readFileSync(file, "utf8"), before)
	assert.equal(check({ fix: true }).fixed, 2)
	for (const change of report.preview) {
		assert.equal(fs.readFileSync(path.join(root, change.file), "utf8"), change.after)
	}
	assert.equal(fs.statSync(file).mode & 0o777, 0o640)
	assert.equal(fs.readFileSync(file, "utf8"), "\uFEFFif (ready) { save() }\r\n")
	assert.equal(check({ fix: true }).fixed, 0)
})
test("Отмена при пересечении правок, сохранение внешних изменений", (context) => {
	const range = { start: 0, end: 3, before: "(", after: ")" }
	assert.throws(() => {
		applyEdits("abcd", [range, { ...range, start: 2, end: 4 }])
	}, /Пересечение/)
	const { root } = fixture(context, { "one.ts": "new" })
	assert.throws(() => {
		commitEdits(root, new Map([["one.ts", "old"]]), new Map([["one.ts", "update"]]))
	}, /изменён/)
	assert.equal(fs.readFileSync(path.join(root, "one.ts"), "utf8"), "new")
})
test("Откат при ошибке записи второго файла", (context) => {
	const { root } = fixture(context, { "one.ts": "one", "two.ts": "two" })
	const rename = fs.renameSync
	context.mock.method(fs, "renameSync", (source, target) => {
		if (target === path.join(root, "two.ts")) {
			throw new Error("Тестовый сбой")
		}

		rename(source, target)
	})
	const original = new Map([
		["one.ts", "one"],
		["two.ts", "two"],
	])
	assert.throws(() => {
		commitEdits(
			root,
			original,
			new Map([
				["one.ts", "first"],
				["two.ts", "second"],
			]),
		)
	}, /Тестовый сбой/)
	assert.deepEqual(fs.readdirSync(root).sort(), ["one.ts", "two.ts"])
	for (const [file, value] of original) {
		assert.equal(fs.readFileSync(path.join(root, file), "utf8"), value)
	}
})

test("Устаревшие перегрузки и переименованный импорт", (context) => {
	const { check } = fixture(context, {
		"api.ts":
			"/**\n * @deprecated Выберите строковую сигнатуру.\n */\nexport function load(value:number):number;\nexport function load(value:string):string;\nexport function load(value:any){return value}",
		"client.ts": "import {load as request} from './api'\nrequest('ok')\nrequest(2)",
	})
	const report = check({ only: ["DSA-STYLE-008"] })
	assert.deepEqual(
		report.diagnostics.map((item) => {
			return [item.file, item.line]
		}),
		[["client.ts", 3]],
	)
})
test("DTO за псевдонимом и приватные поля store", (context) => {
	const { check } = fixture(context, {
		"src/data/shop/order.dto.ts": "export type TOrderDto={id:string}",
		"src/data/shop/alias.ts": "import type {TOrderDto} from './order.dto'; export type TPayload=TOrderDto",
		"src/data/shop/index.ts": "export type {TPayload as TOrder} from './alias'",
		"src/data/shop/store.store.ts":
			"import type {TPayload} from './alias'; export class Store { #private!:TPayload; protected hidden!:TPayload; public result!:TPayload; }",
	})
	const report = check({ only: ["DSA-DATA-003"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.file),
		["src/data/shop/index.ts", "src/data/shop/store.store.ts"],
	)
})
test("Фильтры сохраняют диагностику локальных символов", (context) => {
	const { check } = fixture(context, {
		"src/pages/main/page.ts":
			"import {value} from '@/data/item/value';const require=()=>1;require('./unrelated');if(value) save()",
		"src/data/item/index.ts": "export * from './value'",
		"src/data/item/value.ts": "export const value=42",
		"src/components/card/ui/view.ts": "import type {TasksStore} from '@/data/tasks'",
		"src/data/tasks/index.ts": "export {TasksStore} from './store'",
		"src/data/tasks/store.ts": "export class TasksStore {}",
	})
	const all = check()
	for (const id of ["DSA-ARCH-001", "DSA-ARCH-003", "DSA-STYLE-005"]) {
		const filtered = check({ only: [id] })
		assert.deepEqual(filtered.unresolved, [])
		assert.equal(filtered.errors, 1)
		assert.deepEqual(
			filtered.diagnostics,
			all.diagnostics.filter((item) => {
				return item.ruleId === id
			}),
		)
	}
})
