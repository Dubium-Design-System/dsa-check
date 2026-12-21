import ts from "typescript"
import { missingReturn } from "./flow.js"
import { stringKey, ancestor, unwrap, walk } from "./ast.js"
import type { IContext } from "./core.js"
import { readComponent, rendersJsx, wrapper, constant, type IComponent } from "./components.js"
import { inspectMarkup } from "./jsx.js"

/**
 * Проверяет обычные объявления, присваивания и именованные реэкспорты, открывающие компонент по умолчанию.
 */
const inspectDefaultExports = (context: IContext, components: IComponent[]) => {
	const page = /^src\/pages\/(?:[^/]+\/)*(?:index|page|[^/]+\.page)\.[cm]?[jt]sx?$/i.test(context.file)
	const componentNames = new Set(components.map((component) => component.name))

	/**
	 * Выявляет экспорт компонента по умолчанию за пределами точек входа страниц в src.
	 */
	const checkDefault = (node: ts.Node, componentName: string) => {
		const pageEntry = page || !context.file.startsWith("src/")

		if (pageEntry) {
			return
		}

		const reference = ts.isExportSpecifier(node)
			? node.name
			: ts.isExportAssignment(node)
				? unwrap(node.expression)
				: undefined
		let symbol = reference && context.checker?.getSymbolAtLocation(reference)

		if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
			symbol = context.checker?.getAliasedSymbol(symbol)
		}

		const visited = new Set<ts.Symbol>()

		/**
		 * Прослеживает экспорт через псевдонимы до объявления
		 * компонента. При повторном посещении символа прекращает поиск.
		 */
		const resolvesComponent = (current: ts.Symbol | undefined): boolean => {
			const missing = !current || visited.has(current)

			if (missing) {
				return false
			}

			visited.add(current)
			if (current.flags & ts.SymbolFlags.Alias) {
				return resolvesComponent(context.checker?.getAliasedSymbol(current))
			}

			/**
			 * Проверяет само объявление и локальные константы, через которые экспортируется компонент.
			 */
			const declaresComponent = (definition: ts.Declaration) => {
				if (readComponent(definition, context)) {
					return true
				}

				const alias =
					ts.isVariableDeclaration(definition) &&
					definition.initializer &&
					definition.parent.flags & ts.NodeFlags.Const

				if (!alias) {
					return false
				}

				return resolvesComponent(context.checker?.getSymbolAtLocation(unwrap(definition.initializer)))
			}

			return !!current.declarations?.some(declaresComponent)
		}

		const resolved = resolvesComponent(symbol)
		const ownComponent = components.some((component) => {
			return component.declaration === node
		})
		const componentExport =
			ownComponent ||
			componentNames.has(componentName) ||
			resolved ||
			(reference && ts.isCallExpression(reference) && wrapper(reference, context))

		if (componentExport) {
			context.report(
				"DSA-REACT-006",
				node,
				"Экспортируйте компонент по имени. Проверьте, требует ли загрузчик страницы экспорт по умолчанию.",
			)
		}
	}

	for (const statement of context.source.statements) {
		const namedExports =
			ts.isExportDeclaration(statement) &&
			statement.exportClause &&
			ts.isNamedExports(statement.exportClause)
		const defaultDeclaration =
			(ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
			statement.modifiers?.some((modifier) => {
				return modifier.kind === ts.SyntaxKind.DefaultKeyword
			})
		const defaultExpression = ts.isExportAssignment(statement) && !statement.isExportEquals

		if (defaultExpression) {
			checkDefault(
				statement,
				ts.isIdentifier(statement.expression) ? statement.expression.text : "DefaultExport",
			)
		} else if (namedExports) {
			for (const item of statement.exportClause.elements) {
				if (item.name.text === "default") {
					checkDefault(item, item.propertyName?.text ?? "default")
				}
			}
		} else if (defaultDeclaration) {
			checkDefault(statement, statement.name?.text ?? "DefaultExport")
		}
	}
}

/**
 * Определяет, объявлен ли компонент сразу с экспортом, чтобы выбрать основной компонент файла.
 */
const isPublic = (component: IComponent) => {
	const statement = ancestor(component.declaration, ts.isVariableStatement) ?? component.declaration
	const exported =
		ts.isExportAssignment(statement) ||
		(ts.canHaveModifiers(statement) &&
			!!ts.getModifiers(statement)?.some((modifier) => {
				return modifier.kind === ts.SyntaxKind.ExportKeyword
			}))

	return exported
}

/**
 * Останавливает поиск внешней разметки на границе функции в атрибуте события.
 */
const isEventHandler = (owner: ts.Node) => {
	const handler =
		ts.isFunctionLike(owner) &&
		ts.isJsxExpression(owner.parent) &&
		ts.isJsxAttribute(owner.parent.parent) &&
		/^on[A-Z]/.test(owner.parent.parent.name.getText())

	return handler
}

/**
 * Сообщает о вложенном выборе внутри JSX, если его не отделяет от разметки тело обработчика.
 */
const inspectNestedChoice = (node: ts.ConditionalExpression, context: IContext) => {
	const outer = ancestor(node, ts.isConditionalExpression, ts.isFunctionLike)
	const nestedInMarkup =
		outer &&
		(ancestor(outer, ts.isJsxExpression, isEventHandler) ||
			(ts.isConditionalExpression(outer) && rendersJsx(outer, context)))

	if (nestedInMarkup) {
		context.report(
			"DSA-REACT-004",
			node,
			"Разделите вложенный выбор в JSX на именованные условия или ранние возвраты.",
		)
	}
}

/**
 * Связывает присваивание displayName с объявлением по символу TypeScript или по тексту при отсутствии символа.
 */
const componentKey = (node: ts.Node, context: IContext) => {
	const target = ts.isExpression(node) ? unwrap(node) : node

	return context.checker?.getSymbolAtLocation(target) ?? target.getText()
}

type TComponentLabels = Map<ts.Symbol | string, ts.Expression>

/**
 * Сопоставляет имя компонента со значением `displayName`. При
 * неизвестном ключе или значении просит проверить присваивание вручную.
 */
const inspectDisplayName = (
	component: IComponent,
	context: IContext,
	displayNames: TComponentLabels,
	unknownLabels: TComponentLabels,
) => {
	const { name, declaration } = component
	const namedDeclaration = ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration)
	const identifier = namedDeclaration ? declaration.name : undefined
	const lookupKey = identifier ? componentKey(identifier, context) : name
	const display = displayNames.get(lookupKey)
	const unknownLabel = !display && unknownLabels.get(lookupKey)
	const actual = display && constant(display, context)
	const hasLabel = actual && ts.isStringLiteralLike(actual)
	const invalidName = !actual || (hasLabel && actual.text !== name)
	const dynamicName = actual && !hasLabel

	if (dynamicName) {
		context.report(
			"DSA-REACT-002",
			actual,
			"Проверьте вычисляемое значение displayName. Ожидается " + name + ".",
			undefined,
			{ severity: "warning", reason: "dynamic-label", confidence: "medium" },
		)
	}

	if (unknownLabel) {
		context.report(
			"DSA-REACT-002",
			unknownLabel,
			"Не удалось определить ключ свойства. Проверьте displayName компонента " + name + ".",
			undefined,
			{ severity: "warning", reason: "unknown-label-key", confidence: "medium" },
		)
	} else if (invalidName) {
		context.report(
			"DSA-REACT-002",
			display ?? declaration,
			name === "DefaultExport"
				? "Дайте компоненту имя и укажите displayName."
				: (hasLabel ? "Получено " + actual.getText() + ". " : "") +
						"Укажите " +
						name +
						'.displayName = "' +
						name +
						'".',
		)
	}
}

/**
 * Проверяет компоненты, их экспорт и разметку. Возвращает
 * реализации, которые нужно исключить из общей проверки колбэков.
 */
export const inspectReact = (context: IContext) => {
	const components: IComponent[] = []
	const displayNames = new Map<ts.Symbol | string, ts.Expression>()
	const unknownLabels = new Map<ts.Symbol | string, ts.Expression>()

	const renders = new Set<ts.Node>()

	/**
	 * Проверяет разметку и собирает компоненты и присваивания displayName за один обход файла.
	 */
	const visitReactNode = (node: ts.Node) => {
		inspectMarkup(node, context)
		const component = readComponent(node, context)

		if (component) {
			components.push(component)
			renders.add(component.implementation)
		}

		const computed =
			ts.isBinaryExpression(node) &&
			node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
			ts.isElementAccessExpression(node.left)

		if (computed) {
			const argument = node.left.argumentExpression
			const dynamic = stringKey(argument, context.checker) === undefined

			if (dynamic) {
				unknownLabels.set(componentKey(node.left.expression, context), argument)
			}
		}

		const assignsDisplayName =
			ts.isBinaryExpression(node) &&
			node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
			((ts.isPropertyAccessExpression(node.left) && node.left.name.text === "displayName") ||
				(ts.isElementAccessExpression(node.left) &&
					stringKey(node.left.argumentExpression, context.checker) === "displayName"))

		if (assignsDisplayName) {
			displayNames.set(componentKey(node.left.expression, context), node.right)
		}

		if (ts.isConditionalExpression(node)) {
			inspectNestedChoice(node, context)
		}
	}

	walk(context.source, visitReactNode)

	inspectDefaultExports(context, components)
	const primary = components.find(isPublic) ?? components[0]

	for (const component of components) {
		const { name, implementation, declaration } = component
		const parent = ancestor(declaration, (node) => {
			return renders.has(node)
		})
		const extraComponent = component !== primary || parent

		if (extraComponent) {
			context.report(
				"DSA-REACT-001",
				declaration,
				"Вынесите " + name + " в отдельный файл. В этом файле также объявлен " + primary.name + ".",
			)
		}

		if (ts.isClassDeclaration(implementation)) {
			continue
		}
		inspectDisplayName(component, context, displayNames, unknownLabels)

		const incompleteRender =
			implementation.body &&
			(!ts.isBlock(implementation.body) || missingReturn(implementation.body, context.checker))

		if (incompleteRender) {
			context.report("DSA-REACT-003", implementation.body, "Для " + name + " нужны блок и явный return.")
		}
	}

	return renders
}
