import ts from "typescript"
import { unwrap } from "./ast.js"
import { targetsSymbol, assignedValue } from "./destructuring.js"

/**
 * Находит функции, классы и литералы объектов, которые исключают использование результата как разметки.
 * Массив элементов интерфейса может содержать строки, числа и пустые значения.
 */
export const nonRenderable = (
	value: ts.Expression,
	checker: ts.TypeChecker | undefined,
	seen = new Set<ts.Node>(),
): boolean => {
	const item = unwrap(value)

	if (seen.has(item)) {
		return false
	}

	seen.add(item)
	const technicalValue =
		ts.isFunctionExpression(item) ||
		ts.isArrowFunction(item) ||
		ts.isObjectLiteralExpression(item) ||
		ts.isClassExpression(item)

	if (technicalValue) {
		return true
	}

	if (ts.isArrayLiteralExpression(item)) {
		return item.elements.some((child) => {
			return nonRenderable(child, checker, seen)
		})
	}

	if (ts.isSpreadElement(item)) {
		return nonRenderable(item.expression, checker, seen)
	}

	if (ts.isConditionalExpression(item)) {
		const mixedBranch =
			nonRenderable(item.whenTrue, checker, seen) || nonRenderable(item.whenFalse, checker, seen)

		return mixedBranch
	}

	const checkBinding =
		checker && (ts.isIdentifier(item) || ts.isPropertyAccessExpression(item) || ts.isCallExpression(item))

	if (checkBinding) {
		const declaration = checker.getSymbolAtLocation(item)?.valueDeclaration
		const assignedObject =
			declaration &&
			ts.isVariableDeclaration(declaration) &&
			declaration.initializer &&
			nonRenderable(declaration.initializer, checker, seen)

		if (assignedObject) {
			return true
		}

		return checker.getTypeAtLocation(item).getCallSignatures().length > 0
	}

	return false
}

/**
 * Создаёт проверку записей в одну переменную внутри блока. Вызовы могут менять её через замыкания.
 */
const trackWrites = (block: ts.Block, symbol: ts.Symbol, checker: ts.TypeChecker) => {
	const visited = new Set<ts.Node>()

	/**
	 * Проверяет, записывает ли выражение значение в переменную текущей функции.
	 */
	const targets = (expression: ts.Expression) => {
		return targetsSymbol(expression, symbol, checker)
	}

	/**
	 * Ограничивает поиск функций текущим блоком и останавливает рекурсию при повторном входе в то же тело.
	 */
	const writesInBody = (callable: ts.SignatureDeclaration | ts.JSDocSignature) => {
		const local =
			callable.getSourceFile() === block.getSourceFile() &&
			callable.pos >= block.pos &&
			callable.end <= block.end
		const body = local && "body" in callable && callable.body
		const unavailable = !body || visited.has(body)

		if (unavailable) {
			return false
		}

		visited.add(body)
		const changed = writes(body)
		visited.delete(body)

		return changed
	}

	/**
	 * Выявляет изменения переменной в инструкциях и вызванных локальных функциях.
	 */
	const writes = (node: ts.Node): boolean => {
		if (ts.isFunctionLike(node)) {
			return false
		}

		const assignment =
			ts.isBinaryExpression(node) &&
			node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
			node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
			targets(node.left)
		const iteration =
			(ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
			!ts.isVariableDeclarationList(node.initializer) &&
			targets(node.initializer)
		const update =
			(ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
			(node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
			targets(node.operand)
		const mutation = assignment || iteration || update

		if (mutation) {
			return true
		}

		if (ts.isCallExpression(node)) {
			for (const argument of node.arguments) {
				const candidate = unwrap(argument)
				const declaration = ts.isIdentifier(candidate)
					? checker.getSymbolAtLocation(candidate)?.valueDeclaration
					: undefined
				const variable = declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
				const callable = variable ? unwrap(variable) : (declaration ?? candidate)
				const callback =
					ts.isArrowFunction(callable) ||
					ts.isFunctionExpression(callable) ||
					ts.isFunctionDeclaration(callable)

				const changesFromCallback = callback && writesInBody(callable)

				if (changesFromCallback) {
					return true
				}
			}

			const called = checker.getResolvedSignature(node)?.declaration
			const changesFromCall = called && writesInBody(called)

			if (changesFromCall) {
				return true
			}
		}

		return !!ts.forEachChild(node, writes)
	}

	return { targets, writes }
}

/**
 * Значение `true` подтверждает разметку, `false` означает, что подтверждения нет.
 * Значение `undefined` исключает ветвь, которая завершилась до чтения переменной.
 */
type TMarkupState = boolean | undefined

type TEvaluateStatement = (statement: ts.Statement, markup: boolean) => TMarkupState

interface IBranchAnalysis {
	within: (branch: ts.Node) => boolean
	writes: (node: ts.Node) => boolean
	evaluate: TEvaluateStatement
}

/**
 * Применяет записи по порядку до выхода из текущего пути выполнения.
 */
const statementsBefore = (
	statements: readonly ts.Statement[],
	markup: boolean,
	evaluate: TEvaluateStatement,
): TMarkupState => {
	let state: TMarkupState = markup

	for (const child of statements) {
		if (state === undefined) {
			break
		}
		state = evaluate(child, state)
	}

	return state
}

/**
 * Разбирает пути if с учётом точки чтения и ранних выходов.
 * Для двух достижимых ветвей требует разметку в каждой.
 */
const evaluateCondition = (
	statement: ts.IfStatement,
	markup: boolean,
	analysis: IBranchAnalysis,
): TMarkupState => {
	const { evaluate, within, writes } = analysis

	const initial = markup && !writes(statement.expression)
	const takesThen = within(statement.thenStatement) || statement.expression.kind === ts.SyntaxKind.TrueKeyword

	if (takesThen) {
		return evaluate(statement.thenStatement, initial)
	}

	const otherwise = statement.elseStatement ? evaluate(statement.elseStatement, initial) : initial
	const takesElse =
		(statement.elseStatement && within(statement.elseStatement)) ||
		statement.expression.kind === ts.SyntaxKind.FalseKeyword

	if (takesElse) {
		return otherwise
	}

	const whenTrue = evaluate(statement.thenStatement, initial)

	if (whenTrue === undefined) {
		return otherwise
	}

	return otherwise === undefined ? whenTrue : whenTrue && otherwise
}

/**
 * Учитывает возможные записи на пути к чтению переменной внутри try, catch или finally.
 */
const evaluateTry = (statement: ts.TryStatement, markup: boolean, analysis: IBranchAnalysis): TMarkupState => {
	const { evaluate, within, writes } = analysis

	if (within(statement.tryBlock)) {
		return evaluate(statement.tryBlock, markup)
	}

	const catchBody = statement.catchClause?.block
	const entersCatch = catchBody && within(catchBody)
	const original = markup && !writes(statement.tryBlock)

	if (entersCatch) {
		return evaluate(catchBody, original)
	}

	const beforeFinally = original && (!catchBody || !writes(catchBody))

	return statement.finallyBlock ? evaluate(statement.finallyBlock, beforeFinally) : beforeFinally
}

/**
 * Прослеживает путь до чтения переменной внутри составной
 * инструкции. При возможной записи требует нового подтверждения JSX.
 */
const evaluateContainingStatement = (
	statement: ts.Statement,
	markup: boolean,
	analysis: IBranchAnalysis,
): TMarkupState => {
	const { evaluate, within, writes } = analysis

	if (ts.isTryStatement(statement)) {
		return evaluateTry(statement, markup, analysis)
	}

	if (ts.isSwitchStatement(statement)) {
		let initial = markup && !writes(statement.expression)

		for (const clause of statement.caseBlock.clauses) {
			if (within(clause)) {
				return statementsBefore(clause.statements, initial, evaluate)
			}

			initial = initial && !writes(clause)
		}
	}

	if (ts.isIterationStatement(statement, false)) {
		const beforeIteration = markup && !writes(statement)

		return evaluate(statement.statement, beforeIteration)
	}

	if (ts.isLabeledStatement(statement)) {
		return evaluate(statement.statement, markup)
	}

	const preserved = markup && !writes(statement)

	return preserved
}

/**
 * Проверяет, содержит ли локальная переменная `let` разметку на всех путях, ведущих к её чтению.
 * Если значение могло измениться, подтвердить JSX можно только после нового присваивания.
 */
export const assignedMarkup = (
	value: ts.Identifier,
	checker: ts.TypeChecker,
	render: (expression: ts.Expression) => boolean,
) => {
	const symbol = checker.getSymbolAtLocation(value)
	const declaration = symbol?.valueDeclaration
	const notMutable =
		!declaration || !ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Let)

	if (notMutable) {
		return false
	}

	const block = declaration.parent.parent.parent
	const differentScope =
		!ts.isBlock(block) ||
		ts.findAncestor(value, ts.isFunctionLike) !== ts.findAncestor(declaration, ts.isFunctionLike)

	if (differentScope) {
		return false
	}

	const { targets, writes } = trackWrites(block, symbol, checker)

	/**
	 * Определяет ветвь или блок, в котором читается возвращаемая переменная.
	 */
	const within = (branch: ts.Node) => {
		const contains = branch.pos <= value.pos && branch.end >= value.end

		return contains
	}

	/**
	 * Объединяет состояния достижимых ветвей до точки чтения переменной.
	 */
	const evaluate: TEvaluateStatement = (statement, markup) => {
		if (statement.getStart() >= value.getStart()) {
			return markup
		}

		if (ts.isBlock(statement)) {
			return statementsBefore(statement.statements, markup, evaluate)
		}

		if (ts.isIfStatement(statement)) {
			return evaluateCondition(statement, markup, analysis)
		}

		if (within(statement)) {
			return evaluateContainingStatement(statement, markup, analysis)
		}

		const terminates = ts.isReturnStatement(statement) || ts.isThrowStatement(statement)

		if (terminates) {
			return
		}

		if (statement === declaration.parent.parent) {
			const initialized = !!declaration.initializer && render(declaration.initializer)

			return initialized
		}

		if (ts.isExpressionStatement(statement)) {
			const expression = unwrap(statement.expression)
			const direct =
				ts.isBinaryExpression(expression) &&
				expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
				targets(expression.left)

			if (direct) {
				const assigned = assignedValue(expression.left, expression.right, symbol, checker)

				return assigned ? render(assigned) : false
			}
		}

		const unchanged = markup && !writes(statement)

		return unchanged
	}

	const analysis: IBranchAnalysis = { evaluate, within, writes }

	return evaluate(block, false) === true
}
