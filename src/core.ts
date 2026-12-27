import ts from "typescript"
import { detailsFor } from "./diagnostic.js"

export const version = "0.11.0"
export const documents: Record<string, string> = {
	"workflow/code-style.md": "44693595e71efe727c34df9876229c95fe208fdc137497a3c1c0852f711a46e6",
	"layers/components/readability.md": "fe812e0c3ff8543fffb3589cad59f1d25416119405238c1807dc4808cfcbfd05",
	"layers/components.md": "72e8e69e2c49a9f69162da8bc7f38871d947a50de8145da175bc3586f0cd48cb",
	"layers/data/types.md": "31aaa8da2b7cbf8557cc7b37fc8dc4e6d0a9863d8a1e5b19d8aa49c2e8bbfde5",
	"dependencies.md": "1e46117899909afe385de04dba15155c4dd60cc76d3b8d266a1a495550668438",
	"tsdoc/SKILL.md": "a24ed337c2d8ac5fbc214b18f60bdb8ac7579f985e6b31160b49b2cd0b407292",
	"layers/data/contracts.md": "a39fadc63b580fbe2e16fdd55889c2fb09547dfb83279975b133bfc9c5164c1b",
	"layers/data/structure.md": "93e1a2e4585689056a6e0559103e7a2c8d8748d0454d89ff6d371d73bba96cdc",
	"layers/data/api.md": "ff9a4d971b537cb9aca1bba71ee5e9911be47d41e4335c55ce92ba1d5494089c",
	"layers/pages.md": "70a5129aa5bd4840f7fbded12f0e8c4ba8752d346a6d757226e1f47667c7d551",
	"layers/data.md": "7fdc0b23be84ebbc544b157f6270afab9a3699852e6276754349182823a42b0a",
}

const style = "workflow/code-style.md"
const react = "layers/components/readability.md"

export const rules = {
	"DSA-STYLE-001": ["error", "Объявления функций через const", style],
	"DSA-STYLE-002": ["error", "Однобуквенные имена", style],
	"DSA-STYLE-003": ["error", "Имя параметра события", style],
	"DSA-STYLE-004": ["warning", "Сокращения в именах", style],
	"DSA-STYLE-005": ["error", "Скобки в ветвях условий", style],
	"DSA-STYLE-006": ["error", "Явный возврат из колбэков", style],
	"DSA-STYLE-007": ["warning", "Читаемость условий", style],
	"DSA-STYLE-008": ["error", "Использование устаревшего API", style],
	"DSA-STYLE-009": ["warning", "Разделение смысловых блоков", style],
	"DSA-REACT-001": ["error", "Один компонент на файл", react],
	"DSA-REACT-002": ["error", "Имя компонента в displayName", "layers/components.md"],
	"DSA-REACT-003": ["error", "Явный return компонента", react],
	"DSA-REACT-004": ["warning", "Вложенный тернарный оператор в JSX", react],
	"DSA-REACT-005": ["warning", "Сложные обработчики в JSX", react],
	"DSA-REACT-006": ["error", "Именованные экспорты компонентов", "layers/components.md"],
	"DSA-REACT-007": ["warning", "Анонимные обёртки React", "layers/components.md"],
	"DSA-REACT-008": ["warning", "Пустые строки в JSX", react],
	"DSA-DATA-001": ["error", "Префиксы типов I, T, E", "layers/data/types.md"],
	"DSA-DATA-002": ["error", "Извлечение типа из продуктового контракта", "layers/data/types.md"],
	"DSA-DATA-003": ["error", "Выход DTO за границы data", "layers/data/contracts.md"],
	"DSA-DATA-004": ["error", "Размещение схем, DTO и store", "layers/data/structure.md"],
	"DSA-DATA-005": ["error", "HTTP-клиент вне разрешённого модуля", "layers/data/api.md"],
	"DSA-ARCH-001": ["error", "Направление зависимости", "dependencies.md"],
	"DSA-ARCH-002": ["error", "Циклическая зависимость", "dependencies.md"],
	"DSA-ARCH-003": ["error", "Обход публичного API", "dependencies.md"],
	"DSA-TSDOC-003": ["error", "Документация функций TypeScript", "tsdoc/SKILL.md"],
	"DSA-TSDOC-002": ["error", "Синтаксис TSDoc", "tsdoc/SKILL.md"],
	"DSA-TSDOC-001": ["error", "Многострочный TSDoc", "tsdoc/SKILL.md"],
} as const

export type TRule = keyof typeof rules

type TRelated = { file: string; line: number; column: number }[]

type TReport = (
	rule: TRule | "PARSE",
	nodeOrPosition: ts.Node | number,
	message: string,
	edit?: IEdit,
	details?: IReason,
) => void

export interface IBoundary {
	entry?: string
	cycle: boolean | null
	exports: { name: string; sameSymbol: boolean; declaration?: string }[]
}

export interface IReason {
	boundary?: IBoundary
	severity?: "error" | "warning"
	reason?: string
	end?: number
	confidence?: "high" | "medium"
	related?: TRelated
}

/**
 * Одно замечание. Строки и столбцы отсчитываются от единицы.
 * Конечная позиция `endLine`, `endColumn` в выделенный фрагмент не входит.
 */
export interface IDiagnostic {
	boundary?: IBoundary
	ownerRange?: { line: number; endLine: number }

	/**
	 * Значение `context` указывает, что уровень замечания отличается от базового уровня правила.
	 */
	severitySource: "rule" | "context"
	codeRisk: string
	changeRisk: string

	/**
	 * Идентификатор для повторного поиска замечания. Зависит от кода, его владельца и порядка совпадений.
	 */
	id: string
	evidence: string[]
	action: string
	preserve: string[]
	risk: string
	scopeRange?: { line: number; endLine: number }
	expectedType?: string
	scope?: string
	reason: string
	confidence: "high" | "medium"
	endLine: number
	endColumn: number
	related?: TRelated
	documentVersion?: string
	file: string
	line: number
	column: number
	ruleId: TRule | "PARSE"
	severity: "error" | "warning"
	message: string
	documentation: string

	/**
	 * Показывает, что правило предложило автоматическую правку.
	 * Перед записью анализатор проверяет весь набор правок.
	 */
	fixable: boolean
}

export interface IEdit {
	start: number
	end: number
	before: string
	after: string
}

export type TMarkupProps = Map<ts.Symbol, Map<string, "text" | "markup">>

export interface IContext {
	isStandardLibrary?: (file: ts.SourceFile) => boolean
	source: ts.SourceFile
	timings?: Record<string, number>
	checker?: ts.TypeChecker
	enabled?: ReadonlySet<TRule>
	parser?: import("@microsoft/tsdoc").TSDocParser
	coordinates?: Set<ts.Symbol>
	constructedFunctions?: ReadonlySet<ts.Node>
	deprecatedNames?: ReadonlySet<string>
	imports?: Set<string>
	jsxProps?: TMarkupProps
	events: Set<ts.Symbol>
	file: string
	diagnostics: IDiagnostic[]
	edits: IEdit[]
	report: TReport
}

/**
 * Учитывает выбор правил для файла. При отсутствии фильтра разрешает все проверки.
 */
export const enabledRule = (context: IContext, id: TRule) => {
	const active = !context.enabled || context.enabled.has(id)

	return active
}

/**
 * Проверяет, есть ли у имени реализация в исходниках. Имена без объявлений считает внешними.
 */
export const externalBinding = (node: ts.Node, context: IContext) => {
	const definitions = context.checker?.getSymbolAtLocation(node)?.declarations

	const fromLibrary = !definitions?.some((definition) => {
		return !definition.getSourceFile().isDeclarationFile
	})

	return fromLibrary
}

/**
 * Создаёт контекст одного файла с отдельными списками замечаний, правок и повторений каждого идентификатора.
 */
export const contextFor = (
	file: string,
	source: ts.SourceFile,
	enabled?: ReadonlySet<TRule>,
	checker?: ts.TypeChecker,
): IContext => {
	const occurrences = new Map<string, number>()
	const diagnostics: IDiagnostic[] = []
	const edits: IEdit[] = []

	/**
	 * Записывает замечание с координатами от единицы и сохраняет предложенную правку
	 * только для активного правила. Синтаксические ошибки регистрирует всегда.
	 */
	const report: TReport = (ruleId, nodeOrPosition, message, edit, details = {}) => {
		const excluded = ruleId !== "PARSE" && enabled && !enabled.has(ruleId)

		if (excluded) {
			return
		}

		const node = typeof nodeOrPosition === "number" ? undefined : nodeOrPosition
		const position = typeof nodeOrPosition === "number" ? nodeOrPosition : nodeOrPosition.getStart(source)
		const { line, character } = source.getLineAndCharacterOfPosition(position)
		const [defaultLevel, , documentation] =
			ruleId === "PARSE" ? (["error", "", "TypeScript"] as const) : rules[ruleId]
		const severity = details.severity ?? defaultLevel
		const finish = details.end ?? node?.end ?? position
		const end = source.getLineAndCharacterOfPosition(finish)
		const reason = details.reason ?? ruleId.toLowerCase()

		diagnostics.push({
			endLine: end.line + 1,
			endColumn: end.character + 1,
			reason,
			boundary: details.boundary,
			severitySource: severity === defaultLevel ? "rule" : "context",
			...detailsFor({
				ruleId,
				reason,
				file,
				source,
				node,
				start: position,
				end: finish,
				occurrences,
				message,
				checker,
			}),
			confidence: details.confidence ?? (severity === "warning" ? "medium" : "high"),
			related: details.related,
			documentVersion: documents[documentation],
			file,
			line: line + 1,
			column: character + 1,
			ruleId,
			severity,
			documentation,
			message,
			fixable: !!edit,
		})

		if (edit) {
			edits.push(edit)
		}
	}

	return { file, source, diagnostics, edits, report, checker, enabled, events: new Set() }
}
