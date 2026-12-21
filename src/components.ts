import ts from "typescript"
import { importedReactName } from "./wrappers.js"
import { assignedMarkup, nonRenderable } from "./assignments.js"
import { ancestor, nameOf, unwrap, walk } from "./ast.js"
import type { IContext } from "./core.js"

type TRender = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.ClassDeclaration

export interface IComponent {
	name: string
	declaration: ts.Node
	implementation: TRender
}

/**
 * Раскрывает цепочку локальных констант для проверки возвращаемого значения или
 * displayName. Останавливается на изменяемом или неизвестном выражении.
 */
export const constant = (
	expression: ts.Expression,
	context: IContext,
	seen = new Set<ts.Node>(),
): ts.Expression => {
	const value = unwrap(expression)
	const unresolved = !ts.isIdentifier(value) || seen.has(value)

	if (unresolved) {
		return value
	}

	const declaration = context.checker?.getSymbolAtLocation(value)?.valueDeclaration
	const invalidBinding =
		!declaration ||
		!ts.isVariableDeclaration(declaration) ||
		!declaration.initializer ||
		!(declaration.parent.flags & ts.NodeFlags.Const)

	if (invalidBinding) {
		return value
	}

	seen.add(value)

	return constant(declaration.initializer, context, seen)
}

/**
 * Проверяет принадлежность createElement к React, чтобы
 * отличить создание элемента от вызова одноимённой фабрики.
 */
const createsElement = (value: ts.CallExpression, context: IContext) => {
	const callee = value.expression
	const unrelatedFactory = ts.isPropertyAccessExpression(callee) && callee.name.text !== "createElement"

	if (unrelatedFactory) {
		return false
	}

	const target = ts.isPropertyAccessExpression(callee) ? callee.expression : callee
	const declaration = context.checker?.getSymbolAtLocation(target)?.declarations?.[0]
	const imported = declaration && ancestor(declaration, ts.isImportDeclaration)
	const importBinding =
		imported && ts.isImportDeclaration(imported) && ts.isStringLiteral(imported.moduleSpecifier)

	if (importBinding) {
		if (imported.moduleSpecifier.text !== "react") {
			return false
		}

		if (ts.isImportSpecifier(declaration)) {
			const importedFactory =
				(declaration.propertyName ?? declaration.name).text === "createElement" && ts.isIdentifier(callee)

			return importedFactory
		}

		const namespaceFactory = ts.isPropertyAccessExpression(callee) && callee.name.text === "createElement"

		return namespaceFactory
	}

	const globalFactory = !declaration && callee.getText() === "React.createElement"

	return globalFactory
}

/**
 * Ищет признаки разметки в выражении, в том числе в массивах,
 * условных ветвях и присваиваниях локальной переменной.
 */
export const rendersJsx = (
	expression: ts.Expression,
	context: IContext,
	visited = new Set<ts.Expression>(),
): boolean => {
	const value = constant(expression, context)

	if (visited.has(value)) {
		return false
	}

	visited.add(value)
	const isMarkup = ts.isJsxElement(value) || ts.isJsxSelfClosingElement(value) || ts.isJsxFragment(value)

	if (isMarkup) {
		return true
	}

	const localReference = ts.isIdentifier(value) && context.checker

	if (localReference) {
		return assignedMarkup(value, localReference, (item) => {
			return rendersJsx(item, context, new Set(visited))
		})
	}

	if (ts.isArrayLiteralExpression(value)) {
		if (nonRenderable(value, context.checker)) {
			return false
		}

		return value.elements.some((element) => {
			return rendersJsx(element, context, visited)
		})
	}

	if (ts.isCallExpression(value)) {
		const factory = createsElement(value, context)

		if (factory) {
			return true
		}

		const callback = value.arguments[0] && unwrap(value.arguments[0])
		const mapsList =
			ts.isPropertyAccessExpression(value.expression) &&
			value.expression.name.text === "map" &&
			callback &&
			(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))

		if (!mapsList) {
			return false
		}

		const receiver = unwrap(value.expression.expression)
		const checker = context.checker
		const type = checker?.getTypeAtLocation(receiver).getNonNullableType()
		const list =
			ts.isArrayLiteralExpression(receiver) ||
			(checker && type && (checker.isArrayType(type) || checker.isTupleType(type)))

		if (!list) {
			return false
		}

		return returnsJsx(callback.body, context, visited)
	}

	if (ts.isConditionalExpression(value)) {
		const hasMarkup =
			rendersJsx(value.whenTrue, context, visited) || rendersJsx(value.whenFalse, context, visited)

		return hasMarkup
	}

	if (ts.isBinaryExpression(value)) {
		return rendersJsx(value.right, context, visited)
	}

	return false
}

/**
 * Проверяет, возвращает ли сама функция разметку хотя бы по одному пути.
 */
const returnsJsx = (body: ts.ConciseBody, context: IContext, visited = new Set<ts.Expression>()): boolean => {
	if (!ts.isBlock(body)) {
		return rendersJsx(body, context, visited)
	}

	/**
	 * Ищет возврат разметки в текущем теле, пропуская тела вложенных функций.
	 */
	const search = (child: ts.Node): boolean => {
		if (ts.isFunctionLike(child)) {
			return false
		}

		if (ts.isReturnStatement(child)) {
			const returnsMarkup = !!child.expression && rendersJsx(child.expression, context, new Set(visited))

			return returnsMarkup
		}

		return !!ts.forEachChild(child, search)
	}

	return search(body)
}

/**
 * Восстанавливает имя обёртки или базового класса по импорту. Если
 * привязки нет, учитывает прямое имя и обращения через React.
 */
const reactName = (expression: ts.Expression, context: IContext) => {
	const callee = unwrap(expression)
	const unrelatedMember =
		ts.isPropertyAccessExpression(callee) &&
		!["memo", "forwardRef", "observer", "Component", "PureComponent"].includes(callee.name.text)

	if (unrelatedMember) {
		return ""
	}

	const root = ts.isPropertyAccessExpression(callee) ? callee.expression : callee
	const imported = importedReactName(callee, context.checker)
	const implicitFactory = ts.isIdentifier(callee) || root.getText() === "React"

	return imported ?? (implicitFactory ? nameOf(callee) : "")
}

/**
 * Выбирает вызовы memo, observer и forwardRef для поиска реализации компонента.
 */
export const wrapper = (value: ts.CallExpression, context: IContext) => {
	return ["memo", "observer", "forwardRef"].includes(reactName(value.expression, context))
}

/**
 * Распознаёт явный возврат null как признак пустого представления в файле с JSX.
 */
const returnsNull = (statement: ts.Statement) => {
	const emptyView = ts.isReturnStatement(statement) && statement.expression?.kind === ts.SyntaxKind.NullKeyword

	return emptyView
}

/**
 * Проверяет, используют ли результат вызова только как кортеж.
 * Использование того же символа в JSX сохраняет проверку компонента.
 */
const isTupleFactory = (symbol: ts.Symbol | undefined, context: IContext) => {
	let destructured = false
	let mounted = false

	/**
	 * Отмечает использование результата как кортежа и вызов
	 * компонента в JSX, чтобы отличить фабрику от компонента.
	 */
	const inspectTupleUsage = (current: ts.Node) => {
		const isTag = ts.isJsxSelfClosingElement(current) || ts.isJsxOpeningElement(current)
		const renderedAsTag = isTag && context.checker?.getSymbolAtLocation(current.tagName) === symbol

		if (renderedAsTag) {
			mounted = true
		}

		const tuple =
			ts.isVariableDeclaration(current) &&
			ts.isArrayBindingPattern(current.name) &&
			current.initializer &&
			unwrap(current.initializer)
		const unpackedResult =
			tuple &&
			ts.isCallExpression(tuple) &&
			context.checker?.getSymbolAtLocation(tuple.expression) === symbol

		if (unpackedResult) {
			destructured = true
		}
	}

	walk(context.source, inspectTupleUsage)

	const factory = destructured && !mounted

	return factory
}

/**
 * Распознаёт класс React по базовому классу и сохраняет имя для проверки соседних компонентов.
 */
const readClassComponent = (node: ts.ClassDeclaration, context: IContext): IComponent | undefined => {
	/**
	 * Проверяет наследование от Component или PureComponent с учётом имени импорта.
	 */
	const extendsReactComponent = (clause: ts.HeritageClause) => {
		const extendsReact =
			clause.token === ts.SyntaxKind.ExtendsKeyword &&
			clause.types.some((type) => {
				return ["Component", "PureComponent"].includes(reactName(type.expression, context))
			})

		return extendsReact
	}

	const reactClass = node.heritageClauses?.some(extendsReactComponent)

	if (reactClass) {
		return { name: node.name?.text ?? "default", declaration: node, implementation: node }
	}
}

/**
 * Распознаёт React-компоненты по декларации, типу и достижимой
 * разметке, отделяя используемые как кортежи результаты.
 */
export const readComponent = (node: ts.Node, context: IContext): IComponent | undefined => {
	if (ts.isClassDeclaration(node)) {
		return readClassComponent(node, context)
	}

	let name: string | undefined
	let implementation: Exclude<TRender, ts.ClassDeclaration> | undefined
	let wrapped = false
	const declarationWithBody = ts.isFunctionDeclaration(node) && node.body
	const initialized = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && !!node.initializer
	const eligible = initialized || ts.isExportAssignment(node)

	if (declarationWithBody) {
		name = node.name?.text ?? "DefaultExport"
		implementation = node
	} else if (eligible) {
		const anonymous = ts.isExportAssignment(node)
		name = anonymous ? "DefaultExport" : node.name.getText()
		let value = unwrap(anonymous ? node.expression : node.initializer!)

		/**
		 * Проверяет, можно ли перейти от вызова обёртки к её первому аргументу.
		 */
		const isWrapper = (call: ts.Expression): call is ts.CallExpression => {
			const wrapperCall = ts.isCallExpression(call) && wrapper(call, context) && call.arguments.length > 0

			return wrapperCall
		}

		while (isWrapper(value)) {
			wrapped = true
			value = unwrap(value.arguments[0])
		}

		const candidate = value
		const isRenderFunction = ts.isArrowFunction(candidate) || ts.isFunctionExpression(candidate)

		if (isRenderFunction) {
			implementation = candidate
		}
	}

	if (!implementation?.body) {
		return
	}

	if (!name) {
		return
	}

	const startsUppercase = /^\p{Lu}/u.test(name)

	if (!startsUppercase) {
		return
	}

	const typed =
		ts.isVariableDeclaration(node) &&
		node.type &&
		/\b(FC|FunctionComponent|ComponentType)\b/.test(node.type.getText())

	const nullView = ts.isBlock(implementation.body)
		? implementation.body.statements.some(returnsNull)
		: unwrap(implementation.body).kind === ts.SyntaxKind.NullKeyword
	const result = ts.isBlock(implementation.body)
		? implementation.body.statements.find(ts.isReturnStatement)?.expression
		: implementation.body
	const checker = context.checker
	const returned = result && constant(result, context)
	const assignedArray =
		checker &&
		returned &&
		ts.isIdentifier(returned) &&
		assignedMarkup(returned, checker, (current) => {
			return ts.isArrayLiteralExpression(constant(current, context))
		})
	const arrayResult = returned && (ts.isArrayLiteralExpression(returned) || assignedArray)
	const tupleCandidate =
		arrayResult &&
		!wrapped &&
		!typed &&
		checker &&
		(ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) &&
		node.name

	if (tupleCandidate) {
		const symbol = checker.getSymbolAtLocation(node.name)

		if (isTupleFactory(symbol, context)) {
			return
		}
	}

	const isComponent =
		wrapped ||
		typed ||
		(nullView && node.getSourceFile().languageVariant === ts.LanguageVariant.JSX) ||
		returnsJsx(implementation.body, context)

	if (isComponent) {
		return { name, declaration: node, implementation }
	}
}
