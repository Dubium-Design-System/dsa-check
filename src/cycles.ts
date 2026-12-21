import type { IEdge } from "./boundaries.js"
import type { IContext } from "./core.js"

type TGraph = ReadonlyMap<string, IEdge[]>

/**
 * Разделяет граф на компоненты сильной связности двумя обходами без рекурсии.
 * При фильтрации путь из соседней компоненты не должен скрывать цикл через выбранный файл.
 */
const components = (graph: TGraph) => {
	const reverse = new Map<string, string[]>()

	for (const [file, edges] of graph) {
		for (const edge of edges) {
			const incoming = reverse.get(edge.target) ?? []
			incoming.push(file)
			reverse.set(edge.target, incoming)
		}
	}

	const visited = new Set<string>()
	const order: string[] = []

	for (const file of graph.keys()) {
		if (visited.has(file)) {
			continue
		}
		visited.add(file)
		const stack = [{ file, index: 0 }]

		while (stack.length) {
			const current = stack.at(-1)!
			const edge = graph.get(current.file)?.[current.index++]

			if (!edge) {
				order.push(current.file)
				stack.pop()
			} else if (!visited.has(edge.target)) {
				visited.add(edge.target)
				stack.push({ file: edge.target, index: 0 })
			}
		}
	}

	const owner = new Map<string, string>()

	for (const file of order.reverse()) {
		if (owner.has(file)) {
			continue
		}

		const pending = [file]
		owner.set(file, file)

		while (pending.length) {
			const target = pending.pop()!

			for (const source of reverse.get(target) ?? []) {
				if (!owner.has(source)) {
					owner.set(source, file)
					pending.push(source)
				}
			}
		}
	}

	return owner
}

/**
 * Обходит граф без рекурсии и показывает путь каждого найденного цикла, затрагивающего выбранные файлы.
 */
export const inspectCycles = (graph: TGraph, contexts: Map<string, IContext>, selected: Set<string>) => {
	if (!selected.size) {
		return
	}

	const owner = components(graph)
	const seen = new Set<string>()

	/**
	 * Возвращает координаты импорта, по которому обход перешёл к следующему файлу в цикле.
	 */
	const edgeLocation = (item: { file: string; index: number }) => {
		const location = graph.get(item.file)![item.index - 1].moduleReference
		const start = location.getSourceFile().getLineAndCharacterOfPosition(location.getStart())

		return { file: item.file, line: start.line + 1, column: start.character + 1 }
	}

	const active = new Map<string, number>()

	for (const start of selected) {
		if (seen.has(start)) {
			continue
		}

		const stack = [{ file: start, index: 0 }]

		while (stack.length) {
			const frame = stack[stack.length - 1]
			active.set(frame.file, stack.length - 1)
			seen.add(frame.file)
			const edge = graph.get(frame.file)?.[frame.index++]

			if (!edge) {
				active.delete(frame.file)
				stack.pop()
				continue
			}

			const crossesComponent = owner.get(edge.target) !== owner.get(frame.file)

			if (crossesComponent) {
				continue
			}

			const first = active.get(edge.target)

			if (first !== undefined) {
				const cycle = stack.slice(first).map((entry) => entry.file)
				cycle.push(edge.target)
				const touchesSelection = cycle.some((member) => {
					return selected.has(member)
				})

				if (touchesSelection) {
					const related = stack.slice(first).map(edgeLocation)

					contexts
						.get(frame.file)
						?.report("DSA-ARCH-002", edge.moduleReference, "Цикл " + cycle.join(" → "), undefined, {
							reason: "cycle",
							related,
						})
				}
			} else if (!seen.has(edge.target)) {
				stack.push({ file: edge.target, index: 0 })
			}
		}
	}
}
