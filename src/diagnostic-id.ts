import { createHash } from "node:crypto"
import ts from "typescript"
import { wrappedOwner } from "./wrappers.js"

/**
 * Собирает путь к узлу через имена и циклы. Различает диапазоны
 * ближайшего колбэка и содержащей его именованной функции.
 */
export const owners = (node: ts.Node, source: ts.SourceFile, checker?: ts.TypeChecker) => {
	const names: string[] = []
	let range: { line: number; endLine: number } | undefined
	let ownerRange: { line: number; endLine: number } | undefined

	for (let owner: ts.Node | undefined = node; owner; owner = owner.parent) {
		const current = owner
		const named =
			ts.isClassDeclaration(current) ||
			ts.isFunctionLike(current) ||
			ts.isVariableDeclaration(current) ||
			ts.isPropertyAssignment(current) ||
			ts.isPropertyDeclaration(current)
		const hasName = named && current.name

		if (hasName) {
			names.unshift(hasName.getText(source))
		}

		if (ts.isFunctionLike(current)) {
			const span = {
				line: source.getLineAndCharacterOfPosition(current.getStart()).line + 1,
				endLine: source.getLineAndCharacterOfPosition(current.end).line + 1,
			}
			range ??= span
			const namedFunction =
				current.name ||
				ts.isVariableDeclaration(current.parent) ||
				ts.isPropertyAssignment(current.parent) ||
				ts.isPropertyDeclaration(current.parent) ||
				wrappedOwner(current, checker)

			if (namedFunction) {
				ownerRange ??= span
			}
		}

		if (ts.isIterationStatement(owner, false)) {
			names.unshift(
				ts.isForStatement(owner)
					? "for"
					: ts.isDoStatement(owner)
						? "do"
						: ts.isWhileStatement(owner)
							? "while"
							: "for…",
			)
		}
	}

	return { scope: names.join(" → ") || undefined, scopeRange: range, ownerRange }
}

/**
 * Собирает токены фрагмента без комментариев и оформления.
 * Для одинаковых тел соседних ветвей учитывает условие родительской ветви.
 */
const anchor = (node: ts.Node, source: ts.SourceFile) => {
	const parts: string[] = []

	/**
	 * Добавляет в основу идентификатора виды и текст токенов, пропуская документацию и отступы.
	 */
	const tokens = (child: ts.Node): void => {
		if (ts.isJSDoc(child)) {
			return
		}

		const children = child.getChildren(source)

		if (children.length === 0) {
			parts.push(child.kind + "=" + child.getText(source))

			return
		}

		for (const token of children) {
			tokens(token)
		}
	}

	tokens(node)

	for (let current = node.parent; current; current = current.parent) {
		if (ts.isIfStatement(current)) {
			tokens(current.expression)
			parts.push(current.elseStatement && node.pos >= current.elseStatement.pos ? "else" : "then")
			break
		}

		if (ts.isCallExpression(current)) {
			tokens(current.expression)
			break
		}

		if (ts.isCaseClause(current)) {
			tokens(current.expression)
			break
		}

		if (ts.isFunctionLike(current)) {
			break
		}
	}

	return parts
}

export interface IDiagnosticLocation {
	ruleId: string
	reason: string
	file: string
	source: ts.SourceFile
	node?: ts.Node
	occurrences: Map<string, number>
}

/**
 * Строит идентификатор по коду и его владельцу. Различает одинаковые фрагменты по порядку появления в файле.
 */
export const diagnosticId = (input: IDiagnosticLocation, scope: string | undefined, fragment: string) => {
	const { ruleId, reason, file, source, node, occurrences } = input
	const callbackAnchor = reason === "complex-inline-callback" && node && ts.isFunctionLike(node.parent)
	const identity = callbackAnchor ? node.parent : node
	const hash = createHash("sha256")
		.update(JSON.stringify([ruleId, file, scope, identity ? anchor(identity, source) : fragment]))
		.digest("hex")
		.slice(0, 16)
	const occurrence = (occurrences.get(hash) ?? 0) + 1
	occurrences.set(hash, occurrence)

	return "d-" + hash + "-" + occurrence
}
