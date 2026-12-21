import ts from "typescript"
import { applyEdits, commitEdits } from "./edits.js"
import type { IContext } from "./core.js"
import type { IReport } from "./contracts.js"
import type { TSnapshot } from "./snapshot.js"

/**
 * Создаёт программу TypeScript из изменённых текстов для проверки синтаксиса до записи на диск.
 */
const parse = (sources: Map<string, string>) => {
	const options: ts.CompilerOptions = {
		target: ts.ScriptTarget.Latest,
		jsx: ts.JsxEmit.Preserve,
		noLib: true,
		noResolve: true,
		allowJs: true,
		types: [],
		noEmit: true,
	}
	const host = ts.createCompilerHost(options)

	/**
	 * Передаёт компилятору новые версии файлов, пока на диске ещё находятся исходные.
	 */
	const readUpdate: ts.CompilerHost["getSourceFile"] = (fileName, languageVersion) => {
		const text = sources.get(fileName)

		if (text !== undefined) {
			return ts.createSourceFile(fileName, text, languageVersion, true)
		}
	}

	host.getSourceFile = readUpdate

	return ts.createProgram([...sources.keys()], options, host)
}

/**
 * Готовит изменения выбранных файлов, сохраняя метку порядка байтов (BOM).
 * В режиме предпросмотра заполняет `result.preview` и возвращает ноль.
 * При записи возвращает число правок. Синтаксическая ошибка в любом новом тексте отменяет всю запись.
 */
export const processEdits = (
	snapshot: TSnapshot,
	contexts: ReadonlyMap<string, IContext>,
	result: IReport,
	preview: boolean,
) => {
	const { root, selected, sources } = snapshot
	let fixed = 0
	const updates = new Map<string, string>()

	for (const file of selected) {
		const context = contexts.get(file)!

		if (!context.edits.length) {
			continue
		}

		const original = sources.get(file)!
		const preserveBom = original.startsWith("\uFEFF") && !context.source.text.startsWith("\uFEFF")
		const output = (preserveBom ? "\uFEFF" : "") + applyEdits(context.source.text, context.edits)
		updates.set(file, output)
		if (!preview) {
			fixed += context.edits.length
		}
	}

	if (!updates.size) {
		return 0
	}

	const updated = parse(updates)

	if (updated.getSyntacticDiagnostics().length) {
		throw new Error("Правки отменены из-за синтаксической ошибки.")
	}

	if (preview) {
		result.preview = [...updates].map(([file, after]) => {
			return { file, before: sources.get(file)!, after }
		})

		return 0
	}

	commitEdits(root, sources, updates)

	return fixed
}
