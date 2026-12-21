import ts from "typescript"
import { stringKey, unwrap } from "./ast.js"

/**
 * Ищет запись в указанную переменную внутри цели
 * присваивания, включая вложенные шаблоны и значения по умолчанию.
 */
export const targetsSymbol = (target: ts.Expression, symbol: ts.Symbol, checker: ts.TypeChecker): boolean => {
	const value = unwrap(target)

	if (ts.isIdentifier(value)) {
		return checker.getSymbolAtLocation(value) === symbol
	}

	if (ts.isArrayLiteralExpression(value)) {
		return value.elements.some((item) => {
			return targetsSymbol(item, symbol, checker)
		})
	}

	if (ts.isObjectLiteralExpression(value)) {
		/**
		 * Проверяет цель записи в свойстве, в том числе при сокращённой записи и сборе оставшихся полей.
		 */
		const writesProperty = (property: ts.ObjectLiteralElementLike) => {
			if (ts.isShorthandPropertyAssignment(property)) {
				return checker.getShorthandAssignmentValueSymbol(property) === symbol
			}

			if (ts.isPropertyAssignment(property)) {
				return targetsSymbol(property.initializer, symbol, checker)
			}

			const spread = ts.isSpreadAssignment(property) && targetsSymbol(property.expression, symbol, checker)

			return spread
		}

		return value.properties.some(writesProperty)
	}

	if (ts.isSpreadElement(value)) {
		return targetsSymbol(value.expression, symbol, checker)
	}

	const defaultValue =
		ts.isBinaryExpression(value) &&
		value.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
		targetsSymbol(value.left, symbol, checker)

	return defaultValue
}

/**
 * Определяет статическое имя свойства в шаблоне или объекте.
 */
const propertyKey = (key: ts.PropertyName, checker: ts.TypeChecker): string | undefined => {
	if (ts.isComputedPropertyName(key)) {
		return stringKey(key.expression, checker)
	}

	return key.text
}

/**
 * Находит последнее значение поля, если последующие свойства не могут его заменить.
 */
const literalField = (
	object: ts.ObjectLiteralExpression,
	key: string,
	checker: ts.TypeChecker,
): ts.Expression | null | undefined => {
	for (let index = object.properties.length - 1; index >= 0; index--) {
		const field = object.properties[index]

		if (ts.isSpreadAssignment(field)) {
			return null
		}

		const name = propertyKey(field.name, checker)

		if (name === undefined) {
			return null
		}

		if (name !== key) {
			continue
		}

		if (ts.isPropertyAssignment(field)) {
			return field.initializer
		}

		if (ts.isShorthandPropertyAssignment(field)) {
			const binding = checker.getShorthandAssignmentValueSymbol(field)?.valueDeclaration
			const stable =
				binding &&
				ts.isVariableDeclaration(binding) &&
				binding.initializer &&
				binding.parent.flags & ts.NodeFlags.Const

			return stable ? binding.initializer : null
		}

		return null
	}
}

/**
 * Применяет значение по умолчанию только при отсутствии поля или явно переданном undefined.
 */
const withDefault = (
	value: ts.Expression | undefined,
	fallback: ts.Expression | undefined,
	checker: ts.TypeChecker,
) => {
	if (!value) {
		return fallback
	}

	const expression = unwrap(value)
	const absent =
		ts.isIdentifier(expression) &&
		expression.text === "undefined" &&
		!checker.getSymbolAtLocation(expression)?.valueDeclaration

	return absent ? fallback : expression
}

/**
 * Находит правую часть последней записи в переменную, включая вложенные
 * объекты и массивы. Неизвестная запись сбрасывает прежнее доказательство JSX.
 */
export const assignedValue = (
	target: ts.Expression,
	source: ts.Expression,
	symbol: ts.Symbol,
	checker: ts.TypeChecker,
): ts.Expression | undefined => {
	const pattern = unwrap(target)
	const literal = unwrap(source)

	if (ts.isIdentifier(pattern)) {
		return literal
	}

	const array = ts.isArrayLiteralExpression(pattern) && ts.isArrayLiteralExpression(literal)

	if (array) {
		for (let index = pattern.elements.length - 1; index >= 0; index--) {
			const child = pattern.elements[index]

			if (!targetsSymbol(child, symbol, checker)) {
				continue
			}

			const value = literal.elements[index]
			const unknown = literal.elements.slice(0, index + 1).some(ts.isSpreadElement)

			if (unknown) {
				return
			}

			const supplied = value && !ts.isOmittedExpression(value)
			const present = supplied ? value : undefined

			return assignedPart(child, present, symbol, checker)
		}
	}

	const object = ts.isObjectLiteralExpression(pattern) && ts.isObjectLiteralExpression(literal)

	if (!object) {
		return
	}

	for (let index = pattern.properties.length - 1; index >= 0; index--) {
		const field = pattern.properties[index]

		if (ts.isSpreadAssignment(field)) {
			if (targetsSymbol(field.expression, symbol, checker)) {
				return
			}

			continue
		}

		const shorthand =
			ts.isShorthandPropertyAssignment(field) && checker.getShorthandAssignmentValueSymbol(field) === symbol
		const explicit = ts.isPropertyAssignment(field) && targetsSymbol(field.initializer, symbol, checker)
		const selected = shorthand || explicit

		if (!selected) {
			continue
		}

		const key = propertyKey(field.name, checker)
		const value = key === undefined ? null : literalField(literal, key, checker)

		if (value === null) {
			return
		}

		if (shorthand) {
			return withDefault(value, field.objectAssignmentInitializer, checker)
		}

		if (ts.isPropertyAssignment(field)) {
			return assignedPart(field.initializer, value, symbol, checker)
		}

		return
	}
}

/**
 * Отделяет вложенную цель присваивания от её значения по
 * умолчанию, сохраняя неопределённость при неполных данных.
 */
const assignedPart = (
	target: ts.Expression,
	value: ts.Expression | undefined,
	symbol: ts.Symbol,
	checker: ts.TypeChecker,
): ts.Expression | undefined => {
	const pattern = unwrap(target)
	const optional = ts.isBinaryExpression(pattern) && pattern.operatorToken.kind === ts.SyntaxKind.EqualsToken
	const assigned = withDefault(value, optional ? pattern.right : undefined, checker)

	return assigned ? assignedValue(optional ? pattern.left : pattern, assigned, symbol, checker) : undefined
}
