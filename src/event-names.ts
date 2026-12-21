import ts from "typescript"
import { nameOf, unwrap, walk } from "./ast.js"
import type { IContext } from "./core.js"

const browserEvent =
	/^(?:React\.)?(?:Mouse|Keyboard|Pointer|Form|Change|Touch|Input|Focus|Drag|Wheel|Clipboard|Composition|UI|Animation|Transition|Synthetic|Submit|Progress|Custom|Message|BeforeUnload|PopState|Storage|Error|HashChange|BeforeInput)?Event\b/

/**
 * Распознаёт тип события по библиотечному объявлению или свойствам
 * объекта. Оставляет результат неопределённым для any и unknown.
 */
const eventType = (type: ts.Type | undefined, checker: ts.TypeChecker) => {
	const unknownType = !type || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)

	if (unknownType) {
		return
	}

	const eventContract =
		(browserEvent.test(type.symbol?.name ?? checker.typeToString(type)) &&
			!!type.symbol?.declarations?.some((declaration) => {
				return declaration.getSourceFile().isDeclarationFile
			})) ||
		!!(type.getProperty("preventDefault") && type.getProperty("target"))

	return eventContract
}

/**
 * Запоминает символ обработчика события и проходит по его
 * псевдонимам, чтобы проверить имя параметра в месте объявления.
 */
const markEvent = (value: ts.Expression, context: IContext) => {
	const checker = context.checker

	if (!checker) {
		return
	}

	let current = unwrap(value)

	while (true) {
		const reference = ts.isIdentifier(current) || ts.isPropertyAccessExpression(current)

		if (!reference) {
			break
		}

		const symbol = checker.getSymbolAtLocation(current)
		const alreadySeen = !symbol || context.events.has(symbol)

		if (alreadySeen) {
			break
		}
		context.events.add(symbol)
		const binding = symbol.valueDeclaration
		const propertyAlias = binding && ts.isPropertyAssignment(binding)

		if (propertyAlias) {
			const property = checker.getSymbolAtLocation(binding.name)

			if (property) {
				context.events.add(property)
			}
			current = unwrap(binding.initializer)
			continue
		}

		const notAlias =
			!binding ||
			!ts.isVariableDeclaration(binding) ||
			!binding.initializer ||
			!(binding.parent.flags & ts.NodeFlags.Const)

		if (notAlias) {
			break
		}
		current = unwrap(binding.initializer)
	}
}

/**
 * Отбирает аргументы с именами осей для проверки сигнатуры графического метода.
 */
const isAxis = (argument: ts.Expression) => {
	const axis = ts.isIdentifier(argument) && /^[xy]$/.test(argument.text)

	return axis
}

/**
 * Проверяет, что параметры метода соответствуют горизонтальной и вертикальной координатам в этом порядке.
 */
const matchesAxis = (parameter: ts.Symbol, index: number) => {
	return index === 0 ? /^(d?x|left|xCoord)$/i.test(parameter.name) : /^(d?y|top|yCoord)$/i.test(parameter.name)
}

/**
 * Запоминает символы `x` и `y`, если в вызове они обозначают координаты.
 * Для `drawImage` пропускает первый аргумент с изображением.
 */
const collectCoordinates = (
	node: ts.CallExpression,
	method: string,
	checker: ts.TypeChecker,
	coordinates: Set<ts.Symbol>,
) => {
	const offset = method === "drawImage" ? 1 : 0
	const candidates = node.arguments.slice(offset, offset + 2)
	const hasCoordinate = candidates.some(isAxis)

	if (!hasCoordinate) {
		return
	}

	const signature = checker.getResolvedSignature(node)
	const parameters = signature?.parameters.slice(offset, offset + 2) ?? []
	const knownCoordinates = parameters.length === 2 && parameters.every(matchesAxis)

	const receiver = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression.getText() : ""
	const geometricReceiver = !signature?.declaration && /^(canvas|context|ctx|window|document)$/.test(receiver)
	const unrelatedMethod = !knownCoordinates && !geometricReceiver

	if (unrelatedMethod) {
		return
	}

	for (const argument of candidates) {
		const coordinate = isAxis(argument)

		if (coordinate) {
			const symbol = checker.getSymbolAtLocation(argument)

			if (symbol) {
				coordinates.add(symbol)
			}
		}
	}
}

/**
 * До проверки имён собирает сведения об обработчиках событий и координатах по местам использования в файле.
 */
export const collectNames = (context: IContext) => {
	const checker = context.checker

	if (!checker) {
		return
	}

	const coordinates = new Set<ts.Symbol>()
	context.coordinates = coordinates

	/**
	 * Сопоставляет вызовы и атрибуты JSX с локальными
	 * объявлениями, для которых действуют особые правила именования.
	 */
	const collectUsage = (node: ts.Node) => {
		if (ts.isCallExpression(node)) {
			const method = nameOf(node.expression)
			const listener = ["addEventListener", "removeEventListener"].includes(method) && node.arguments[1]

			if (listener) {
				markEvent(node.arguments[1], context)
			}

			if (/^(moveTo|lineTo|translate|scrollTo|elementFromPoint|fillRect|arc|rect|drawImage)$/.test(method)) {
				collectCoordinates(node, method, checker, coordinates)
			}
		}

		const unrelatedAttribute =
			!ts.isJsxAttribute(node) ||
			!node.initializer ||
			!ts.isJsxExpression(node.initializer) ||
			!node.initializer.expression

		if (unrelatedAttribute) {
			return
		}

		const attribute = node.name.getText()

		if (!/^on[A-Z]/.test(attribute)) {
			return
		}

		const tag = node.parent.parent.tagName.getText()
		const value = unwrap(node.initializer.expression)

		const unrelatedReference = !ts.isIdentifier(value) && !ts.isPropertyAccessExpression(value)

		if (unrelatedReference) {
			return
		}

		const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration
		const localHandler =
			declaration &&
			declaration.getSourceFile() === context.source &&
			(ts.isVariableDeclaration(declaration) ||
				ts.isFunctionDeclaration(declaration) ||
				ts.isPropertyAssignment(declaration) ||
				ts.isMethodDeclaration(declaration))

		if (!localHandler) {
			return
		}

		const initialized = ts.isVariableDeclaration(declaration) && declaration.initializer
		const handler = initialized ? unwrap(initialized) : declaration
		const knownHandler = ts.isFunctionLike(handler)
		const namedCorrectly =
			knownHandler && (!handler.parameters.length || handler.parameters[0].name.getText() === "event")

		if (namedCorrectly) {
			return
		}

		if (/^[a-z]/.test(tag)) {
			markEvent(value, context)

			return
		}

		const type = checker.getContextualType(value)
		const parameter = type?.getNonNullableType().getCallSignatures()[0]?.parameters[0]
		const contract = parameter && eventType(checker.getTypeOfSymbolAtLocation(parameter, value), checker)

		const receivesEvent = contract ?? (tag === "Button" && /^on(Click|Key|Mouse|Pointer)/.test(attribute))

		if (receivesEvent) {
			markEvent(value, context)
		}
	}

	walk(context.source, collectUsage)
}

/**
 * Отличает локальное объявление с именем события от импорта или библиотечного типа.
 */
const isLocalType = (item: ts.Declaration) => {
	const local = !ts.isImportSpecifier(item) && !item.getSourceFile().isDeclarationFile

	return local
}

/**
 * Проверяет, получает ли первый параметр событие по типу,
 * использованию в теле или месту подключения обработчика.
 */
export const eventParameter = (parameter: ts.ParameterDeclaration, context: IContext, linked: boolean) => {
	const owner = parameter.parent

	if (owner.parameters[0] !== parameter) {
		return false
	}

	const arrayParameter = parameter.type && ts.isArrayTypeNode(parameter.type)

	if (arrayParameter) {
		return false
	}

	const annotation = parameter.type?.getText() ?? ""

	const namedType = parameter.type && ts.isTypeReferenceNode(parameter.type)
	const annotationName = namedType ? parameter.type.typeName : undefined
	const browserAnnotation =
		browserEvent.test(annotation) &&
		(!annotationName || !context.checker?.getSymbolAtLocation(annotationName)?.declarations?.some(isLocalType))

	if (browserAnnotation) {
		return true
	}

	const notFunctionValue = !ts.isArrowFunction(owner) && !ts.isFunctionExpression(owner)

	if (notFunctionValue) {
		return linked
	}

	const parent = owner.parent
	const checker = context.checker
	const typedUsage =
		checker &&
		(parameter.type ||
			linked ||
			ts.isJsxExpression(parent) ||
			(ts.isVariableDeclaration(parent) && parent.type))

	if (typedUsage) {
		const contract = eventType(checker.getTypeAtLocation(parameter.type ?? parameter), checker)

		if (contract !== undefined) {
			return contract
		}
	}

	if (linked) {
		return true
	}

	const eventLike = ts.isIdentifier(parameter.name) && ["e", "evt", "ev"].includes(parameter.name.text)
	const namedHandler =
		ts.isVariableDeclaration(parent) &&
		/^(handle|on)(Click|KeyDown|KeyUp|MouseDown|MouseUp|Submit|Scroll)$/.test(parent.name.getText())
	const eventUsage = eventLike && namedHandler

	if (eventUsage) {
		return true
	}

	const listener =
		ts.isCallExpression(parent) &&
		parent.arguments[1] === owner &&
		["addEventListener", "removeEventListener"].includes(nameOf(parent.expression))

	if (listener) {
		return true
	}

	const typedHandler = ts.isVariableDeclaration(parent) && /EventHandler\b/.test(parent.type?.getText() ?? "")

	if (typedHandler) {
		return true
	}

	const notJsxAttribute = !ts.isJsxExpression(parent) || !ts.isJsxAttribute(parent.parent)

	if (notJsxAttribute) {
		return false
	}

	const attribute = parent.parent
	const tag = attribute.parent.parent.tagName.getText()
	const attributeName = attribute.name.getText()
	const nativeEvent = /^[a-z]/.test(tag) && /^on[A-Z]/.test(attributeName)
	const buttonEvent =
		/^on(Click|DoubleClick|KeyDown|KeyUp|PointerDown|PointerUp|MouseDown|MouseUp)$/.test(attributeName) &&
		tag === "Button"
	const isEvent = nativeEvent || buttonEvent

	return isEvent
}
