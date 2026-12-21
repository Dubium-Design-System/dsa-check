import ts from "typescript"

interface IOrigin {
	source: string
	original: string
}

/**
 * Ищет значение в модулях, открытых через `export *`. Пропускает реэкспорты одних только типов.
 */
const findStarExport = (
	sources: readonly ts.SourceFile[],
	name: string,
	follow: (specifier: ts.Expression, original: string) => IOrigin | undefined,
) => {
	for (const source of sources) {
		for (const statement of source.statements) {
			const star =
				ts.isExportDeclaration(statement) &&
				!statement.exportClause &&
				!statement.isTypeOnly &&
				statement.moduleSpecifier

			if (!star) {
				continue
			}

			const route = follow(star, name)

			if (route) {
				return route
			}
		}
	}
}

/**
 * Восстанавливает экспортируемое значение через именованные реэкспорты, локальные импорты и export *.
 * Если имя доступно только как тип, цепочка заканчивается
 * без значения. Тело собственной обёртки не раскрывает.
 */
export const valueOrigin = (
	module: ts.Symbol,
	name: string,
	checker: ts.TypeChecker,
	visited = new Set<ts.Symbol>(),
): IOrigin | undefined => {
	if (visited.has(module)) {
		return
	}

	const path = new Set(visited).add(module)
	const symbol = checker.getExportsOfModule(module).find((item) => {
		return item.name === name
	})

	if (!symbol) {
		return
	}

	/**
	 * Продолжает поиск в целевом модуле, сохраняя исходное имя внешнего API.
	 */
	const follow = (specifier: ts.Expression, original: string): IOrigin | undefined => {
		if (!ts.isStringLiteralLike(specifier)) {
			return
		}

		const source = specifier.text

		if (["react", "mobx-react", "mobx-react-lite"].includes(source)) {
			return { source, original }
		}

		const target = checker.getSymbolAtLocation(specifier)

		if (!target) {
			return
		}

		return valueOrigin(target, original, checker, path)
	}

	const sources = module.declarations?.filter(ts.isSourceFile) ?? []
	const declarations = symbol.declarations ?? []
	const local = declarations.some((declaration) => {
		return sources.includes(declaration.getSourceFile())
	})

	const throughStar = !local && sources.length > 0

	if (throughStar) {
		return findStarExport(sources, name, follow)
	}

	for (const declaration of declarations) {
		if (ts.isTypeOnlyImportOrExportDeclaration(declaration)) {
			continue
		}

		if (ts.isExportSpecifier(declaration)) {
			const exported = declaration.parent.parent
			const key = declaration.propertyName ?? declaration.name

			if (exported.moduleSpecifier) {
				return follow(exported.moduleSpecifier, key.text)
			}

			const binding = checker.getExportSpecifierLocalTargetSymbol(declaration)

			for (const item of binding?.declarations ?? []) {
				if (ts.isTypeOnlyImportOrExportDeclaration(item)) {
					continue
				}

				const imported = ts.findAncestor(item, ts.isImportDeclaration)

				const namedImport = imported && ts.isImportSpecifier(item)

				if (namedImport) {
					return follow(imported.moduleSpecifier, (item.propertyName ?? item.name).text)
				}

				const value = binding && binding.flags & ts.SymbolFlags.Value

				if (value) {
					return { source: "", original: key.text }
				}
			}

			return
		}

		const actualValue = !!(symbol.flags & ts.SymbolFlags.Value)

		if (actualValue) {
			return { source: "", original: name }
		}
	}

	return
}

/**
 * Учитывает модификатор type у конкретного имени в смешанном импорте или реэкспорте.
 */
export const needsValue = (moduleReference: ts.Node, name: string) => {
	const parent = moduleReference.parent

	if (ts.isImportDeclaration(parent)) {
		const clause = parent.importClause
		const bindings = clause?.namedBindings
		const matching =
			bindings &&
			ts.isNamedImports(bindings) &&
			bindings.elements.filter((item) => {
				return (item.propertyName ?? item.name).text === name
			})

		const inspectNamed = matching && matching.length && !(clause?.name && name === "default")

		if (inspectNamed) {
			return matching.some((item) => {
				return !item.isTypeOnly
			})
		}
	}

	const named = ts.isExportDeclaration(parent) && parent.exportClause && ts.isNamedExports(parent.exportClause)

	if (named) {
		for (const item of parent.exportClause.elements) {
			if ((item.propertyName ?? item.name).text === name) {
				return !item.isTypeOnly
			}
		}
	}

	return true
}
