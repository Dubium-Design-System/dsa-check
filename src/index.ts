import path from "node:path"
import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { documentParsers } from "./documentation.js"
import ts from "typescript"
import { contextFor, rules, version, type TRule, type IContext } from "./core.js"
import { inspectGraph } from "./graph.js"
import { optionsFor } from "./modules.js"
import { deprecatedNames } from "./inspection.js"
import { collectMarkupProps } from "./markup.js"
import { inspectFile } from "./style.js"
import { collectConstructors } from "./constructors.js"
import { createAnalysis } from "./compiler.js"
import { readProject, type TSnapshot } from "./snapshot.js"
import { createReport } from "./report.js"
import { processEdits } from "./corrections.js"
import type { IOptions, IReport, TCoverage } from "./contracts.js"

export type { IOptions, IReport } from "./contracts.js"
export { rules, version }
export { ruleCoverage } from "./registry.js"

export { explain } from "./explain.js"
export type { IDiagnostic, TRule } from "./core.js"

/**
 * Проверяет имена включённых и исключённых правил и отклоняет пустую выборку.
 */
const selectRules = (options: IOptions) => {
	const enabled = new Set<TRule>(options.only ?? (Object.keys(rules) as TRule[]))

	for (const rule of [...enabled, ...(options.exclude ?? [])]) {
		if (!Object.hasOwn(rules, rule)) {
			throw new Error("Неизвестное правило " + rule)
		}
	}

	for (const rule of options.exclude ?? []) {
		enabled.delete(rule)
	}

	if (!enabled.size) {
		throw new Error("Не выбрано ни одного правила.")
	}

	return enabled
}

/**
 * Собирает локальные имена импортов для быстрой проверки обращений к устаревшим символам.
 */
const importNames = (source: ts.SourceFile) => {
	const imports = new Set<string>()

	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement)) {
			continue
		}

		const clause = statement.importClause

		if (clause?.name) {
			imports.add(clause.name.text)
		}

		const bindings = clause?.namedBindings
		const named = bindings && ts.isNamedImports(bindings)

		if (named) {
			for (const item of bindings.elements) {
				imports.add(item.name.text)
			}
		}
	}

	return imports
}

/**
 * Собирает сведения, общие для нескольких файлов. Пропускает
 * дорогие обходы, если правило выключено или выборка пуста.
 */
const collectProjectFacts = (
	snapshot: TSnapshot,
	analysis: ReturnType<typeof createAnalysis>,
	enabled: ReadonlySet<TRule>,
) => {
	const { selected, timings } = snapshot
	const { program, checker } = analysis
	const needsMarkupProperties = checker && enabled.has("DSA-REACT-008") && selected.size > 0
	const markupStart = performance.now()
	const jsxProps = needsMarkupProperties ? collectMarkupProps(program, checker) : undefined

	if (timings) {
		timings.react += performance.now() - markupStart
		Object.assign(timings, { markupProps: performance.now() - markupStart })
	}

	const tagsStart = performance.now()
	const inspectTags = enabled.has("DSA-STYLE-008") && selected.size > 0
	const deprecated = inspectTags ? deprecatedNames(program) : undefined

	if (timings) {
		timings.style += performance.now() - tagsStart
		Object.assign(timings, { deprecatedNames: performance.now() - tagsStart })
	}

	const inspectConstructors = checker && enabled.has("DSA-STYLE-001") && selected.size > 0
	const constructedFunctions = inspectConstructors
		? collectConstructors(program, checker, program.getRootFileNames())
		: undefined

	return { jsxProps, deprecated, constructedFunctions }
}

/**
 * Регистрирует ошибки чтения и синтаксиса до отбора файлов.
 * Любая такая ошибка блокирует запись во всём проекте.
 */
const hasSourceErrors = (context: IContext, program: ts.Program, snapshot: TSnapshot) => {
	const { file, source } = context

	if (snapshot.invalidEncoding.has(file)) {
		context.report(
			"PARSE",
			0,
			"Файл содержит недопустимую последовательность байтов UTF-8. Проверьте кодировку перед изменением файла.",
			undefined,
			{ reason: "invalid-encoding" },
		)

		return true
	}

	const errors = program.getSyntacticDiagnostics(source)

	for (const error of errors) {
		context.report("PARSE", error.start ?? 0, ts.flattenDiagnosticMessageText(error.messageText, "\n"))
	}

	return errors.length > 0
}

/**
 * Подготавливает узлы графа до определения итоговой выборки потребителей.
 */
const createContexts = (
	snapshot: TSnapshot,
	analysis: ReturnType<typeof createAnalysis>,
	enabled: ReadonlySet<TRule>,
) => {
	const { root, paths, timings } = snapshot
	const { program, checker } = analysis
	const contexts = new Map<string, IContext>()

	for (const file of paths) {
		const source = program.getSourceFile(path.join(root, file))

		if (!source) {
			throw new Error("Не удалось прочитать " + file)
		}

		const context = contextFor(file, source, enabled, checker)
		context.timings = timings
		contexts.set(file, context)
	}

	return contexts
}

/**
 * Проверяет синтаксис всех файлов. Запускает локальные правила и подсчёт конструкций
 * только после расширения выборки по графу импортов.
 */
const inspectSources = (
	contexts: Map<string, IContext>,
	snapshot: TSnapshot,
	analysis: ReturnType<typeof createAnalysis>,
	enabled: ReadonlySet<TRule>,
) => {
	const { selected } = snapshot
	const { program, parserFor } = analysis
	const { jsxProps, deprecated, constructedFunctions } = collectProjectFacts(snapshot, analysis, enabled)
	const coverage: TCoverage = {
		variables: 0,
		arrows: 0,
		imports: 0,
		branches: 0,
		ternaries: 0,
		types: 0,
		displayNames: 0,
	}
	let invalid = false
	for (const [file, context] of contexts) {
		const { source } = context
		context.constructedFunctions = constructedFunctions
		context.isStandardLibrary = program.isSourceFileDefaultLibrary
		context.jsxProps = jsxProps
		context.deprecatedNames = deprecated
		if (deprecated) {
			context.imports = importNames(source)
		}

		if (hasSourceErrors(context, program, snapshot)) {
			invalid = true
			continue
		}

		if (selected.has(file)) {
			if (enabled.has("DSA-TSDOC-002")) {
				context.parser = parserFor(path.dirname(source.fileName))
			}
			inspectFile(context, coverage)
		}
	}

	return { coverage, invalid }
}

/**
 * Проверяет проект и возвращает замечания вместе с контрольными суммами исходников.
 *
 * @remarks
 * Фильтры ограничивают выборку. Синтаксис и локальные зависимости проверяются во всём проекте.
 * При неполной проверке анализатор пропускает и запись, и предпросмотр.
 * После записи с `fix` запускает проверку повторно и возвращает отчёт по обновлённым файлам.
 *
 * @throws Ошибка при несовместимых параметрах, сбое чтения, загрузки настроек или применения правок.
 */
export const checkProject = (options: IOptions): IReport => {
	const start = performance.now()
	const unsafeImpact =
		options.affected &&
		(options.path !== undefined || options.layer !== undefined || options.fix || options.fixDryRun)

	if (unsafeImpact) {
		throw new Error("Режим --affected несовместим с --path, --layer и исправлениями.")
	}

	const conflictingModes = options.fix && options.fixDryRun

	if (conflictingModes) {
		throw new Error("Выберите один режим исправлений.")
	}

	const snapshot = readProject(options, start)
	const { root, selected, timings } = snapshot
	const configurationStart = performance.now()
	const enabled = selectRules(options)
	const dependencies = new Set<string>()
	const configuration = optionsFor(root, dependencies)
	const parserFor = documentParsers(root, dependencies)
	if (enabled.has("DSA-TSDOC-002")) {
		for (const file of snapshot.paths) {
			parserFor(path.dirname(path.join(root, file)))
		}
	}

	const settings: Record<string, string> = {}
	for (const name of [...dependencies].sort()) {
		const entry = statSync(name, { throwIfNoEntry: false })
		const relative = path.relative(root, name) || "."
		settings[relative] = !entry
			? "absent"
			: entry.isDirectory()
				? "directory"
				: createHash("sha256").update(readFileSync(name)).digest("hex")
	}

	const previous = snapshot.previousSettings
	const changedSettings =
		options.affected &&
		options.since &&
		Object.entries(settings).some(([name, value]) => {
			return previous?.[name] !== value
		})
	if (changedSettings) {
		for (const file of snapshot.paths) {
			selected.add(file)
		}
	}

	const configurationEnd = performance.now()
	const analysis = createAnalysis(snapshot, options, configuration, enabled, parserFor)

	if (timings) {
		const { programStart, checkerStart, bundled } = analysis
		timings.setup = performance.now() - start
		Object.assign(timings, {
			catalogDeclarations: bundled,
			configuration: configurationEnd - configurationStart,
			program: checkerStart - programStart,
			checker: performance.now() - checkerStart,
		})
	}

	const contexts = createContexts(snapshot, analysis, enabled)
	const graphStart = performance.now()
	const unresolved = inspectGraph(root, contexts, selected, configuration, enabled, options.affected)

	if (timings) {
		timings.graph = performance.now() - graphStart
	}

	const { coverage, invalid } = inspectSources(contexts, snapshot, analysis, enabled)
	const limited = options.changed || options.since || options.path !== undefined || options.layer
	const selection = options.affected ? "affected" : limited ? "subset" : "project"
	const result = createReport(
		snapshot,
		contexts,
		enabled,
		coverage,
		invalid,
		unresolved,
		start,
		settings,
		selection,
	)
	const incomplete = result.status === "incomplete"
	const skipFixes = (!options.fix && !options.fixDryRun) || incomplete

	if (skipFixes) {
		return result
	}

	const fixed = processEdits(snapshot, contexts, result, !!options.fixDryRun)

	if (!fixed) {
		return result
	}

	const after: IReport = checkProject({ ...options, fix: false })

	return { ...after, fixed, durationMs: Math.round(performance.now() - start) }
}
