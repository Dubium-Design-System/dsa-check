import ts from "typescript"
import { unwrap } from "./ast.js"

type TExit = "next" | "value" | "empty" | "throw" | "break" | "continue" | ts.BreakStatement | ts.ContinueStatement

type TPaths = Set<TExit>

/**
 * Проверяет, покрывают ли ветви switch все известные литеральные варианты типа при отсутствии default.
 */
const exhaustive = (statement: ts.SwitchStatement, checker?: ts.TypeChecker) => {
	if (!checker) {
		return false
	}

	const type = checker.getTypeAtLocation(statement.expression)
	const alternatives = type.isUnion() ? type.types : [type]
	const cases = new Set(
		statement.caseBlock.clauses.filter(ts.isCaseClause).map((clause) => {
			return checker.getTypeAtLocation(clause.expression)
		}),
	)

	/**
	 * Проверяет, есть ли отдельная ветвь для этого литерального варианта.
	 */
	const isCovered = (item: ts.Type) => {
		const literal =
			item.isLiteral() ||
			!!(item.flags & (ts.TypeFlags.BooleanLiteral | ts.TypeFlags.Undefined | ts.TypeFlags.Null))

		/**
		 * Сопоставляет тип варианта с типом case по ссылке или по значению литерала.
		 */
		const matchesCase = (candidate: ts.Type) => {
			const matches =
				candidate === item || (candidate.isLiteral() && item.isLiteral() && candidate.value === item.value)

			return matches
		}

		const covered = literal && [...cases].some(matchesCase)

		return covered
	}

	return alternatives.every(isCovered)
}

/**
 * Сопоставляет противоположные проверки одного локального значения без повторных вызовов или чтений свойств.
 */
const oppositeGuards = (first: ts.Statement, second: ts.Statement, checker: ts.TypeChecker) => {
	const simple =
		ts.isIfStatement(first) && !first.elseStatement && ts.isIfStatement(second) && !second.elseStatement

	if (!simple) {
		return false
	}

	/**
	 * Находит символ проверяемого параметра или локальной переменной и отмечает, отрицается ли условие.
	 */
	const testedBinding = (branch: ts.IfStatement) => {
		const condition = unwrap(branch.expression)
		const negated =
			ts.isPrefixUnaryExpression(condition) && condition.operator === ts.SyntaxKind.ExclamationToken
		const test = negated ? unwrap(condition.operand) : condition

		if (!ts.isIdentifier(test)) {
			return
		}

		const symbol = checker.getSymbolAtLocation(test)
		const binding = symbol?.valueDeclaration
		const local =
			binding &&
			(ts.isParameter(binding) || ts.isVariableDeclaration(binding) || ts.isBindingElement(binding)) &&
			ts.findAncestor(binding, ts.isFunctionLike) === ts.findAncestor(branch, ts.isFunctionLike)

		return local ? { symbol, negated } : undefined
	}

	const before = testedBinding(first)
	const after = testedBinding(second)
	const complementary = !!before && !!after && before.symbol === after.symbol && before.negated !== after.negated

	return complementary
}

/**
 * Объединяет выходы достижимых инструкций. У соседних
 * противоположных проверок учитывает обе ветви, включая пустой возврат.
 */
const sequence = (statements: readonly ts.Statement[], checker?: ts.TypeChecker): TPaths => {
	const paths: TPaths = new Set(["next"])

	for (let index = 0; index < statements.length; index++) {
		if (!paths.delete("next")) {
			break
		}

		const statement = statements[index]
		const next = statements[index + 1]
		const paired =
			checker &&
			next &&
			ts.isIfStatement(statement) &&
			ts.isIfStatement(next) &&
			oppositeGuards(statement, next, checker)

		if (paired) {
			const outcomes = exits(statement.thenStatement, checker)

			if (!outcomes.has("next")) {
				for (const outcome of outcomes) {
					paths.add(outcome)
				}

				for (const outcome of exits(next.thenStatement, checker)) {
					paths.add(outcome)
				}
				index++
				continue
			}
		}

		for (const outcome of exits(statement, checker)) {
			paths.add(outcome)
		}
	}

	return paths
}

/**
 * Собирает пути выхода из switch с учётом переходов между ветвями без break и возможности пропустить все case.
 */
const branches = (statement: ts.SwitchStatement, checker?: ts.TypeChecker): TPaths => {
	const clauses = statement.caseBlock.clauses
	const paths: TPaths = new Set()
	let following: TPaths = new Set(["next"])
	const hasDefault = clauses.some(ts.isDefaultClause)
	const canFallThrough = !hasDefault && !exhaustive(statement, checker)

	if (canFallThrough) {
		paths.add("next")
	}

	for (const clause of [...clauses].reverse()) {
		const outcomes = sequence(clause.statements, checker)

		if (outcomes.delete("next")) {
			for (const outcome of following) {
				outcomes.add(outcome)
			}
		}

		following = outcomes

		for (const outcome of outcomes) {
			paths.add(outcome === "break" ? "next" : outcome)
		}
	}

	return paths
}

/**
 * Проверяет, завершается ли возвратом каждая из двух противоположных ветвей в try и finally.
 */
const complementaryReturns = (statement: ts.TryStatement, checker?: ts.TypeChecker) => {
	const first = statement.tryBlock.statements
	const last = statement.finallyBlock?.statements
	const unsupported = !checker || statement.catchClause || first.length !== 1 || last?.length !== 1

	if (unsupported) {
		return false
	}

	const before = first[0]
	const after = last[0]
	const paired = ts.isIfStatement(before) && ts.isIfStatement(after) && oppositeGuards(before, after, checker)

	if (!paired) {
		return false
	}

	/**
	 * Проверяет, что при выполнении этой ветви все пути возвращают значение.
	 */
	const returnsValue = (branch: ts.IfStatement) => {
		const outcomes = exits(branch.thenStatement, checker)
		const returns = outcomes.size === 1 && outcomes.has("value")

		return returns
	}

	return [before, after].every(returnsValue)
}

/**
 * Преобразует `break` к текущей метке в переход к инструкции после помеченного блока.
 */
const labeledExits = (statement: ts.LabeledStatement, checker?: ts.TypeChecker): TPaths => {
	const outcomes = exits(statement.statement, checker)

	for (const outcome of outcomes) {
		const matches =
			typeof outcome !== "string" &&
			ts.isBreakStatement(outcome) &&
			outcome.label?.text === statement.label.text

		if (matches) {
			outcomes.delete(outcome)
			outcomes.add("next")
		}
	}

	return outcomes
}

/**
 * Объединяет исходы ветвей `if`. При буквальном `true` или `false` учитывает только достижимую ветвь.
 */
const conditionalExits = (statement: ts.IfStatement, checker?: ts.TypeChecker): TPaths => {
	const alternate = statement.elseStatement ? exits(statement.elseStatement, checker) : new Set<TExit>(["next"])

	if (statement.expression.kind === ts.SyntaxKind.FalseKeyword) {
		return alternate
	}

	const consequent = exits(statement.thenStatement, checker)

	if (statement.expression.kind === ts.SyntaxKind.TrueKeyword) {
		return consequent
	}

	return new Set([...consequent, ...alternate])
}

/**
 * Учитывает обработку исключений и выходы из `finally`, которые отменяют прежний результат.
 */
const tryExits = (statement: ts.TryStatement, checker?: ts.TypeChecker): TPaths => {
	if (complementaryReturns(statement, checker)) {
		return new Set(["value"])
	}

	const final = statement.finallyBlock ? exits(statement.finallyBlock, checker) : new Set<TExit>(["next"])

	if (!final.delete("next")) {
		return final
	}

	const outcomes = exits(statement.tryBlock, checker)

	if (statement.catchClause) {
		outcomes.delete("throw")

		for (const outcome of exits(statement.catchClause.block, checker)) {
			outcomes.add(outcome)
		}
	}

	return new Set([...outcomes, ...final])
}

/**
 * Определяет, можно ли продолжить выполнение после цикла. Учитывает пропуск тела, метки и выход по `break`.
 */
const loopExits = (statement: ts.IterationStatement, checker?: ts.TypeChecker): TPaths => {
	const outcomes = exits(statement.statement, checker)

	for (const outcome of outcomes) {
		const jump = typeof outcome !== "string" && ts.isContinueStatement(outcome)

		if (!jump) {
			continue
		}

		for (let owner = statement.parent; ts.isLabeledStatement(owner); owner = owner.parent) {
			if (owner.label.text === outcome.label?.text) {
				outcomes.delete(outcome)
				outcomes.add("continue")
				break
			}
		}
	}

	const repeats = ts.isForStatement(statement)
		? !statement.condition || statement.condition.kind === ts.SyntaxKind.TrueKeyword
		: (ts.isDoStatement(statement) || ts.isWhileStatement(statement)) &&
			statement.expression.kind === ts.SyntaxKind.TrueKeyword
	const canSkip = !repeats && !ts.isDoStatement(statement)
	const advances = outcomes.has("next") || outcomes.has("continue")
	const reachesEnd = outcomes.has("break") || canSkip || (advances && !repeats)
	outcomes.delete("continue")
	outcomes.delete("break")
	outcomes.delete("next")
	if (reachesEnd) {
		outcomes.add("next")
	}

	return outcomes
}

/**
 * Определяет, как может завершиться инструкция. Сохраняет переходы
 * с метками до обработки соответствующей внешней конструкции.
 */
const exits = (statement: ts.Statement, checker?: ts.TypeChecker): TPaths => {
	const callStatement =
		checker && ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)

	if (callStatement) {
		const signature = checker.getResolvedSignature(statement.expression)
		const terminates = signature && checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Never

		if (terminates) {
			return new Set(["throw"])
		}
	}

	if (ts.isReturnStatement(statement)) {
		return new Set([statement.expression ? "value" : "empty"])
	}

	if (ts.isThrowStatement(statement)) {
		return new Set(["throw"])
	}

	if (ts.isBreakStatement(statement)) {
		return new Set<TExit>([statement.label ? statement : "break"])
	}

	if (ts.isContinueStatement(statement)) {
		return new Set<TExit>([statement.label ? statement : "continue"])
	}

	if (ts.isLabeledStatement(statement)) {
		return labeledExits(statement, checker)
	}

	if (ts.isBlock(statement)) {
		return sequence(statement.statements, checker)
	}

	if (ts.isIfStatement(statement)) {
		return conditionalExits(statement, checker)
	}

	if (ts.isSwitchStatement(statement)) {
		return branches(statement, checker)
	}

	if (ts.isTryStatement(statement)) {
		return tryExits(statement, checker)
	}

	if (ts.isIterationStatement(statement, false)) {
		return loopExits(statement, checker)
	}

	return new Set(["next"])
}

/**
 * Ищет путь, на котором блок завершится без значения. Запрашивает сведения о
 * типах только при неоднозначном результате синтаксической проверки.
 */
export const missingReturn = (body: ts.Block, checker?: ts.TypeChecker) => {
	const preliminary = sequence(body.statements)
	const complete = !preliminary.has("next") && !preliminary.has("empty")

	if (complete) {
		return false
	}

	const outcomes = checker ? sequence(body.statements, checker) : preliminary
	const missing = outcomes.has("next") || outcomes.has("empty")

	return missing
}
