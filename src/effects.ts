import ts from "typescript"
import { nameOf, outerExpression, unwrap } from "./ast.js"
import type { IContext } from "./core.js"

const mutators = new Set(["push", "splice", "pop", "shift", "unshift", "clear", "delete"])

/**
 * Проверяет, что локальная ссылка используется только для чтения или
 * обновления её собственных полей и не попадает в замыкание.
 */
const staysLocal = (body: ts.Node, symbol: ts.Symbol, checker: ts.TypeChecker) => {
	/**
	 * Отмечает передачу ссылки, возврат объекта, создание псевдонима и захват вложенной функцией.
	 */
	const escapes = (node: ts.Node): boolean => {
		const same =
			ts.isIdentifier(node) && node.text === symbol.name && checker.getSymbolAtLocation(node) === symbol
		const shorthand =
			ts.isShorthandPropertyAssignment(node) && checker.getShorthandAssignmentValueSymbol(node) === symbol

		if (shorthand) {
			return true
		}

		if (same) {
			const declaration = ts.isVariableDeclaration(node.parent) && node.parent.name === node

			if (declaration) {
				return false
			}

			const captured = ts.findAncestor(node, ts.isFunctionLike) !== body.parent
			const reference = outerExpression(node)
			const member = reference.parent
			const property =
				(ts.isPropertyAccessExpression(member) || ts.isElementAccessExpression(member)) &&
				member.expression === reference
			const unknownUse = captured || !property

			if (unknownUse) {
				return true
			}

			const call = member.parent
			const method = ts.isCallExpression(call) && call.expression === member
			const unknownMethod = method && !mutators.has(nameOf(member))

			return unknownMethod
		}

		return !!ts.forEachChild(node, escapes)
	}

	return !escapes(body)
}

/**
 * Отделяет изменение нового локального объекта от записи в
 * параметр, внешнее состояние или переданную наружу ссылку.
 */
const localMutation = (
	target: ts.Expression,
	body: ts.Node | undefined,
	checker?: ts.TypeChecker,
	arrayMethod = false,
) => {
	const owner = unwrap(target)
	const invalid = !body || !checker || !ts.isIdentifier(owner)

	if (invalid) {
		return false
	}

	const symbol = checker.getSymbolAtLocation(owner)
	const declaration = symbol?.valueDeclaration
	const local =
		symbol &&
		declaration &&
		ts.isVariableDeclaration(declaration) &&
		declaration.initializer &&
		declaration.parent.flags & ts.NodeFlags.Const &&
		declaration.getSourceFile() === body.getSourceFile() &&
		declaration.pos >= body.pos &&
		declaration.end <= body.end

	if (!local) {
		return false
	}

	const initial = unwrap(declaration.initializer)

	/**
	 * Допускает собственные поля объекта без сеттеров и распространения чужих свойств.
	 */
	const plainField = (field: ts.ObjectLiteralElementLike) => {
		const data = ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field)

		return data
	}

	const object = ts.isObjectLiteralExpression(initial) && initial.properties.every(plainField)
	const fresh = (!arrayMethod && object) || ts.isArrayLiteralExpression(initial)
	const privateObject = fresh && staysLocal(body, symbol, checker)

	return privateObject
}

/**
 * Использует тип результата и доступное тело вызова, чтобы отличить действие от вычисления значения.
 */
export const callsAction = (right: ts.CallExpression, context: IContext, depth = 0): boolean => {
	const type = context.checker?.getTypeAtLocation(right)
	const actionResult = type && type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Never)

	if (actionResult) {
		return true
	}

	const declaration = context.checker?.getResolvedSignature(right)?.declaration
	const hasBody = declaration && ts.isFunctionLike(declaration) && "body" in declaration && declaration.body

	/**
	 * Ищет внешние изменения и делегированные действия, ограничивая глубину вложенных вызовов.
	 */
	const invokesAction = (child: ts.Node): boolean => {
		if (ts.isFunctionLike(child)) {
			return false
		}

		const mutation =
			(ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child)) &&
			(child.operator === ts.SyntaxKind.PlusPlusToken || child.operator === ts.SyntaxKind.MinusMinusToken)
		const assignment =
			ts.isBinaryExpression(child) &&
			child.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
			child.operatorToken.kind <= ts.SyntaxKind.LastAssignment
		const effect = ts.isDeleteExpression(child) || mutation || assignment

		if (effect) {
			const target = ts.isDeleteExpression(child)
				? child.expression
				: ts.isBinaryExpression(child)
					? child.left
					: child.operand
			const declared =
				ts.isIdentifier(target) && context.checker?.getSymbolAtLocation(target)?.valueDeclaration
			const nonLocal =
				!declared ||
				!hasBody ||
				declared.getSourceFile() !== hasBody.getSourceFile() ||
				declared.pos < hasBody.pos ||
				declared.end > hasBody.end

			const property =
				(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
				localMutation(target.expression, hasBody || undefined, context.checker)
			const externalWrite = nonLocal && !property

			if (externalWrite) {
				return true
			}
		}

		if (ts.isCallExpression(child)) {
			const callee = child.expression
			const verb = nameOf(callee)
			const localMethod =
				mutators.has(verb) &&
				(ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
				localMutation(callee.expression, hasBody || undefined, context.checker, true)
			const effectful =
				!localMethod &&
				(verb === "dispatch" ||
					mutators.has(verb) ||
					(depth < 4 && callsAction(child, context, depth + 1)))

			if (effectful) {
				return true
			}
		}

		return !!ts.forEachChild(child, invokesAction)
	}

	const forwardsDispatch = hasBody && invokesAction(hasBody)

	/**
	 * Проверяет передачу dispatch после состояния в сигнатуре внешней команды.
	 */
	const forwardsCommand = (argument: ts.Expression, index: number) => {
		const parameter = declaration?.parameters[index]
		const dispatchParameter =
			ts.isIdentifier(argument) &&
			argument.text === "dispatch" &&
			parameter?.name.getText() === "dispatch" &&
			index > 0 &&
			declaration?.parameters[0].name.getText() === "state"

		return dispatchParameter
	}

	const signatureDispatch = right.arguments.some(forwardsCommand)
	const unresolvedCommand =
		!declaration &&
		right.arguments.length >= 2 &&
		right.arguments[1].getText() === "dispatch" &&
		right.arguments[0].getText() === "state"
	const isAction = !!(forwardsDispatch || (!hasBody && signatureDispatch) || unresolvedCommand)

	return isAction
}
