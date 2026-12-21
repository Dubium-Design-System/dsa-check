import ts from "typescript"
import { isPackageComment } from "./documentation.js"
import { nameOf, outerExpression, unwrap, stringKey } from "./ast.js"
import type { IContext } from "./core.js"
import { importedReactName } from "./wrappers.js"

type TImplementation =
	| ts.FunctionDeclaration
	| ts.FunctionExpression
	| ts.ArrowFunction
	| ts.MethodDeclaration
	| ts.ConstructorDeclaration
	| ts.GetAccessorDeclaration
	| ts.SetAccessorDeclaration

interface IDocumentTarget {
	declaration: ts.Node
	anchor: ts.Node
	inline?: boolean
}

/**
 * Ищет объявление, которому принадлежит колбэк React, включая цепочку обёрток с псевдонимами.
 * Для обычного вызова документация его результата не заменяет описание переданного колбэка.
 */
const enclosingExpression = (node: ts.ArrowFunction | ts.FunctionExpression, context: IContext) => {
	let current = outerExpression(node)

	while (ts.isCallExpression(current.parent)) {
		const call = current.parent
		const callee = unwrap(call.expression)
		const imported = importedReactName(callee, context.checker)
		const name = imported ?? nameOf(callee)
		const wrapper =
			call.arguments[0] === current && ["observer", "memo", "forwardRef", "useCallback"].includes(name)

		if (!wrapper) {
			break
		}

		current = outerExpression(call)
	}

	return current
}

/**
 * Выбирает место комментария и короткий фрагмент для подсветки.
 * У объявления нескольких переменных общий комментарий относится только к первой.
 */
const documentTarget = (node: TImplementation, context: IContext): IDocumentTarget => {
	const expression = ts.isArrowFunction(node) || ts.isFunctionExpression(node)
	const anchor =
		node.name ?? (ts.isArrowFunction(node) ? node.equalsGreaterThanToken : (node.getFirstToken() ?? node))

	if (!expression) {
		return { declaration: node, anchor }
	}

	const current = enclosingExpression(node, context)
	const parent = current.parent

	if (ts.isVariableDeclaration(parent)) {
		const list = parent.parent
		const first =
			ts.isVariableDeclarationList(list) &&
			list.declarations[0] === parent &&
			ts.isVariableStatement(list.parent)

		return { declaration: first ? list.parent : parent, anchor: parent.name }
	}

	const property =
		ts.isPropertyAssignment(parent) ||
		ts.isPropertyDeclaration(parent) ||
		ts.isParameter(parent) ||
		ts.isBindingElement(parent)

	if (property) {
		return { declaration: parent, anchor: parent.name }
	}

	if (ts.isExportAssignment(parent)) {
		return { declaration: parent, anchor }
	}

	const assignment =
		ts.isBinaryExpression(parent) &&
		parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
		parent.right === current

	if (assignment) {
		const declaration = ts.isExpressionStatement(parent.parent) ? parent.parent : parent

		return { declaration, anchor: parent.left }
	}

	let argumentValue = current

	while (ts.isConditionalExpression(argumentValue.parent)) {
		if (argumentValue === argumentValue.parent.condition) {
			break
		}
		argumentValue = outerExpression(argumentValue.parent)
	}

	const caller = argumentValue.parent
	const argument =
		(ts.isCallExpression(caller) || ts.isNewExpression(caller)) && caller.arguments?.includes(argumentValue)
	const callback =
		argument || ts.isJsxExpression(parent) || ts.isReturnStatement(parent) || ts.isArrowFunction(parent)
	const inline = !node.name && !!callback

	return { declaration: node, anchor, inline }
}

/**
 * Проверяет, запускается ли действие только при выполнении условия слева от логического оператора.
 */
const conditionalAction = (value: ts.Expression) => {
	const right = unwrap(value)
	const write =
		ts.isBinaryExpression(right) &&
		right.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
		right.operatorToken.kind <= ts.SyntaxKind.LastAssignment
	const update =
		(ts.isPostfixUnaryExpression(right) || ts.isPrefixUnaryExpression(right)) &&
		(right.operator === ts.SyntaxKind.PlusPlusToken || right.operator === ts.SyntaxKind.MinusMinusToken)
	const action =
		write || update || ts.isDeleteExpression(right) || ts.isCallExpression(right) || ts.isNewExpression(right)

	return action
}

/**
 * Различает обработку промиса и синхронный метод с тем же
 * именем. При неизвестном типе сохраняет проверку по имени.
 */
const handlesPromise = (call: ts.CallExpression, checker?: ts.TypeChecker) => {
	const target = unwrap(call.expression)
	const access = ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)

	if (!access) {
		return false
	}

	const key = ts.isElementAccessExpression(target)
		? stringKey(target.argumentExpression, checker)
		: nameOf(target)
	const handler = key && ["then", "catch", "finally"].includes(key)

	if (!handler) {
		return false
	}

	if (!checker) {
		return true
	}

	const receiver = checker.getTypeAtLocation(target.expression).getNonNullableType()
	const unknown = receiver.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)

	if (unknown) {
		return true
	}

	const then = receiver.getProperty("then")

	if (!then) {
		return false
	}

	const type = checker.getTypeOfSymbolAtLocation(then, target.expression)
	const callbackParameter = type.getCallSignatures().some((signature) => {
		return signature.parameters.length > 0
	})
	const promise = callbackParameter && checker.getAwaitedType(receiver) !== receiver

	return promise
}

/**
 * Выявляет ветвления и дополнительные действия внутри одного выражения.
 * Вложенная функция проверяется отдельно при обходе её собственного тела.
 */
const hasControlFlow = (node: ts.Node, checker?: ts.TypeChecker): boolean => {
	if (ts.isFunctionLike(node)) {
		return false
	}

	const sequence = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken
	const conditionalCall =
		ts.isBinaryExpression(node) &&
		[
			ts.SyntaxKind.AmpersandAmpersandToken,
			ts.SyntaxKind.BarBarToken,
			ts.SyntaxKind.QuestionQuestionToken,
		].includes(node.operatorToken.kind) &&
		conditionalAction(node.right)
	const promiseChain = ts.isCallExpression(node) && handlesPromise(node, checker)
	const complex =
		conditionalCall ||
		sequence ||
		promiseChain ||
		ts.isConditionalExpression(node) ||
		ts.isAwaitExpression(node) ||
		ts.isYieldExpression(node)

	if (complex) {
		return true
	}

	return !!ts.forEachChild(node, (child) => {
		return hasControlFlow(child, checker)
	})
}

/**
 * Разрешает встроенный анонимный колбэк с одним действием, возвратом или выбросом ошибки.
 */
const simpleCallback = (body: ts.ConciseBody, checker?: ts.TypeChecker) => {
	if (!ts.isBlock(body)) {
		return !hasControlFlow(body, checker)
	}

	if (!body.statements.length) {
		return true
	}

	const statement = body.statements[0]
	const single =
		body.statements.length === 1 &&
		(ts.isReturnStatement(statement) || ts.isExpressionStatement(statement) || ts.isThrowStatement(statement))
	const simple = single && !hasControlFlow(statement, checker)

	return simple
}

/**
 * Находит первую сигнатуру группы перегрузок в том же блоке или классе.
 * Объявления других членов и функции с телом прерывают поиск.
 */
const firstOverload = (node: TImplementation): ts.Node | undefined => {
	const overloadable =
		ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)

	if (!overloadable) {
		return
	}

	const owner = node.parent
	const statements = ts.isSourceFile(owner) || ts.isBlock(owner) || ts.isModuleBlock(owner)
	const siblings: readonly ts.Node[] = statements ? owner.statements : ts.isClassLike(owner) ? owner.members : []
	let first: ts.Node | undefined

	for (let index = siblings.indexOf(node) - 1; index >= 0; index--) {
		const prior = siblings[index]
		const signature =
			prior.kind === node.kind &&
			(ts.isFunctionDeclaration(prior) ||
				ts.isMethodDeclaration(prior) ||
				ts.isConstructorDeclaration(prior)) &&
			!prior.body &&
			prior.name?.getText() === node.name?.getText()

		if (!signature) {
			break
		}
		first = prior
	}

	return first
}

/**
 * Проверяет наличие краткого описания прямо перед объявлением.
 * Отдельные теги параметров без описания функции не объясняют её назначение.
 */
const descriptionAt = (node: ts.Node, source: ts.SourceFile) => {
	const ranges = ts.getLeadingCommentRanges(source.text, node.pos) ?? []
	const range = ranges.at(-1)

	if (!range) {
		return false
	}

	const raw = source.text.slice(range.pos, range.end)
	const unrelated = !/^\/\*\*(?!\*)/.test(raw) || isPackageComment(raw)

	if (unrelated) {
		return false
	}

	const summary = raw
		.slice(3, -2)
		.replace(/^\s*\*\s?/gm, "")
		.trim()
	const inlineInheritance = /^\{@inheritDoc\s+[^}]+\}/.test(summary)
	const described = inlineInheritance || (!summary.startsWith("@") && /[\p{L}\p{N}]/u.test(summary))

	return described
}

/**
 * Проверяет обязательный TSDoc у реализаций TypeScript. Отдельные правила
 * проверяют многострочное оформление и синтаксис уже существующих комментариев.
 */
export const inspectFunctionDocs = (node: ts.Node, context: IContext) => {
	const implementation =
		ts.isFunctionDeclaration(node) ||
		ts.isFunctionExpression(node) ||
		ts.isArrowFunction(node) ||
		ts.isMethodDeclaration(node) ||
		ts.isConstructorDeclaration(node) ||
		ts.isGetAccessorDeclaration(node) ||
		ts.isSetAccessorDeclaration(node)
	const skip = !implementation || !node.body

	if (skip) {
		return
	}

	const target = documentTarget(node, context)

	if (target.inline) {
		if (simpleCallback(node.body, context.checker)) {
			return
		}

		context.report(
			"DSA-TSDOC-003",
			target.anchor,
			"Вынесите сложный анонимный колбэк в именованную функцию и опишите её через TSDoc. Сохраните захваченные значения и порядок выполнения.",
			undefined,
			{ reason: "complex-inline-callback", confidence: "medium" },
		)

		return
	}

	if (descriptionAt(target.declaration, context.source)) {
		return
	}

	const overload = firstOverload(node)
	const documented = overload && descriptionAt(overload, context.source)

	if (documented) {
		return
	}

	context.report(
		"DSA-TSDOC-003",
		target.anchor,
		"Добавьте многострочный TSDoc перед объявлением. Объясните по-русски действие функции и её назначение по правилам texttodoc.",
		undefined,
		{ reason: "missing-function-doc" },
	)
}
