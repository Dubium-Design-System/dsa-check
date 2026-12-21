import path from "node:path"
import ts from "typescript"
import type { IContext } from "./core.js"
import { valueOrigin, needsValue } from "./reexports.js"
import { typeOnly } from "./modules.js"
import { requestedNames, symbols } from "./exports.js"

export interface IEdge {
	target: string
	moduleReference: ts.Node
}

/**
 * Ищет путь между файлами по направлению импортов. Повторно встреченные узлы пропускает.
 */
const reaches = (graph: Map<string, IEdge[]>, start: string, end: string) => {
	const seen = new Set([start])

	for (const file of seen) {
		if (file === end) {
			return true
		}

		for (const edge of graph.get(file) ?? []) {
			seen.add(edge.target)
		}
	}

	return false
}

/**
 * Проверяет, можно ли заменить внутренний импорт публичным без потери
 * символов и появления цикла. Передаёт результат вместе с замечанием.
 */
export const inspectBoundary = (
	root: string,
	context: IContext,
	moduleReference: ts.Node,
	target: IContext,
	owner: string,
	entries: Map<string, IContext>,
	graph: Map<string, IEdge[]>,
) => {
	const entry = entries.get(owner)
	const names = requestedNames(moduleReference, context)
	const cycle = entry ? reaches(graph, entry.file, context.file) : null
	const publicSymbols = entry && symbols(entry)
	const internalSymbols = symbols(target)
	const checker = context.checker
	const entryModule = entry && checker?.getSymbolAtLocation(entry.source)
	const unavailableValues = new Set<string>()

	/**
	 * Сверяет исходный символ с публичным экспортом того же имени и сохраняет путь к объявлению.
	 */
	const verifyExport = (name: string) => {
		const original = internalSymbols.get(name)
		const declaration = original?.declarations?.[0]
		const sameSymbol = !!original && publicSymbols?.get(name) === original
		const requiresValue =
			sameSymbol &&
			checker &&
			entryModule &&
			original.flags & ts.SymbolFlags.Value &&
			!typeOnly(moduleReference) &&
			needsValue(moduleReference, name)
		const missingValue = requiresValue && !valueOrigin(entryModule, name, checker)

		if (missingValue) {
			unavailableValues.add(name)
		}

		return {
			name,
			sameSymbol,
			declaration: declaration
				? path.relative(root, declaration.getSourceFile().fileName).split(path.sep).join("/")
				: undefined,
		}
	}

	const verified = names.map(verifyExport)

	let reason = "private-import"
	let message = "Используйте публичную точку входа " + owner + "/index."

	if (!entry) {
		reason = "missing-entry"
		message = "У модуля " + owner + " нет index. Уточните публичную точку входа."
	} else if (cycle) {
		reason = "entry-cycle"
		message = "Импорт через " + entry.file + " создаст цикл. Проверьте обратную зависимость."
	} else if (unavailableValues.size) {
		reason = "type-only-export"
		message =
			entry.file +
			" не предоставляет значение " +
			[...unavailableValues].join(", ") +
			". Проверьте экспорт значения через всю цепочку реэкспортов до замены пути."
	} else if (names.length) {
		const missing = verified
			.filter((item) => {
				return !item.sameSymbol
			})
			.map((item) => item.name)

		if (missing.length) {
			reason = "missing-export"
			message =
				entry.file +
				" не открывает исходный символ " +
				missing.join(", ") +
				". Проверьте публичный контракт."
		}
	} else {
		message = "Проверьте состав экспортов и побочные эффекты в " + entry.file + " до замены импорта."
	}

	context.report(
		"DSA-ARCH-003",
		moduleReference,
		"Импорт внутреннего файла " + target.file + ". " + message,
		undefined,
		{
			reason,
			boundary: { entry: entry?.file, cycle, exports: verified },
		},
	)
}
