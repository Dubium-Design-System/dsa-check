import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"

const cases = []
const examples = (id, invalid, valid = [], target = "sample.tsx") => {
	for (const [count, values] of [
		[1, invalid],
		[0, valid],
	]) {
		for (const code of values) {
			const name = "src/" + target.replace("sample", "sample" + cases.length)
			cases.push({ name, source: code + "\nexport {}", id: "DSA-" + id, count })
		}
	}
}

examples(
	"STYLE-001",
	["let prepare=()=>42", "function read(){return model.arguments}"],
	["const prepare=()=>42", "function read(){return arguments.length}"],
)
examples(
	"STYLE-002",
	["const x=offsetAccount.balance", "const {x}=equationCoefficients; solve(x)"],
	[
		"const x=12;canvas.moveTo(x,0)",
		"const {x}=pointer",
		"const x=viewport?.offsetLeft??0; const y=viewport?.offsetTop??0",
	],
)
examples(
	"STYLE-003",
	[
		"const click=(mouse)=>{};const invoke=click;const button=<button onClick={invoke}/>;",
		"const tapped=(mouse)=>{};document.addEventListener('click',tapped)",
		"const submit=(payload:MouseEvent)=>{}",
		"const List=(props:{onSelect:(event:MouseEvent)=>void})=>null; const view=<List onSelect={item=>{}}/>",
	],
	[
		"const SaveButton=(props:{onClick:(id:string)=>void})=>null;const view=<SaveButton onClick={(id)=>{}}/>",
		"const view=<button onClick={event=>{}}/>",
		"const List=(props:{onSelect:(item:string)=>void})=>null;const view=<List onSelect={item=>{}}/>",
	],
)
examples(
	"STYLE-004",
	["usr", "prevSelection", "emptyPos", "textAttrs", "fg", "bg", "rel", "wd", "prep", "it"].map((name) => {
		return "const " + name + "=1"
	}),
	["id", "api", "url", "dom", "ref", "iso", "document", "position", "literal"].map((name) => {
		return "const " + name + "=1"
	}),
)
examples(
	"STYLE-004",
	[],
	["import {NavLink} from 'react-router'", "import {ResolvedPos} from 'prosemirror-model'"],
)
examples(
	"STYLE-007",
	["if(selection instanceof BlockSelection && position < selection.from){}"],
	["clsx(tab.id === currentTab && styles.activeTab)"],
)
examples(
	"STYLE-009",
	["const run=()=>{useEffect(()=>{},[])\n/**\n * Сохранение.\n */\nconst save=()=>{}}"],
	["const run=()=>{useEffect(()=>{},[])\n\n/**\n * Сохранение.\n */\nconst save=()=>{}}"],
)
examples(
	"STYLE-007",
	["class Store{get visible(){return this.open&&(this.pinned||this.focused)}}"],
	["class Store{get isBusy(){return this.loading||this.saving||this.deleting}}"],
)
const prefix = "const rows:('a'|'b')[]=[];"
examples(
	"STYLE-006",
	[
		"rows.map(((row)=>{if(row){return 1}}))",
		"rows.map(((row)=>{return}) as Mapper)",
		"rows.map(((row)=>{if(row){return 1}}) satisfies Mapper)",
		prefix + "rows.map(row=>{switch(row){case 'a':return 1}})",
		prefix + "rows.map(row=>{switch(row){case 'a':break;case 'b':return 2}})",
		"const die=()=>{};rows.map(row=>{if(row){return 1}die()})",
	],
	[
		prefix + "rows.map(row=>{switch(row){case 'a':return 1;case 'b':return 2}})",
		"rows.map((row:'a'|'b')=>{switch(row){case 'a':return 1;case 'b':return 2}})",
		"rows.map((row:1|2)=>{switch(row){case 1:return 1;case 2:return 2}})",
		"const die=():never=>{throw Error()};rows.map(row=>{if(row){return 1}die()})",
		"const die:()=>never=()=>{throw Error()};rows.map(row=>{if(row){return 1}die()})",
		"rows.map(row=>{return row;return})",
	],
)
examples(
	"STYLE-007",
	[
		"clsx(!items.some(ok)&&styles.hidden)",
		"const check=()=>ready&&visible",
		"computed(()=>active&&valid)",
		"if(!!(ready&&visible)){}",
		"if((active&&valid)===false){}",
		"const view=<div>{enabled&&(ready||busy)}</div>",
		"class Store{get canSubmit(){return this.ready&&this.items.some(check)||this.force}}",
		"setEnabled(visible&&(loading?canCancel:canSave))",
		"if(!dialog.current?.querySelector(selector)){}",
		"if(user!==undefined&&active){}",
		"if(value instanceof Date && other.ready){}",
		"if(labelCount===undefined||limit<20){}",
	],
	[
		"if(user!==undefined&&user.active===true){}",
		"if(typeof value==='string'&&value.length>0){}",
		"if(value instanceof Date&&value.getTime()>0){}",
		"if(error instanceof DOMException && error.name==='NotAllowedError'){}",
		"if(labelCount===undefined||labelCount<20){}",
		"const dirty=Boolean(edit&&form.isDirty)||isDirty",
		"const validateTitle=editing&&Boolean(values.title||form.touched.title)",
		"const run=()=>{return !!ancestor(state.selection,'branch')&&lift(state,dispatch)}",
		"clsx(!hasMatches&&styles.hidden)",
		"class Store{get active(){return this.ready&&!this.busy}}",
	],
)
const deprecated =
	"interface IUser {\n/**\n * @deprecated Используйте current.\n */\nold:string;current:string}\ndeclare const user:IUser;"
examples(
	"STYLE-008",
	[deprecated + "user['old']", deprecated + "const {old:label}=user", deprecated + "const {old}=user"],
	[deprecated + "user.current", deprecated + "const {current}=user"],
)
examples(
	"STYLE-009",
	[
		"const run=()=>{useEffect(()=>{},[])\nuseEffect(()=>{},[])}",
		"const run=()=>{if(error){return}\n// action\nsave()}",
		"const run=()=>{const ready=check()\nif(!ready){return}}",
		"const run=()=>{const data=parse()\nsubmit(data)}",
	],
	["const run=()=>{if(error){return}\n\n// action\nsave()}"],
)
examples(
	"REACT-001",
	["import {memo as cache} from 'react';const Card=()=> <b/>;const Row=cache(()=> <i/>)"],
	["const Card=()=> <b/>;class Component{} class RecordSet extends Component{}"],
)
examples(
	"REACT-002",
	["const Card=()=> <b/>;const update=(Card)=>{Card.displayName='Card'}"],
	["const Card=()=> <b/>;Card['displayName']='Card'"],
)
examples(
	"REACT-003",
	[
		"const Icon=()=>{if(show){return <svg/>}}",
		"import {forwardRef as forward} from 'react';const Icon=forward(()=> <i/>)",
	],
	["const Icon=()=>{if(show){return <svg/>}return null}"],
)
examples("REACT-004", ["const view=<div>{items.map(item=>{return item.on?1:item.off?2:3})}</div>"])
examples(
	"REACT-005",
	["enabled&&save()", "(save(),close())", "send().then(done).catch(fail)"].map((body) => {
		return "const view=<button onClick={()=>" + body + "}/>"
	}),
	["const view=<button onClick={()=>save()}/>"],
)
examples("REACT-006", ["export default ()=> <div/>"], ["export default 42"], "components/shop/sample.tsx")
examples(
	"REACT-007",
	["import {memo as wrap} from 'react';export default wrap(()=> <div/>)"],
	["const Card=(memo(()=> <span/>))", "const memo=(handler)=>handler;const cost=memo(()=>42)"],
)
examples(
	"REACT-008",
	[
		"const view=<>{title}\n<button/>\n<button/></>",
		"const view=<><One/>\n{/* header */}\n<Two/></>",
		"const avatar=show?<img/>:<span/>;const view=<>{avatar}\n<div/></>",
	],
	["const view=<p><b>Hello</b> <i>world</i></p>", "const view=<><One/>\n\n{/* comment */}\n<Two/></>"],
)
examples(
	"DATA-002",
	["type TDetails=Pick<IOrder,'number'>['number']", "type TName=(IUser|IContact)['name']"],
	["interface IProps{disabled:boolean};type TFlag=IProps['disabled']"],
)
examples(
	"DATA-003",
	[
		"type TOrderDto={id:string};export class Cart{private value!:TOrderDto; get entry(){return this.value}}",
		"type TOrderDto={id:string};export class Cart{private value!:TOrderDto;read(){return this.value}}",
	],
	["class Cart{#entry!:TOrderDto}", "class Cart{private value!:TOrderDto}"],
	"data/sample/cart.store.ts",
)
examples(
	"DATA-003",
	["export type TPayload=TOrderDto"],
	["export type TPayload=InferOutput<typeof OrderSchema>"],
	"data/sample/index.ts",
)
examples(
	"DATA-005",
	["const request=fetch;request('/users')", "window['fetch']('/')", "const client=require('axios')"],
	["const fetch=()=>42;fetch()", "const require=(name:string)=>name;require('axios')"],
)

test("Аудит 0.2.0 · изолированные модули", async (context) => {
	const files = Object.fromEntries(
		cases.map((item) => {
			return [item.name, item.source]
		}),
	)
	const report = fixture(context, files).check()
	assert.equal(report.scannedFiles, cases.length)
	assert.equal(report.status === "incomplete", false)
	for (const item of cases) {
		await context.test(item.id + " · " + item.source.split("\n")[0] + " · " + item.name, () => {
			const matches = report.diagnostics.filter((diagnostic) => {
				const target = diagnostic.file === item.name && diagnostic.ruleId === item.id

				return target
			})
			assert.equal(matches.length, item.count, item.source + " " + JSON.stringify(matches))
		})
	}
})
