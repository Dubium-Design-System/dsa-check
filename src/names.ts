import ts from "typescript"
import { ancestor, nameOf } from "./ast.js"
import type { IContext } from "./core.js"
import { eventParameter } from "./event-names.js"

const abbreviations = new Map(
	Object.entries({
		usr: "user",
		addr: "address",
		qty: "quantity",
		it: "item",
		bg: "backgroundColor",
		fg: "foregroundColor",
		rel: "relativeMatch",
		wd: "weekdayIndex",
		prep: "preposition",
		doc: "document",
		el: "element",
		idx: "index",
		evt: "event",
		btn: "button",
		ctx: "context",
		fn: "handler",
		prev: "previous",
		pos: "position",
		arr: "array",
		val: "value",
		arg: "argument",
		args: "argumentsList",
		cb: "callback",
		err: "error",
		res: "response",
		req: "request",
		str: "text",
		obj: "object",
		num: "numberValue",
		tmp: "temporaryValue",
		rect: "bounds",
		acc: "accumulator",
		msg: "message",
		dir: "direction",
		opts: "options",
		len: "length",
		cmd: "command",
		cols: "columns",
		col: "column",
		attrs: "attributes",
		attr: "attribute",
		tr: "transaction",
		sel: "selection",
		img: "image",
		ev: "event",
		txt: "text",
		desc: "description",
		cfg: "configuration",
		buf: "buffer",
		dest: "destination",
		nav: "navigation",
		util: "utility",
		seq: "sequence",
		fmt: "format",
		param: "parameter",
	}),
)

/**
 * Проверяет, допустимы ли имена x и y для геометрических координат с учётом источника и назначения значений.
 */
const isCoordinate = (node: ts.Identifier, context: IContext) => {
	const unrelatedCoordinate = !["x", "y"].includes(node.text)

	if (unrelatedCoordinate) {
		return false
	}

	const symbol = context.checker?.getSymbolAtLocation(node)
	const geometric = symbol && context.coordinates?.has(symbol)

	if (geometric) {
		return true
	}

	const declaration = node.parent

	if (ts.isBindingElement(declaration)) {
		const original = declaration.propertyName?.getText() ?? node.text

		const source = declaration.parent.parent
		const origin = ts.isVariableDeclaration(source) ? source.initializer?.getText() : source.getText()
		const coordinate =
			/^(?:client|page|screen|offset|movement)[XY]$/.test(original) ||
			(/^[xy]$/.test(original) &&
				/point|pointer|position|coord|mouse|bounds|rect|event|cursor|offset|vector/i.test(origin ?? ""))

		return coordinate
	}

	if (ts.isParameter(declaration)) {
		const owner = declaration.parent
		const arrayCallback =
			ts.isArrowFunction(owner) &&
			ts.isCallExpression(owner.parent) &&
			["map", "filter", "find", "some", "every", "reduce", "forEach", "sort", "findIndex"].includes(
				nameOf(owner.parent.expression),
			)

		if (arrayCallback) {
			return false
		}

		/**
		 * Проверяет наличие второго параметра пары координат в той же сигнатуре.
		 */
		const isOtherAxis = (parameter: ts.ParameterDeclaration) => {
			return parameter.name.getText() === (node.text === "x" ? "y" : "x")
		}

		const pair = owner.parameters.some(isOtherAxis)

		const binding = ancestor(owner, ts.isVariableDeclaration, ts.isFunctionLike)
		const namedBinding = binding && ts.isVariableDeclaration(binding)
		const propertyOwner = ts.isPropertySignature(owner.parent) || ts.isPropertyAssignment(owner.parent)

		const property = propertyOwner ? owner.parent.name.getText() : ""
		const identifier = owner.name?.getText() ?? (namedBinding ? binding.name.getText() : property)
		const positionRelated = /point|coord|pointer|position|mouse|locate|pixel|offset|showAt/i.test(identifier)
		const type = declaration.type?.getText()
		const incompatibleType = type && !/^(number|number \| undefined)$/.test(type)

		if (incompatibleType) {
			return false
		}

		const numericPair =
			pair &&
			owner.parameters
				.filter((parameter) => {
					return ["x", "y"].includes(parameter.name.getText())
				})
				.every((parameter) => {
					return parameter.type?.getText() === "number"
				})
		const geometry =
			/\b(?:left|right|top|bottom|width|height|clientX|clientY|getClientRects|getBoundingClientRect|elementFromPoint)\b/.test(
				owner.getText(),
			)
		const coordinateUsage =
			positionRelated ||
			(numericPair && (geometry || /^(move|draw|translate|hitTest|resize|drag|scroll)/i.test(identifier)))

		return coordinateUsage
	}

	if (ts.isVariableDeclaration(declaration)) {
		const expression = declaration.initializer?.getText() ?? ""

		return /(?:\b(?:left|top|right|bottom|x|y)\b|\b(?:offset(?:Left|Top)|(?:offset|client|screen|page)[XY])\b|\b(?:pointer|width|height|offset)\b)/i.test(
			expression,
		)
	}

	return false
}

/**
 * Распознаёт дополнение существующего интерфейса библиотеки.
 * Переименование такого объявления разорвало бы слияние типов.
 */
const extendsExternalType = (node: ts.Node, context: IContext) => {
	if (!ts.isInterfaceDeclaration(node)) {
		return false
	}

	const symbol = context.checker?.getSymbolAtLocation(node.name)
	const external = symbol?.declarations?.some((declaration) => {
		return declaration.getSourceFile().isDeclarationFile
	})

	return !!external
}

/**
 * Проверяет начало имени типа. При дополнении интерфейса библиотеки сохраняет исходное имя.
 */
const inspectTypePrefix = (node: ts.Node, context: IContext) => {
	const isType = ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)
	const skipPrefix = !isType || extendsExternalType(node, context)

	if (skipPrefix) {
		return
	}

	const prefix = ts.isInterfaceDeclaration(node) ? "I" : ts.isTypeAliasDeclaration(node) ? "T" : "E"
	const validPrefix = new RegExp("^" + prefix + "[A-Z]").test(node.name.text)

	if (!validPrefix) {
		context.report(
			"DSA-DATA-001",
			node.name,
			"Имя " + node.name.text + " должно начинаться с " + prefix + " и прописной буквы.",
		)
	}
}

/**
 * Проверяет имя параметра события. Если уже предложено имя `event`, остальные подсказки по имени не нужны.
 */
const reportEventName = (node: ts.Identifier, declaration: ts.ParameterDeclaration, context: IContext) => {
	const { checker, report, events } = context
	const name = node.text
	const parameterOwner = declaration.parent
	const assignedHandler =
		ts.isVariableDeclaration(parameterOwner.parent) || ts.isPropertyAssignment(parameterOwner.parent)

	const binding = assignedHandler ? parameterOwner.parent.name : parameterOwner.name
	const handler = binding && checker?.getSymbolAtLocation(binding)
	const linked = handler && events.has(handler) && parameterOwner.parameters[0] === declaration
	const renameEvent = name !== "event" && eventParameter(declaration, context, !!linked)

	if (!renameEvent) {
		return false
	}

	const guessed =
		!linked &&
		!declaration.type &&
		ts.isVariableDeclaration(parameterOwner.parent) &&
		!parameterOwner.parent.type

	if (guessed) {
		report(
			"DSA-STYLE-003",
			node,
			"Проверьте контракт обработчика. Если " + name + " содержит событие, назовите параметр event.",
			undefined,
			{ reason: "possible-event", severity: "warning", confidence: "medium" },
		)

		return true
	}

	report("DSA-STYLE-003", node, "Переименуйте параметр " + name + " в event.", undefined, {
		reason: linked ? "jsx-handler" : "event-parameter",
	})

	return true
}

/**
 * Ищет первое сокращение в имени и предлагает замену с сохранением ключа объекта и значения по умолчанию.
 */
const inspectAbbreviation = (node: ts.Identifier, context: IContext) => {
	const { report, checker } = context
	const declaration = node.parent
	const name = node.text
	const parts = name.split(/(?<=[a-z0-9])(?=[A-Z])|_/)
	const part = parts.find((item) => {
		return abbreviations.has(item.toLowerCase())
	})
	const expanded = part && abbreviations.get(part.toLowerCase())
	const replacement =
		part &&
		expanded &&
		name.replace(part, /^[A-Z]/.test(part) ? expanded[0].toUpperCase() + expanded.slice(1) : expanded)

	if (!replacement) {
		return
	}

	const binding = ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent)
	let message = "Уточните сокращение " + name + ". Возможное имя — " + replacement + "."

	if (binding) {
		const initializer = declaration.initializer ? " = " + declaration.initializer.getText() : ""
		const property = declaration.propertyName?.getText() ?? name
		const suggestion = declaration.dotDotDotToken
			? "..." + replacement
			: property + ": " + replacement + initializer
		const instruction = declaration.dotDotDotToken
			? "Сохраните сбор остальных свойств. "
			: "Сохраните ключ объекта и назовите локальную переменную полностью. "
		message = instruction + "Используйте " + suggestion + "."
	}

	/**
	 * Ищет сокращённую запись свойства с той же переменной, чтобы
	 * при переименовании сохранить исходный ключ объекта.
	 */
	const usesKey = (child: ts.Node): boolean => {
		const sameKey = ts.isShorthandPropertyAssignment(child) && child.name.text === name

		if (sameKey) {
			const resolved = checker?.getShorthandAssignmentValueSymbol(child)
			const sameDeclaration = !!resolved && resolved === checker?.getSymbolAtLocation(node)

			return sameDeclaration
		}

		return !!ts.forEachChild(child, usesKey)
	}

	const exportedKey = !binding && usesKey(context.source)
	const hint = exportedKey ? " При сохранении ключа объекта используйте " + name + ": " + replacement + "." : ""
	report("DSA-STYLE-004", node, message + hint, undefined, {
		reason: binding ? "destructuring" : "abbreviation",
	})
}

/**
 * Проверяет префиксы типов, имена параметров событий, короткие имена и сокращения в локальных объявлениях.
 */
export const inspectNames = (node: ts.Node, context: IContext) => {
	inspectTypePrefix(node, context)

	if (!ts.isIdentifier(node)) {
		return
	}

	const declaration = node.parent
	const unrelatedIdentifier =
		!(
			ts.isVariableDeclaration(declaration) ||
			ts.isParameter(declaration) ||
			ts.isBindingElement(declaration) ||
			ts.isFunctionDeclaration(declaration) ||
			ts.isImportClause(declaration) ||
			ts.isNamespaceImport(declaration) ||
			ts.isImportSpecifier(declaration) ||
			ts.isMethodDeclaration(declaration) ||
			ts.isPropertyDeclaration(declaration)
		) || declaration.name !== node

	if (unrelatedIdentifier) {
		return
	}

	const name = node.text
	const reservedName = name === "_" || name === "this"

	if (reservedName) {
		return
	}

	const eventReported = ts.isParameter(declaration) && reportEventName(node, declaration, context)

	if (eventReported) {
		return
	}

	const shortName = /^\p{L}$/u.test(name) && !isCoordinate(node, context)

	if (shortName) {
		context.report("DSA-STYLE-002", node, "Замените " + name + " полным именем по смыслу.")
	}

	const externalName = ts.isImportSpecifier(declaration) && !declaration.propertyName

	if (externalName) {
		return
	}

	inspectAbbreviation(node, context)
}
