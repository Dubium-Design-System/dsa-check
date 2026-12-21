import ts from "typescript"
import { stableInterval } from "./ranges.js"
import { nameOf, unwrap } from "./ast.js"
import type { IContext } from "./core.js"

/**
 * Определяет, нужно ли разбирать обе стороны логического И или ИЛИ как части условия.
 */
export const logical = (node: ts.Expression): boolean => {
	const isLogicalOperator =
		ts.isBinaryExpression(node) &&
		[ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)

	return isLogicalOperator
}

/**
 * Отличает логическое отрицание от других унарных операций перед проверкой его операнда.
 */
export const negation = (node: ts.Expression): node is ts.PrefixUnaryExpression => {
	const isNotOperator = ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken

	return isNotOperator
}

/**
 * Распознаёт цепочку обращений к свойствам с началом в идентификаторе или this.
 */
export const reference = (node: ts.Expression): boolean => {
	const isReference =
		ts.isIdentifier(node) ||
		node.kind === ts.SyntaxKind.ThisKeyword ||
		((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && reference(node.expression))

	return isReference
}

/**
 * Находит значение, для которого левая часть условия исключает пустое значение или уточняет тип.
 */
const guardedValue = (left: ts.Expression, disjunction: boolean) => {
	const equals = disjunction
		? [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken]
		: [ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]
	let base: ts.Expression = left

	if (ts.isBinaryExpression(left)) {
		const operand = unwrap(left.left)
		const nullGuard =
			equals.includes(left.operatorToken.kind) && ["null", "undefined"].includes(left.right.getText())
		const checksValue =
			nullGuard || (!disjunction && left.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword)
		const typeGuard =
			ts.isTypeOfExpression(operand) &&
			[ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(
				left.operatorToken.kind,
			) &&
			!disjunction

		if (checksValue) {
			base = operand
		} else if (typeGuard) {
			base = operand.expression
		}
	} else if (disjunction) {
		if (!negation(left)) {
			return
		}

		base = unwrap(left.operand)
	}

	return reference(base) ? base : undefined
}

/**
 * Проверяет, зависит ли правая часть условия от предварительной проверки того
 * же значения. Это позволяет сохранить сужение типа в одном выражении.
 */
const guard = (node: ts.BinaryExpression) => {
	const disjunction = node.operatorToken.kind === ts.SyntaxKind.BarBarToken
	const left = unwrap(node.left)
	const base = guardedValue(left, disjunction)

	if (!base) {
		return false
	}

	/**
	 * Сравнивает запись операнда с текстом значения, которое проверено слева.
	 */
	const matchesBase = (value: ts.Expression) => {
		return value.getText() === base.getText()
	}

	/**
	 * Проверяет, читается ли свойство непосредственно у проверенного значения.
	 */
	const member = (value: ts.Expression) => {
		const sameOwner =
			(ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) &&
			matchesBase(value.expression)

		return sameOwner
	}

	const right = unwrap(node.right)

	if (member(right)) {
		return true
	}

	const checksFiniteDate = ts.isCallExpression(right) && right.expression.getText() === "Number.isFinite"

	if (checksFiniteDate) {
		const argument = right.arguments[0]
		const readsTime =
			!!argument &&
			ts.isCallExpression(argument) &&
			ts.isPropertyAccessExpression(argument.expression) &&
			matchesBase(argument.expression.expression) &&
			argument.expression.name.text === "getTime"

		return readsTime
	}

	const invalidComparison = !ts.isBinaryExpression(right) || logical(right)

	if (invalidComparison) {
		return false
	}

	/**
	 * Ограничивает исключение для сравнений ссылками, литералами и чтением времени у проверенной даты.
	 */
	const simple = (value: ts.Expression) => {
		const simpleValue =
			reference(value) ||
			ts.isLiteralExpression(value) ||
			[ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(
				value.kind,
			) ||
			(ts.isCallExpression(value) &&
				member(value.expression) &&
				nameOf(value.expression) === "getTime" &&
				!value.arguments.length)

		return simpleValue
	}

	/**
	 * Связывает операнд сравнения с проверенным значением, его свойством или методом.
	 */
	const related = (value: ts.Expression) => {
		const relatedValue =
			member(value) || matchesBase(value) || (ts.isCallExpression(value) && member(value.expression))

		return relatedValue
	}

	const narrowsClass = ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
	const unrelatedComparison = narrowsClass && !related(right.left)

	if (unrelatedComparison) {
		return false
	}

	const dependsOnGuard =
		simple(right.left) && simple(right.right) && (related(right.left) || related(right.right))

	return dependsOnGuard
}

/**
 * Выбирает объяснение для includes по типу получателя и
 * сохраняет нейтральную формулировку для неизвестных методов.
 */
const lookupMessage = (call: ts.CallExpression, checker?: ts.TypeChecker) => {
	const method = nameOf(call.expression)
	const suggestion = " Назовите результат и сохраните порядок вычислений."

	if (method !== "includes") {
		return "Проверка содержит поиск " + method + "()." + suggestion
	}

	const callee = unwrap(call.expression)
	const member = ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)
	const receiver = member && checker?.getTypeAtLocation(callee.expression).getNonNullableType()
	const alternatives = receiver ? (receiver.isUnion() ? receiver.types : [receiver]) : []
	const string =
		alternatives.length > 0 &&
		alternatives.every((part) => {
			return !!(part.flags & ts.TypeFlags.StringLike)
		})

	if (string) {
		return "Метод includes() ищет подстроку в строке." + suggestion
	}

	if (!checker) {
		return "В проверке вызывается includes(). Уточните назначение метода по типу получателя." + suggestion
	}

	/**
	 * Проверяет, что каждый вариант типа получателя является массивом или кортежем.
	 */
	const isCollection = (part: ts.Type) => {
		const collection = checker.isArrayType(part) || checker.isTupleType(part)

		return collection
	}

	const array = alternatives.length > 0 && alternatives.every(isCollection)

	if (array) {
		return "Метод includes() проверяет наличие элемента в массиве." + suggestion
	}

	return "В проверке вызывается includes(). Уточните назначение метода по типу получателя." + suggestion
}

/**
 * Собирает операции, от которых зависит объяснение предупреждения, в порядке обхода выражения.
 */
const describeCondition = (root: ts.Expression) => {
	let lookup: ts.CallExpression | undefined
	let measuresLayout = false
	let chain = false
	const operators = new Set<number>()
	let count = 0

	/**
	 * Собирает операции текущей проверки без перехода в тела вложенных функций.
	 */
	const visit = (node: ts.Node) => {
		if (ts.isFunctionLike(node)) {
			return
		}

		const isLogical = ts.isBinaryExpression(node) && logical(node)

		if (isLogical) {
			operators.add(node.operatorToken.kind)
			count++
		}

		if (ts.isCallExpression(node)) {
			const method = nameOf(node.expression)

			if (
				[
					"find",
					"findIndex",
					"some",
					"every",
					"filter",
					"includes",
					"querySelector",
					"querySelectorAll",
					"getElementById",
					"closest",
				].includes(method)
			) {
				lookup = node
			}

			if (["getBoundingClientRect", "getClientRects"].includes(method)) {
				measuresLayout = true
			}

			const target = unwrap(node.expression)
			const hasChainedCall =
				(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
				(ts.isPropertyAccessExpression(unwrap(target.expression)) ||
					ts.isElementAccessExpression(unwrap(target.expression)) ||
					ts.isCallExpression(unwrap(target.expression)) ||
					!!target.questionDotToken)

			if (hasChainedCall) {
				chain = true
			}
		}

		ts.forEachChild(node, visit)
	}
	visit(root)

	return { lookup, measuresLayout, chain, operators, count }
}

/**
 * Определяет причину предупреждения и исключает простые либо защищённые проверки.
 */
export const reasonFor = (expression: ts.Expression, context: IContext) => {
	let root = unwrap(expression)
	let negative = false
	let depth = 0

	while (true) {
		if (negation(root)) {
			depth++
			negative = !negative
			root = unwrap(root.operand)
			continue
		}

		const comparison = root
		const comparesBoolean =
			ts.isBinaryExpression(comparison) &&
			[ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
				comparison.operatorToken.kind,
			) &&
			[ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(comparison.right.kind)

		if (comparesBoolean) {
			root = unwrap(comparison.left)
			continue
		}

		break
	}

	if (depth >= 3) {
		return [
			"excessive-negation",
			"Число последовательных отрицаний — " + depth + ". Сохраните логическое значение и упростите запись.",
		]
	}

	const compound = logical(root)
	const simpleValue = !compound && !negative

	if (simpleValue) {
		return
	}

	const subject = root
	const bounded =
		compound &&
		!negative &&
		ts.isBinaryExpression(subject) &&
		subject.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
	const interval = bounded && stableInterval(subject, context.checker)

	if (interval) {
		return
	}

	const protectedAccess = compound && ts.isBinaryExpression(root) && guard(root) && !negative

	if (protectedAccess) {
		return
	}

	const { lookup, measuresLayout, chain, operators, count } = describeCondition(root)

	if (lookup) {
		return ["lookup", lookupMessage(lookup, context.checker)]
	}

	const measuresDom = measuresLayout && compound

	if (measuresDom) {
		return ["dom-read", "Условие читает геометрию DOM. Отделите измерение от сравнения."]
	}

	const negatesGroup = negative && compound

	if (negatesGroup) {
		return ["negated-condition", "Отрицание применяется к группе условий. Дайте группе положительное имя."]
	}

	if (operators.size > 1) {
		return [
			"mixed-logical-operators",
			"В проверке смешаны && и ||. Назовите результат с учётом порядка операций.",
		]
	}

	if (compound) {
		return [
			"compound-condition",
			"Количество проверок в условии — " + (count + 1) + ". Дайте результату смысловое имя.",
		]
	}

	const negatesChain = negative && chain && ts.isCallExpression(root)

	if (negatesChain) {
		return ["negated-call", "Отрицается вызов в цепочке свойств. Дайте результату вызова понятное имя."]
	}
}
