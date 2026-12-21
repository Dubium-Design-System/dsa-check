import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import cases from "./audit-030.json" with { type: "json" }

test("Аудит 0.3.0 · парные сценарии, уровни и позиции", async (context) => {
	const inputs = {}
	const expectations = []
	for (const [index, item] of cases.entries()) {
		for (const variant of ["bad", "good"]) {
			const file = item.file
				.replace("sample", "case" + index + variant)
				.replace("/shop/ui/", "/shop/ui/" + variant + "-")
			inputs[file] = item[variant] + "\nexport {}"
			if (item.dependency) {
				inputs["src/data/shop/index.ts"] = item.dependency
			}
			// В старом примере rows не объявлен, поэтому контракт map неизвестен.
			const unknownMethod = item.rule === "DSA-STYLE-006" && item.bad.startsWith("rows.map(")
			const severity = unknownMethod ? "warning" : item.severity
			const expected = variant === "bad" ? [[severity, item.line, item.column]] : []
			expectations.push({ file, rule: item.rule, expected })
		}
	}
	const report = fixture(context, inputs).check()
	assert.notEqual(report.status, "incomplete")
	for (const { file, rule, expected } of expectations) {
		await context.test(rule + " " + file, () => {
			const matching = report.diagnostics.filter((item) => {
				const relevant = item.file === file && item.ruleId === rule

				return relevant
			})
			assert.deepEqual(
				matching.map((item) => {
					return [item.severity, item.line, item.column]
				}),
				expected,
				inputs[file],
			)
		})
	}
})

test("JSX · разметка в свойствах и непрерывный текст", (context) => {
	const { check, write } = fixture(context, {
		"src/components/field/property.tsx":
			"export const Property=({icon: leading}:{icon:ReactNode})=>{return <div>\n{leading}\n<span>name</span>\n</div>}",
		"src/components/field/list.tsx":
			'import {Property as Row} from "./property";const row=<Row icon={<Icon/>}/>',
	})
	const inspect = () => {
		return check({ only: ["DSA-REACT-008"], path: "src/components/field/property.tsx" }).diagnostics
	}
	assert.deepEqual(
		inspect().map((item) => {
			return [item.line, item.column, item.severity]
		}),
		[[3, 1, "warning"]],
	)
	write(
		"src/components/field/other.tsx",
		'import {Property} from "./property";const second=<Property icon="text"/>',
	)
	assert.deepEqual(inspect(), [])
	write(
		"src/components/field/other.tsx",
		'import {Property} from "./property";const other=<Property icon={<Icon/>}/>',
	)
	write(
		"src/components/field/property.tsx",
		"export const Property=(props:{icon:ReactNode})=>{return <div>\n{props.icon}\n\n<span>name</span>\n</div>}",
	)
	assert.deepEqual(inspect(), [])
})
test("Условия · двойное и одиночное отрицание, составные проверки", (context) => {
	const report = fixture(context, {
		"panel.tsx": [
			'const state=<button aria-pressed={!!(panel.getItem(position) as HTMLElement)?.hasAttribute("data-active")}/>',
			"const hidden=<button disabled={!ref.current?.contains(node)}/>",
			"if(!!(loaded&&ready)){}",
			"if(!!!ref.current?.contains(node)){}",
			"const save=():boolean=>true;const result=()=>ready&&save()",
			"const send=():void=>{};const run=()=>ready&&send()",
		].join("\n"),
	}).check({ only: ["DSA-STYLE-007"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[2, 3, 4, 5],
	)
})
test("Интервалы · подготовка коллекции перед вызовом dispatch", (context) => {
	const { check } = fixture(context, {
		"commands.ts":
			"const run=()=>{const rows=[]\n\nsource.forEach((row)=>{rows.push(row)})\ndispatch?.(rows)\n}",
	})
	assert.deepEqual(
		check({ only: ["DSA-STYLE-009"] }).diagnostics.map((item) => item.reason),
		["before-action"],
	)
})
test("Переходы по меткам и finally", (context) => {
	const report = fixture(context, {
		"loop.ts": [
			"rows.map(row=>{outer:for(;;){if(row){continue outer}return 1}})",
			"rows.map(row=>{outer:for(;;){if(row){break outer}return 1}})",
			"rows.map(row=>{outer:for(;;){try{break outer}finally{return 1}}})",
			"rows.map(row=>{outer:for(;;){while(row){break outer}return 1}return 2})",
			"rows.map(row=>{outer:for(;;){inner:for(;;){break inner}return row}})",
		].join("\n"),
	}).check({ only: ["DSA-STYLE-006"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[2],
	)
})
test("Публичные DTO, вложенные псевдонимы, локальный клиент и область ключа", (context) => {
	const report = fixture(context, {
		"src/data/orders/index.ts":
			"type TPaymentDto={id:string};type TBody=ReadonlyArray<TPaymentDto | null>; type TList=Promise<TBody>;export type {TList}",
		"src/pages/home/page.ts":
			"export const run=(globalThis:{fetch:()=>void})=>{const {fetch:request}=globalThis;request()}",
		"card.tsx":
			'const key="other";const Card=()=>{return <div/>};{const key="displayName" as const;Card[key]="Card"}',
	}).check({ only: ["DSA-DATA-003", "DSA-DATA-005", "DSA-REACT-002"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.ruleId),
		["DSA-DATA-003"],
	)
})
test("Номер, стабильный id, причины, владельцы, время и фильтры", (context) => {
	const file = "src/pages/dashboard/page.tsx"
	const source =
		"class Panel { get title(){return rows.filter(row=>{if(row.enabled&&row.ready){return true}return false})}}"
	const { run, check, write } = fixture(context, {
		[file]: source,
		"src/shared/flags.ts": "if(active&&locked){}",
	})
	const options = { only: ["DSA-STYLE-007"] }
	const report = check({ ...options, path: "src/pages", layer: "pages", timings: true })
	assert.equal(report.checkedFiles, 1)
	assert.equal(report.timings.setup >= 0, true)
	const item = report.diagnostics[0]
	assert.match(item.scope, /Panel.*title/)
	assert.deepEqual(item.evidence, ["row.enabled", "row.ready"])
	assert.ok(item.scopeRange)
	assert.ok(item.preserve.length)
	assert.ok(item.action)
	assert.equal(item.risk, "high")
	write(file, "\n" + source)
	assert.equal(check(options).diagnostics[0].id, item.id)
	const filtered = JSON.parse(
		run(
			"--layer",
			"pages",
			"--path",
			file,
			"--only",
			"DSA-STYLE-007",
			"--diagnostic",
			"1",
			"--format",
			"json",
			"--timings",
		).stdout,
	)
	assert.equal(filtered.diagnostics.length, 1)
	assert.equal(filtered.diagnostics[0].id, item.id)
	const verbose = run("--diagnostic", item.id, "--format", "ai", "--verbose")
	assert.match(verbose.stdout, /Panel.*title/)
	assert.match(verbose.stdout, /Сохранить/)
	assert.match(verbose.stdout, /Основание/)
	assert.match(verbose.stdout, /Границы/)
	assert.equal(run("--diagnostic", "9999").status, 2)
	assert.equal(run("--path", "../").status, 2)
	assert.equal(run("--layer", "unknown").status, 2)
	assert.equal(run("--fix", "--diagnostic", "2").status, 2)
})
test("REACT-005 различает ветвление, Promise и несколько действий", (context) => {
	const report = fixture(context, {
		"file.tsx":
			"const view=<><A onClick={()=>{if(ok){save()}}}/><B onClick={()=>send().then(done)}/><C onClick={()=>{send();close()}}/></>",
	}).check({ only: ["DSA-REACT-005"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.reason),
		["branch", "promise-chain", "multiple-statements"],
	)
})

test("Неопределённое имя и предполагаемый обработчик не блокируют проверку", (context) => {
	const report = fixture(context, {
		"dynamic.tsx": "declare const key:string;const Box=()=>{return <div/>};Box[key]='Box'",
		"click.ts": "const handleClick=(e)=>{save(e)}",
		"domain.ts": "interface IOrderEvent{orderId:string};const describe=(record:IOrderEvent)=>record.orderId",
	}).check({ only: ["DSA-REACT-002", "DSA-STYLE-003"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.reason),
		["possible-event", "unknown-label-key"],
	)
	assert.equal(report.errors, 0)
})
test("Чистые предикаты и упоминания dispatch в строке", (context) => {
	const report = fixture(context, {
		"call.ts":
			'const check=(dispatch:string)=>dispatch==="dispatch()"\nconst save=()=>true\nconst read=()=>enabled&&check(dispatch)\nconst valid=()=>enabled&&save()',
	}).check({ only: ["DSA-STYLE-007"] })
	assert.deepEqual(
		report.diagnostics.map((item) => item.line),
		[3, 4],
	)
})
test("JSX из явного типа, массивы и сокращения", (context) => {
	const report = fixture(context, {
		"props.tsx":
			"type ReactElement={kind:string};const Field=({badge}:{badge:ReactElement})=>{return <div>{badge}\n<span>Title</span></div>}",
		"names.ts": "const orderQty=3;const orderQuantity=3;const userAddress=1;const userAddr=2",
		"src/data/shop/item.ts": "type TItem=(readonly IInvoice[])[number];type TRow=Array<IInvoice>[number]",
	}).check({ only: ["DSA-REACT-008", "DSA-STYLE-004", "DSA-DATA-002"] })
	assert.equal(report.statistics["DSA-REACT-008"].warnings, 1)
	assert.equal(report.statistics["DSA-STYLE-004"].warnings, 2)
	assert.equal(report.statistics["DSA-DATA-002"].errors, 2)
})
