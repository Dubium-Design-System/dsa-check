import ts from "typescript"
import { stringKey, unwrap } from "./ast.js"

type TAccess = ts.ElementAccessExpression | ts.PropertyAccessExpression

/**
 * Выделяет чтение поля или индекса, к которому можно применить проверку диапазона.
 */
const access = (node: ts.Expression): node is TAccess => {
	const member = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)

	return member
}

/**
 * Сопоставляет доступ через точку с тем же строковым ключом в квадратных скобках.
 */
const fieldName = (node: TAccess, checker?: ts.TypeChecker) =>
	ts.isPropertyAccessExpression(node) ? node.name.text : stringKey(node.argumentExpression, checker)

/**
 * Находит все геттеры поля, включая альтернативы объединённого типа.
 */
const accessors = (node: TAccess, checker?: ts.TypeChecker) => {
	const key = fieldName(node, checker)
	const unknown = !checker || key === undefined

	if (unknown) {
		return []
	}

	const seen = new Set<ts.Node>()
	const getters = new Set<ts.GetAccessorDeclaration>()

	/**
	 * Проверяет обе части условного выражения, даже если TypeScript свёл их к одному структурному типу.
	 */
	const inspectOwner = (value: ts.Expression): void => {
		const owner = unwrap(value)

		if (seen.has(owner)) {
			return
		}

		seen.add(owner)
		const type = checker.getTypeAtLocation(owner).getNonNullableType()
		const alternatives = type.isUnion() ? type.types : [type]

		for (const part of alternatives) {
			const property = checker.getPropertyOfType(part, key)

			for (const declaration of property?.declarations ?? []) {
				if (ts.isGetAccessorDeclaration(declaration)) {
					getters.add(declaration)
				}
			}
		}

		if (ts.isConditionalExpression(owner)) {
			inspectOwner(owner.whenTrue)
			inspectOwner(owner.whenFalse)
		}

		if (ts.isIdentifier(owner)) {
			const binding = checker.getSymbolAtLocation(owner)?.valueDeclaration
			const initialized = binding && ts.isVariableDeclaration(binding) && binding.initializer

			if (initialized) {
				inspectOwner(initialized)
			}
		}
	}
	inspectOwner(node.expression)

	return [...getters]
}

/**
 * Проверяет, что между двумя чтениями не выполняются вызовы,
 * изменения индекса или геттер с недоказанной стабильностью тела.
 */
const stableBound = (expression: ts.Expression, checker?: ts.TypeChecker, seen = new Set<ts.Node>()): boolean => {
	const node = unwrap(expression)
	const simple = ts.isIdentifier(node) || ts.isLiteralExpression(node) || node.kind === ts.SyntaxKind.ThisKeyword

	if (simple) {
		return true
	}

	if (access(node)) {
		const baseStable = stableBound(node.expression, checker, seen)
		const keyStable =
			ts.isPropertyAccessExpression(node) || stableBound(node.argumentExpression, checker, seen)
		const unstable = !baseStable || !keyStable

		if (unstable) {
			return false
		}

		for (const getter of accessors(node, checker)) {
			if (!getter.body) {
				continue
			}

			if (seen.has(getter)) {
				return false
			}

			const statements = getter.body.statements
			const first = statements[0]
			const expressionOnly = statements.length === 1 && ts.isReturnStatement(first) && first.expression

			if (!expressionOnly) {
				return false
			}

			if (!stableBound(expressionOnly, checker, new Set(seen).add(getter))) {
				return false
			}
		}

		return true
	}

	if (ts.isBinaryExpression(node)) {
		const arithmetic = [
			ts.SyntaxKind.PlusToken,
			ts.SyntaxKind.MinusToken,
			ts.SyntaxKind.AsteriskToken,
			ts.SyntaxKind.SlashToken,
		].includes(node.operatorToken.kind)
		const stable =
			arithmetic && stableBound(node.left, checker, seen) && stableBound(node.right, checker, seen)

		return stable
	}

	const numeric =
		ts.isPrefixUnaryExpression(node) &&
		node.operator === ts.SyntaxKind.MinusToken &&
		ts.isNumericLiteral(node.operand)

	return numeric
}

/**
 * Сравнивает переменные и пути чтения по символам с учётом динамических ключей и опциональных обращений.
 */
const sameRead = (first: ts.Expression, second: ts.Expression, checker?: ts.TypeChecker): boolean => {
	const left = unwrap(first)
	const right = unwrap(second)
	const variables = ts.isIdentifier(left) && ts.isIdentifier(right)

	if (variables) {
		const same =
			left.text === right.text && checker?.getSymbolAtLocation(left) === checker?.getSymbolAtLocation(right)

		return same
	}

	if (left.kind === ts.SyntaxKind.ThisKeyword) {
		return right.kind === ts.SyntaxKind.ThisKeyword
	}

	if (ts.isLiteralExpression(left)) {
		const identical = ts.isLiteralExpression(right) && left.kind === right.kind && left.text === right.text

		return identical
	}

	const fields = access(left) && access(right) && !!left.questionDotToken === !!right.questionDotToken

	if (!fields) {
		return false
	}

	const different =
		accessors(left, checker).length > 0 ||
		accessors(right, checker).length > 0 ||
		!sameRead(left.expression, right.expression, checker)

	if (different) {
		return false
	}

	const firstKey = fieldName(left, checker)
	const secondKey = fieldName(right, checker)
	const staticKey = firstKey !== undefined || secondKey !== undefined

	if (staticKey) {
		return firstKey === secondKey
	}

	const sameIndex =
		ts.isElementAccessExpression(left) &&
		ts.isElementAccessExpression(right) &&
		sameRead(left.argumentExpression, right.argumentExpression, checker)

	return sameIndex
}

/**
 * Возвращает направление сравнения для проверки противоположных границ интервала.
 */
const direction = (node: ts.BinaryExpression) => {
	switch (node.operatorToken.kind) {
		case ts.SyntaxKind.LessThanToken:
		case ts.SyntaxKind.LessThanEqualsToken:
			return -1
		case ts.SyntaxKind.GreaterThanToken:
		case ts.SyntaxKind.GreaterThanEqualsToken:
			return 1
		default:
			return 0
	}
}

/**
 * Распознаёт интервал, когда оба сравнения читают одно значение и первая граница не меняет его.
 */
export const stableInterval = (test: ts.BinaryExpression, checker?: ts.TypeChecker) => {
	const left = unwrap(test.left)
	const right = unwrap(test.right)
	const interval =
		ts.isBinaryExpression(left) &&
		ts.isBinaryExpression(right) &&
		direction(left) * direction(right) === -1 &&
		sameRead(left.left, right.left, checker) &&
		stableBound(left.right, checker)

	return interval
}
