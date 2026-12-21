import ts from "typescript"
import { diagnosticId, owners, type IDiagnosticLocation } from "./diagnostic-id.js"

interface IDiagnosticInput extends IDiagnosticLocation {
	start: number
	end: number
	message: string
	checker?: ts.TypeChecker
}

const constraints: Partial<Record<string, string[]>> = {
	"DSA-TSDOC-003": ["фактическое поведение функции", "область видимости и порядок вычислений"],
	"DSA-STYLE-001": ["порядок объявления", "контекст вызова"],
	"DSA-STYLE-002": ["внешние ключи", "область видимости"],
	"DSA-STYLE-003": ["контракт обработчика", "ссылки на параметр"],
	"DSA-STYLE-004": ["внешние ключи и сериализация"],
	"DSA-STYLE-006": ["возвращаемое значение", "порядок вычислений"],
	"DSA-STYLE-007": ["короткое замыкание", "сужение типов", "ленивое чтение данных"],
	"DSA-STYLE-009": ["порядок инструкций", "привязку комментария к действию"],
	"DSA-REACT-005": ["порядок действий", "контекст и аргументы"],
	"DSA-REACT-008": ["непрерывный текст и значимые пробелы"],
	"DSA-ARCH-003": ["публичный контракт", "отсутствие циклов"],
	"DSA-DATA-003": ["формат данных API", "контракт потребителя"],
}

const expected: Partial<Record<string, string>> = {
	"DSA-STYLE-003": "DOM Event или React SyntheticEvent",
	"DSA-REACT-002": "строка с именем компонента",
	"DSA-REACT-008": "самостоятельный элемент JSX",
	"DSA-DATA-002": "именованный тип модели",
	"DSA-DATA-003": "модель приложения",
}

/**
 * Находит вызов map, чтобы при выносе обработчика сохранить доступ к текущему элементу.
 */
const isMapCall = (parent: ts.Node) => {
	const mapsItems =
		ts.isCallExpression(parent) &&
		ts.isPropertyAccessExpression(parent.expression) &&
		parent.expression.name.text === "map"

	return mapsItems
}

/**
 * Подбирает фрагменты кода, по которым читатель сможет проверить
 * причину замечания. Если исходного текста нет, оставляет код причины.
 */
const evidenceFor = (node: ts.Node | undefined, source: ts.SourceFile, reason: string, fragment: string) => {
	const evidence: string[] = []

	/**
	 * Разбивает логическое условие на части и сохраняет до 180 символов каждого самостоятельного выражения.
	 */
	const collect = (item: ts.Node) => {
		const binary =
			ts.isBinaryExpression(item) &&
			[ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(item.operatorToken.kind)

		if (binary) {
			collect(item.left)
			collect(item.right)

			return
		}

		const negated = ts.isPrefixUnaryExpression(item) && item.operator === ts.SyntaxKind.ExclamationToken

		if (negated) {
			let inner = item.operand as ts.Expression

			while (ts.isParenthesizedExpression(inner)) {
				inner = inner.expression
			}

			const grouped =
				ts.isBinaryExpression(inner) &&
				[ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(
					inner.operatorToken.kind,
				)

			if (grouped) {
				collect(inner)

				return
			}
		}

		if (ts.isParenthesizedExpression(item)) {
			collect(item.expression)

			return
		}

		evidence.push(item.getText(source).slice(0, 180))
	}

	const expression = node && ts.isExpression(node)

	if (expression) {
		collect(node)
	} else if (fragment) {
		evidence.push(fragment.slice(0, 180))
	}

	return evidence.length ? evidence : [reason]
}

const riskByRule: Record<string, string> = {
	"DSA-TSDOC-003": "назначение функции не описано",
	"DSA-STYLE-009": "смысловая граница между действиями не видна",
	"DSA-STYLE-004": "неясная роль сокращённого имени",
	"DSA-REACT-008": "неясная граница соседних элементов",
	"DSA-REACT-005": "порядок действий скрыт в разметке",
}

const suggestions: Record<string, string> = {
	"compound-condition": "Дайте проверке имя рядом с местом использования.",
	"mixed-logical-operators": "Отделите вложенную проверку, сохранив порядок условий.",
	"dom-read": "Измеряйте элемент только в ветви, где он доступен.",
	lookup: "Сохраните вызов в исходной ветви и назовите его результат.",
	"before-action": "Проверьте границу блоков перед действием.",
	"unknown-callback-contract":
		"Сначала установите тип метода. Для колбэка с результатом void добавлять return не требуется.",
	"excessive-negation":
		"Проверьте чётность отрицаний. Сохраните логический тип и однократное вычисление операнда.",
	"jsx-siblings": "Разделите самостоятельные элементы пустой строкой после проверки текста.",
	"multiple-initializers": "Перенесите вызовы в именованный обработчик в том же порядке.",
	sequence: "Разделите последовательность выражений без изменения порядка вычислений.",
	"nested-actions": "Дайте вложенным действиям имена и сохраните порядок вычисления аргументов.",
	branch: "Вынесите ветвление в именованный обработчик.",
	"conditional-action": "Сохраните условное выполнение при переносе действия в обработчик.",
	await: "Сохраните ожидание результата и обработку отказа.",
	"multiple-statements": "Перенесите последовательность инструкций в именованный обработчик.",
	"promise-chain": "Вынесите цепочку Promise с сохранением обработки ошибок.",
}

/**
 * Объясняет риск исходного кода по правилу. Если сообщение
 * зависит от контракта колбэка, учитывает причину замечания.
 */
const describeRisk = (ruleId: string, reason: string) => {
	const specific = riskByRule[ruleId]

	if (specific) {
		return specific
	}

	if (reason === "unknown-callback-contract") {
		return "контракт результата не установлен"
	}

	if (ruleId.startsWith("DSA-ARCH")) {
		return "нарушение границ модулей"
	}

	if (reason === "incomplete-return") {
		return "потеря возвращаемого значения"
	}

	if (ruleId === "DSA-DATA-003") {
		return "зависимость от транспортного контракта"
	}

	if (ruleId === "DSA-STYLE-007") {
		return "неочевидный порядок проверок"
	}

	return "несоответствие правилу"
}

/**
 * Оценивает риск изменения кода по правилу и контексту. Уровень самого замечания задаётся отдельно.
 */
const changeRiskLevel = (ruleId: string, reason: string, fragment: string, getter: boolean) => {
	const conditionalRead =
		ruleId === "DSA-STYLE-007" && (getter || reason.startsWith("loop-") || /\?\.|\(|\[|\bin\b/.test(fragment))
	const highRisk =
		ruleId === "PARSE" || ruleId.startsWith("DSA-ARCH") || ruleId.startsWith("DSA-DATA") || conditionalRead
	const lowRisk = ruleId === "DSA-STYLE-009" || ruleId === "DSA-TSDOC-001" || reason === "missing-function-doc"

	return highRisk ? "high" : lowRisk ? "low" : "medium"
}

interface ISpacingHint {
	node: ts.Node
	fragment: string
	action: string
	evidence: string[]
	preserve: string[]
}

/**
 * Добавляет предыдущую строку для проверки интервала и уточняет, где оставить пустую строку.
 */
const describeSpacing = ({ ruleId, source }: IDiagnosticInput, hint: ISpacingHint) => {
	const { node, fragment, evidence, preserve } = hint
	let { action } = hint
	const previous = source.text.slice(0, node.pos).trimEnd().split("\n").at(-1)?.trim()

	if (previous) {
		evidence.unshift("Перед границей · " + previous.slice(-140))
	}

	if (ruleId === "DSA-STYLE-009") {
		const comment = ts.getLeadingCommentRanges(source.text, node.pos)?.[0]
		const before = comment
			? "перед комментарием на строке " + (source.getLineAndCharacterOfPosition(comment.pos).line + 1)
			: "перед инструкцией"
		action =
			"Если начался новый смысловой блок, оставьте одну пустую строку " +
			before +
			". Сохраните порядок выполнения."
		if (/\bdispatch\s*\?\./.test(fragment)) {
			preserve.push("вычисление аргументов только при наличии dispatch")
		}

		const domWrite = /\.style\b|\.setAttribute\(/.test(fragment)

		if (domWrite) {
			preserve.push("порядок измерений и записи в DOM")
		}
	}

	return action
}

/**
 * Дополняет примеры кода именем обработчика или путём к модулю. Для сложного колбэка показывает тело функции.
 */
const addEvidence = (ruleId: string, reason: string, source: ts.SourceFile, node: ts.Node, evidence: string[]) => {
	const handler = ruleId === "DSA-REACT-005"

	if (handler) {
		const attribute = ts.findAncestor(node, ts.isJsxAttribute)

		if (attribute) {
			evidence.unshift("Обработчик · " + attribute.name.getText(source))
		}
	}

	const dataContract = ruleId === "DSA-DATA-003"

	if (dataContract) {
		const exported = ts.findAncestor(node, ts.isExportDeclaration)

		if (exported?.moduleSpecifier) {
			evidence.unshift("Источник · " + exported.moduleSpecifier.getText(source))
		}
	}

	const complexCallback = reason === "complex-inline-callback"

	if (complexCallback) {
		const callback = ts.findAncestor(node, ts.isFunctionLike)

		if (callback) {
			evidence.splice(0, evidence.length, callback.getText(source).slice(0, 180))
		}
	}
}

/**
 * Добавляет к замечанию сведения о владельце, выдержки из исходника и подсказки для исправления.
 * Номер строки не входит в идентификатор. Одинаковые фрагменты различаются по порядку появления.
 */
export const detailsFor = (input: IDiagnosticInput) => {
	const { ruleId, reason, source, node, start, end, message, checker } = input
	const location = node ? owners(node, source, checker) : { scope: undefined }
	const fragment = source.text.slice(start, end)
	const id = diagnosticId(input, location.scope, fragment)
	const preserve = ruleId === "PARSE" ? [] : [...(constraints[ruleId] ?? ["поведение и публичный API"])]

	if (reason.startsWith("loop-")) {
		preserve.push("пересчёт на каждой итерации")
	}

	const getter = node && ts.findAncestor(node, ts.isGetAccessorDeclaration)
	const risk = changeRiskLevel(ruleId, reason, fragment, !!getter)
	const codeRisk = describeRisk(ruleId, reason)
	let action = reason.startsWith("loop-")
		? "Вычисляйте условие внутри каждой итерации до основного действия."
		: (suggestions[reason] ?? message)
	const loop =
		reason.startsWith("loop-") &&
		node &&
		ts.findAncestor(node, (parent) => {
			return ts.isIterationStatement(parent, false)
		})
	const postCondition = loop && ts.isDoStatement(loop)

	if (postCondition) {
		action =
			"Проверяйте условие после тела do…while, в том числе при continue. Сохраните обязательную первую итерацию."
	}

	const expectedType = expected[ruleId]
	const evidence = evidenceFor(node, source, reason, fragment)
	const separator = ruleId === "DSA-STYLE-009" || ruleId === "DSA-REACT-008"
	const atBoundary = separator && node

	if (atBoundary) {
		action = describeSpacing(input, { node, fragment, action, evidence, preserve })
	}

	const condition = ruleId === "DSA-STYLE-007" && node

	if (condition) {
		if (evidence.length === 1) {
			evidence.unshift("Контекст · " + ts.SyntaxKind[node.parent.kind])
		}

		if (getter) {
			preserve.push("чтение зависимостей внутри геттера, включая наблюдаемые значения MobX")
		}

		if (reason.endsWith("dom-read")) {
			preserve.push("момент измерения DOM внутри исходной ветви")
		}

		if (/&&|\|\|/.test(fragment)) {
			action += " Оставьте правую часть условной."
		}
	}

	if (node) {
		addEvidence(ruleId, reason, source, node, evidence)
	}

	const inList =
		(ruleId === "DSA-REACT-005" || reason === "complex-inline-callback") &&
		node &&
		ts.findAncestor(node, isMapCall)

	if (inList) {
		action += " Сохраните значение текущего элемента map."
		preserve.push("текущий элемент map")
	}

	const changeRisk = preserve.join(", ")

	return { ...location, id, evidence, action, preserve, risk, codeRisk, changeRisk, expectedType }
}
