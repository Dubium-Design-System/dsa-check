import ts from "typescript"
import { unwrap, walk } from "./ast.js"

/**
 * Находит функции, которым нужен вызов с new. Прослеживает
 * импорты и неизменяемые псевдонимы через символы программы.
 */
export const collectConstructors = (program: ts.Program, checker: ts.TypeChecker, paths: readonly string[]) => {
	const constructors = new Set<ts.Node>()
	const seen = new Set<ts.Symbol>()

	/**
	 * Находит исходное объявление конструктора и исключает его из рекомендации перейти на стрелочную функцию.
	 */
	const record = (expression: ts.Expression): void => {
		const target = unwrap(expression)

		if (ts.isFunctionExpression(target)) {
			constructors.add(target)

			return
		}

		const reference = ts.isPropertyAccessExpression(target) ? target.name : target
		const binding = checker.getSymbolAtLocation(reference)
		const symbol =
			binding && binding.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding
		const visited = !symbol || seen.has(symbol)

		if (visited) {
			return
		}

		seen.add(symbol)
		const declaration = symbol.valueDeclaration

		if (!declaration) {
			return
		}

		if (ts.isFunctionDeclaration(declaration)) {
			constructors.add(declaration)
		}

		const alias =
			ts.isVariableDeclaration(declaration) &&
			declaration.initializer &&
			declaration.parent.flags & ts.NodeFlags.Const

		if (alias) {
			record(declaration.initializer)
		}
	}

	/**
	 * Передаёт на проверку выражение конструктора до анализа его объявления, в том числе в другом файле.
	 */
	const visit = (node: ts.Node) => {
		if (ts.isNewExpression(node)) {
			record(node.expression)
		}
	}

	for (const file of paths) {
		const source = program.getSourceFile(file)
		const relevant = source && source.text.includes("new")

		if (relevant) {
			walk(source, visit)
		}
	}

	return constructors
}
