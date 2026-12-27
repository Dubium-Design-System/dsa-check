import type { TRule, IDiagnostic } from "./core.js"

export type TSelection = "project" | "affected" | "subset"

export type TStatistics = Partial<Record<TRule | "PARSE", { errors: number; warnings: number }>>

export type TCoverage = Record<string, number>

/**
 * Результат проверки проекта. При статусе `incomplete` часть анализа не выполнена.
 */
export interface IReport {
	version: string
	contract: string
	registry: string
	selection: TSelection
	strict: boolean
	snapshot: string
	root: string

	/**
	 * `passed` означает, что нет ошибок, `failed` указывает на нарушения.
	 * Синтаксические ошибки, неверная кодировка и неразрешённые локальные импорты дают `incomplete`.
	 */
	status: string
	rules: number

	/**
	 * Число найденных исходников до применения фильтров.
	 */
	scannedFiles: number

	/**
	 * Число выбранных файлов, включая те, для которых проверка прервалась из-за ошибки разбора.
	 */
	checkedFiles: number

	/**
	 * Контрольные суммы SHA-256 исходных байтов всех найденных файлов для следующего запуска с `since`.
	 */
	files: Record<string, string>
	/**
	 * Контрольные суммы настроек TypeScript и TSDoc. Для каталогов и отсутствующих кандидатов
	 * сохраняются отметки directory и absent. Используются только локально.
	 */
	settings: Record<string, string>
	errors: number
	warnings: number
	unresolved: string[]
	diagnostics: IDiagnostic[]

	/**
	 * Число записанных исправлений. В режиме предпросмотра равно нулю.
	 */
	fixed: number
	statistics: TStatistics
	durationMs: number
	timings?: Record<string, number>
	byFile: Record<string, number>
	byLayer: Record<string, number>
	byReason: Record<string, number>

	/**
	 * Текст файлов до и после предлагаемых правок. Поле
	 * появляется только при наличии изменений в предпросмотре.
	 */
	preview?: { file: string; before: string; after: string }[]

	/**
	 * Количество просмотренных конструкций по видам. По этим
	 * числам нельзя определить долю найденных нарушений.
	 */
	coverage: TCoverage
}

/**
 * Параметры одной проверки. По умолчанию анализатор читает все подходящие файлы и ничего не записывает.
 */
export interface IOptions {
	/**
	 * Значение `false` отключает объединение деклараций библиотек и сокращённый разбор их JSDoc.
	 */
	compactDeclarations?: boolean

	/**
	 * Каталог проекта. От него отсчитываются пути файлов в отчёте.
	 */
	root: string

	/**
	 * Файл или каталог внутри проекта. Относительный путь отсчитывается от `root`.
	 */
	path?: string

	/**
	 * Слой внутри `src`. Если задан и `path`, файл должен удовлетворять обоим условиям.
	 */
	layer?: string

	/**
	 * Добавляет в отчёт время этапов анализа и число объединённых деклараций.
	 */
	timings?: boolean

	/**
	 * Выбирает новые, изменённые и подготовленные к коммиту файлы Git. При наличии `since` используется отчёт.
	 */
	changed?: boolean

	/**
	 * Включает обратные зависимости изменённых файлов. Без since использует Git.
	 */
	affected?: boolean

	/**
	 * Путь к полному JSON-отчёту для того же проекта и той же версии анализатора.
	 * Сравнение контрольных сумм работает независимо от Git и параметра `changed`.
	 */
	since?: string

	/**
	 * Разрешает запись исправлений и повторную проверку. Несовместим с `fixDryRun`.
	 */
	fix?: boolean

	/**
	 * Проверяет синтаксис предложенных изменений и возвращает их в `preview` без записи.
	 */
	fixDryRun?: boolean

	/**
	 * Ограничивает проверку перечисленными правилами. По умолчанию выбраны все правила.
	 */
	only?: TRule[]

	/**
	 * Исключает правила из выборки. После исключения должно остаться хотя бы одно правило.
	 */
	exclude?: TRule[]
}
