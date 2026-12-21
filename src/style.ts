import ts from "typescript"
import { inspectFunctionDocs } from "./function-docs.js"
import { unwrap, walk } from "./ast.js"
import { enabledRule, type IContext, type TRule } from "./core.js"
import { wrap } from "./edits.js"
import { inspectCallback } from "./callbacks.js"
import { spacing } from "./spacing.js"
import { inspectComments } from "./documentation.js"
import { inspectCondition } from "./conditions.js"
import { inspectDeprecated, countNode } from "./inspection.js"
import { inspectData } from "./data.js"
import { inspectNames } from "./names.js"
import { collectNames } from "./event-names.js"
import { inspectReact } from "./react.js"

/**
 * Предлагает стрелочную функцию для объявлений, которым не требуются
 * new, перегрузки, генератор или собственный контекст вызова.
 */
const inspectDeclaration = (node: ts.FunctionDeclaration | ts.FunctionExpression, context: IContext) => {
	const requiresFunctionSyntax =
		context.constructedFunctions?.has(node) ||
		!node.body ||
		node.asteriskToken ||
		node.parameters.some((parameter) => {
			return parameter.name.getText() === "this"
		})

	if (requiresFunctionSyntax) {
		return
	}

	const anonymousDeclaration = ts.isFunctionDeclaration(node) && !node.name

	if (anonymousDeclaration) {
		return
	}

	/**
	 * Ищет сигнатуру без тела с тем же именем в файле реализации.
	 */
	const declaresOverload = (statement: ts.Statement) => {
		const overloadSignature =
			ts.isFunctionDeclaration(statement) && !statement.body && statement.name?.text === node.name?.text

		return overloadSignature
	}

	const hasOverloads =
		ts.isFunctionDeclaration(node) &&
		ts.isSourceFile(node.parent) &&
		node.parent.statements.some(declaresOverload)

	if (hasOverloads) {
		return
	}

	/**
	 * Ищет обращения к this, arguments и new.target, которые
	 * изменили бы смысл после замены функции на стрелочную.
	 */
	const usesContext = (child: ts.Node): boolean => {
		const differentScope = child !== node && ts.isFunctionLike(child) && !ts.isArrowFunction(child)

		if (differentScope) {
			return false
		}

		const usesOwnContext =
			child.kind === ts.SyntaxKind.ThisKeyword ||
			(ts.isIdentifier(child) &&
				child.text === "arguments" &&
				!(
					"name" in child.parent &&
					child.parent.name === child &&
					!ts.isShorthandPropertyAssignment(child.parent)
				) &&
				!(ts.isBindingElement(child.parent) && child.parent.propertyName === child)) ||
			(ts.isMetaProperty(child) && child.keywordToken === ts.SyntaxKind.NewKeyword)

		if (usesOwnContext) {
			return true
		}

		return !!ts.forEachChild(child, usesContext)
	}

	if (usesContext(node)) {
		return
	}

	const name = node.name?.text ?? "функцию"
	context.report(
		"DSA-STYLE-001",
		node.name ?? node,
		"Объявите " + name + " через const со стрелочной функцией. Проверьте порядок инициализации.",
	)
}

/**
 * Обнаруживает ветвь без блока и предлагает скобки, когда это допустимо.
 */
const checkBranch = (branch: ts.Statement, context: IContext) => {
	if (!ts.isBlock(branch)) {
		context.report(
			"DSA-STYLE-005",
			branch,
			"Заключите тело ветви в фигурные скобки.",
			ts.isFunctionDeclaration(branch) ? undefined : wrap(branch, "{ ", " }"),
		)
	}
}

/**
 * Проверяет форму объявления функции и тело колбэка. Пропускает реализации компонентов при проверке колбэков.
 */
const inspectFunctionSyntax = (node: ts.Node, context: IContext, renders: ReadonlySet<ts.Node>) => {
	const mutableArrow =
		ts.isVariableDeclaration(node) &&
		node.initializer &&
		ts.isArrowFunction(unwrap(node.initializer)) &&
		!(node.parent.flags & ts.NodeFlags.Const)

	if (mutableArrow) {
		context.report(
			"DSA-STYLE-001",
			node.name,
			"Объявите именованную стрелочную функцию через const. Проверьте повторные присваивания.",
		)
	}

	const ordinaryFunction = ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)
	const checkDeclaration = enabledRule(context, "DSA-STYLE-001") && ordinaryFunction

	if (checkDeclaration) {
		inspectDeclaration(node, context)
	}

	const arrowCallback = ts.isArrowFunction(node) && !renders.has(node)
	const checkCallback = enabledRule(context, "DSA-STYLE-006") && arrowCallback

	if (checkCallback) {
		inspectCallback(node, context)
	}
}

/**
 * Проверяет выбранные правила в одном исходном файле и учитывает затраты каждого этапа.
 */
export const inspectFile = (context: IContext, coverage?: Record<string, number>) => {
	const { source } = context

	/**
	 * Проверяет, входит ли правило в текущую выборку файла.
	 */
	const enabled = (id: TRule) => {
		return enabledRule(context, id)
	}

	const reactRules =
		!context.enabled ||
		[...context.enabled].some((id) => {
			return id.startsWith("DSA-REACT-")
		})
	const needsComponents = reactRules || enabled("DSA-STYLE-006")
	const timings = context.timings
	const reactStart = timings ? performance.now() : 0
	const renders = needsComponents ? inspectReact(context) : new Set<ts.Node>()

	if (timings) {
		timings.react += performance.now() - reactStart
	}

	const styleStart = timings ? performance.now() : 0
	const otherStart = timings ? timings.tsdoc + timings.data : 0
	const checkComments = enabled("DSA-TSDOC-001") || enabled("DSA-TSDOC-002")
	const checkFunctionComments = enabled("DSA-TSDOC-003") && /\.(?:[cm]?ts|tsx)$/i.test(context.file)

	const checkData = enabled("DSA-DATA-002") || enabled("DSA-DATA-003") || enabled("DSA-DATA-005")
	const checkNames =
		enabled("DSA-DATA-001") || enabled("DSA-STYLE-002") || enabled("DSA-STYLE-003") || enabled("DSA-STYLE-004")
	const needsBindings = enabled("DSA-STYLE-002") || enabled("DSA-STYLE-003")

	if (needsBindings) {
		collectNames(context)
	}

	if (checkComments) {
		const before = timings ? performance.now() : 0
		inspectComments(context)
		if (timings) {
			timings.tsdoc += performance.now() - before
		}
	}

	/**
	 * Применяет выбранные проверки к узлу при общем обходе файла.
	 */
	const inspectNode = (node: ts.Node) => {
		if (checkFunctionComments) {
			const before = timings ? performance.now() : 0
			inspectFunctionDocs(node, context)
			if (timings) {
				timings.tsdoc += performance.now() - before
			}
		}

		if (coverage) {
			countNode(node, coverage)
		}

		const checkSpacing = enabled("DSA-STYLE-009") && (ts.isBlock(node) || ts.isSourceFile(node))

		if (checkSpacing) {
			spacing(node.statements, context)
		}

		if (enabled("DSA-STYLE-008")) {
			inspectDeprecated(node, context)
		}

		if (checkData) {
			const before = timings ? performance.now() : 0
			inspectData(node, context)
			if (timings) {
				timings.data += performance.now() - before
			}
		}

		if (checkNames) {
			inspectNames(node, context)
		}

		if (enabled("DSA-STYLE-007")) {
			inspectCondition(node, context)
		}
		inspectFunctionSyntax(node, context, renders)

		if (ts.isIfStatement(node)) {
			checkBranch(node.thenStatement, context)
			const needsElseBlock = node.elseStatement && !ts.isIfStatement(node.elseStatement)

			if (needsElseBlock) {
				checkBranch(node.elseStatement, context)
			}
		}
	}

	walk(source, inspectNode)
	if (timings) {
		timings.style += performance.now() - styleStart - (timings.tsdoc + timings.data - otherStart)
	}
}
