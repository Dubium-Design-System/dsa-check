import ts from "typescript"

/**
 * Распознаёт синтаксические обёртки, через которые можно пройти к выражению без изменения его значения.
 */
const wrapsExpression = (node: ts.Node) => {
	const transparent =
		ts.isParenthesizedExpression(node) ||
		ts.isAsExpression(node) ||
		ts.isSatisfiesExpression(node) ||
		ts.isTypeAssertionExpression(node) ||
		ts.isNonNullExpression(node)

	return transparent
}

/**
 * Находит внешнюю границу выражения вместе со скобками и уточнениями типа для проверки родительского узла.
 */
export const outerExpression = (value: ts.Expression) => {
	while (wrapsExpression(value.parent)) {
		value = value.parent
	}

	return value
}

/**
 * Посещает узел и его потомков в порядке исходного текста. Для
 * каждого родителя вызывает обработчик до обхода детей.
 */
export const walk = (node: ts.Node, visit: (child: ts.Node) => void) => {
	visit(node)
	ts.forEachChild(node, (child) => {
		walk(child, visit)
	})
}

/**
 * Снимает скобки и уточнения типа, чтобы правила могли сравнить сами выражения.
 */
export const unwrap = (value: ts.Expression): ts.Expression => {
	while (wrapsExpression(value)) {
		value = value.expression
	}

	return value
}

/**
 * Определяет строковый ключ по литералу, цепочке констант или
 * литеральному типу. При цикле или неизвестном значении возвращает undefined.
 */
export const stringKey = (
	expression: ts.Expression,
	checker?: ts.TypeChecker,
	visited = new Set<ts.Node>(),
): string | undefined => {
	const key = unwrap(expression)

	if (ts.isStringLiteralLike(key)) {
		return key.text
	}

	const unsupported = !checker || visited.has(key) || !ts.isIdentifier(key)

	if (unsupported) {
		return
	}

	visited.add(key)
	const binding = checker.getSymbolAtLocation(key)?.valueDeclaration
	const constant =
		binding &&
		ts.isVariableDeclaration(binding) &&
		binding.initializer &&
		binding.parent.flags & ts.NodeFlags.Const

	if (constant) {
		return stringKey(binding.initializer, checker, visited)
	}

	const type = checker.getTypeAtLocation(key)

	return type.isStringLiteral() ? type.value : undefined
}

/**
 * Извлекает имя идентификатора или последнего свойства для сравнения с известными
 * методами. Возвращает пустую строку для вычисляемого имени без литерала.
 */
export const nameOf = (expression: ts.Expression) => {
	const value = unwrap(expression)

	if (ts.isIdentifier(value)) {
		return value.text
	}

	const literalKey = ts.isElementAccessExpression(value) && ts.isStringLiteralLike(value.argumentExpression)

	if (literalKey) {
		return value.argumentExpression.text
	}

	if (ts.isPropertyAccessExpression(value)) {
		return value.name.text
	}

	return ""
}

/**
 * Ищет ближайшего подходящего предка. На границе поиска сначала проверяет сам узел, затем прекращает подъём.
 */
export const ancestor = (
	node: ts.Node,
	match: (parent: ts.Node) => boolean,
	stop?: (parent: ts.Node) => boolean,
) => {
	for (let parent = node.parent; parent; parent = parent.parent) {
		if (match(parent)) {
			return parent
		}

		if (stop?.(parent)) {
			break
		}
	}

	return undefined
}
