import ts from "typescript"
import { callsAction } from "./effects.js"
import { nameOf } from "./ast.js"
import type { IContext } from "./core.js"

/**
 * Распознаёт вычисление координат или размеров перед записью в DOM.
 */
const geometry = (child: ts.Node): boolean => {
	const reads =
		ts.isPropertyAccessExpression(child) &&
		/^(top|bottom|left|right|height|width|x|y|scrollHeight|scrollWidth|offsetWidth|offsetHeight|clientWidth|clientHeight|getBoundingClientRect|getClientRects)$/.test(
			child.name.text,
		)
	const calculate =
		ts.isCallExpression(child) && /^Math\.(max|min|round|ceil|floor)$/.test(child.expression.getText())
	const measured = reads || calculate

	if (measured) {
		return true
	}

	return !!ts.forEachChild(child, geometry)
}

/**
 * Проверяет прямую запись свойства CSS после измерений. Последующие записи остаются в одном блоке.
 */
const styleWrite = (expression: ts.Expression, previous: ts.Node) => {
	const assignment =
		ts.isVariableStatement(previous) &&
		ts.isBinaryExpression(expression) &&
		expression.operatorToken.kind === ts.SyntaxKind.EqualsToken

	if (!assignment) {
		return false
	}

	const target = expression.left
	const field = ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)

	if (!field) {
		return false
	}

	const style = target.expression
	const input = previous.declarationList.declarations.at(-1)?.initializer
	const writesStyle =
		ts.isPropertyAccessExpression(style) && style.name.text === "style" && !!input && geometry(input)

	return writesStyle
}

/**
 * Сопоставляет измерение с записью через методы DOM, CSS или Object.assign.
 */
const layoutChange = (call: ts.CallExpression, input: ts.Expression, context: IContext) => {
	const target = call.expression

	if (!ts.isPropertyAccessExpression(target)) {
		return false
	}

	const method = target.name.text
	const assign =
		method === "assign" &&
		target.expression.getText() === "Object" &&
		!context.checker?.getSymbolAtLocation(target.expression)?.declarations?.some((item) => {
			return !item.getSourceFile().isDeclarationFile
		})
	const receiver = assign ? call.arguments[0] : target.expression
	const style =
		receiver &&
		ts.isPropertyAccessExpression(receiver) &&
		receiver.name.text === "style" &&
		(assign || method === "setProperty" || method === "removeProperty")
	const dom = style || method === "setAttribute" || method === "removeAttribute"

	if (!dom) {
		return false
	}

	return geometry(input)
}

/**
 * Ищет смену этапа после подготовки значения. Обновление самого
 * подготовленного объекта остаётся частью его инициализации.
 */
const startsAction = (previous: ts.Node, current: ts.Node, collection: boolean, context: IContext) => {
	if (!ts.isExpressionStatement(current)) {
		return false
	}

	if (styleWrite(current.expression, previous)) {
		return true
	}

	if (!ts.isCallExpression(current.expression)) {
		return false
	}

	const call = current.expression
	const verb = nameOf(call.expression)
	const regular = /^(save|dispatch|submit|send|navigate|persist|commit|publish)([A-Z]|$)/.test(verb)

	if (collection) {
		return regular
	}

	if (!ts.isVariableStatement(previous)) {
		return false
	}

	const last = previous.declarationList.declarations.at(-1)
	const input = last?.initializer

	if (!input) {
		return false
	}

	const initializesReceiver =
		ts.isPropertyAccessExpression(call.expression) &&
		call.expression.expression.getText() === last.name.getText()

	if (layoutChange(call, input, context)) {
		return true
	}

	if (initializesReceiver) {
		return false
	}

	if (regular) {
		// Перенос в той же транзакции вычисляет адрес непосредственно перед вставкой.
		const callsMember = ts.isCallExpression(input) && ts.isPropertyAccessExpression(input.expression)
		const sourceCall = callsMember ? input.expression.expression : undefined
		const nestedSource = sourceCall && ts.isPropertyAccessExpression(sourceCall)
		const receiver = nestedSource ? sourceCall.expression : sourceCall

		if (!receiver) {
			return true
		}

		/**
		 * Сравнивает имя аргумента с переменной из предыдущей инструкции.
		 */
		const passesPreparedValue = (item: ts.Expression) => {
			const sameArgument = ts.isIdentifier(item) && item.text === last.name.getText()

			return sameArgument
		}

		/**
		 * Ищет вложенный вызов того же объекта с подготовленным
		 * значением. Такой вызов может продолжать начатую операцию.
		 */
		const usesPrepared = (child: ts.Node): boolean => {
			const continuesOperation =
				ts.isCallExpression(child) &&
				ts.isPropertyAccessExpression(child.expression) &&
				child.expression.expression.getText() === receiver.getText() &&
				child.arguments.some(passesPreparedValue)

			if (continuesOperation) {
				return true
			}

			return !!ts.forEachChild(child, usesPrepared)
		}

		const continued = call.arguments.some(usesPrepared)

		return !continued
	}

	const search =
		ts.isCallExpression(input) &&
		/^(find|findLast|findIndex|findLastIndex|indexOf|filter|reduce)$/.test(nameOf(input.expression))
	const changesSearchResult = search && /^set[A-Z]/.test(verb)

	if (changesSearchResult) {
		return true
	}

	const prepared =
		ts.isConditionalExpression(input) &&
		ts.isCallExpression(input.whenTrue) &&
		ts.isCallExpression(input.whenFalse)
	const launchesCommand = prepared && /^(close|hide|dismiss|run|execute)$/.test(verb)
	const implementation = (prepared || search) && context.checker?.getResolvedSignature(call)?.declaration
	const localAction =
		implementation && "body" in implementation && implementation.body && callsAction(call, context)

	if (localAction) {
		return true
	}

	return launchesCommand
}

/**
 * Распознаёт непосредственный выход из ветви через return или throw.
 */
const exitsBlock = (item: ts.Statement) => {
	const exits = ts.isReturnStatement(item) || ts.isThrowStatement(item)

	return exits
}

/**
 * Распознаёт объявление стрелочной функции с блоком, чтобы разделять соседние обработчики.
 */
const declaresHandler = (item: ts.VariableDeclaration) => {
	const blockHandler =
		item.initializer && ts.isArrowFunction(item.initializer) && ts.isBlock(item.initializer.body)

	return blockHandler
}

/**
 * Распознаёт вызовы хуков эффектов, чтобы отделить их от соседних инструкций.
 */
const isEffect = (statement: ts.Node) => {
	const effect =
		ts.isExpressionStatement(statement) &&
		ts.isCallExpression(statement.expression) &&
		/^use(Layout|Insertion)?Effect$/.test(nameOf(statement.expression.expression))

	return effect
}

/**
 * Проверяет интервал между соседними смысловыми блоками или
 * самостоятельными элементами JSX. Пропускает пустые строки внутри комментариев.
 */
export const spacing = (list: readonly ts.Node[], context: IContext, jsx = false) => {
	const source = context.source

	for (let index = 1; index < list.length; index++) {
		const previous = list[index - 1]
		const current = list[index]
		const early =
			ts.isIfStatement(previous) &&
			ts.isBlock(previous.thenStatement) &&
			previous.thenStatement.statements.some(exitsBlock)

		const beforeReturn =
			ts.isReturnStatement(current) &&
			!!current.expression &&
			(ts.isVariableStatement(previous) || ts.isExpressionStatement(previous))
		const handlers =
			ts.isVariableStatement(current) &&
			ts.isVariableStatement(previous) &&
			[current, previous].every((statement) => {
				return statement.declarationList.declarations.some(declaresHandler)
			})
		const effects = isEffect(current) || isEffect(previous)
		const beforeGuard =
			ts.isVariableStatement(previous) &&
			ts.isIfStatement(current) &&
			ts.isBlock(current.thenStatement) &&
			current.thenStatement.statements.some(exitsBlock)

		const preparesCollection =
			ts.isExpressionStatement(previous) &&
			ts.isCallExpression(previous.expression) &&
			nameOf(previous.expression.expression) === "forEach"
		const action = startsAction(previous, current, preparesCollection, context)
		const moduleDeclaration = ts.isSourceFile(current.parent) && !action

		if (moduleDeclaration) {
			continue
		}

		const relatedStatements =
			!jsx && !early && !beforeReturn && !handlers && !effects && !beforeGuard && !action

		if (relatedStatements) {
			continue
		}

		const gap = source.text.slice(previous.end, current.getStart())
		const plain = gap.replace(/\/\*[\s\S]*?\*\//g, "#").replace(/\/\/[^\n]*/g, "#")
		const blankLines = plain
			.split("\n")
			.slice(1, -1)
			.filter((line) => {
				return !line.trim()
			}).length
		const expectedSpacing = blankLines === 1 || (!jsx && !gap.includes("\n"))

		if (expectedSpacing) {
			continue
		}
		// Добавляем только перевод строки в уже существующий межстрочный промежуток.
		const newline = /^[\t ]*(\r?\n)[\t ]*$/.exec(gap)?.[1]
		const canInsert = beforeReturn && !jsx && newline
		const edit = canInsert
			? { start: previous.end, end: current.getStart(), before: newline, after: "" }
			: undefined

		context.report(
			jsx ? "DSA-REACT-008" : "DSA-STYLE-009",
			current,
			jsx
				? "Отделите соседние самостоятельные элементы JSX одной пустой строкой."
				: "Проверьте границу смысловых блоков. Между самостоятельными блоками нужна одна пустая строка.",
			edit,
			{
				reason: jsx
					? "jsx-siblings"
					: effects
						? "effect-group"
						: beforeGuard
							? "before-guard"
							: action
								? "before-action"
								: early
									? "after-guard"
									: handlers
										? "separate-handlers"
										: "before-return",
			},
		)
	}
}
