import ts from "typescript"
import { valueOrigin } from "./reexports.js"

/**
 * Определяет исходное имя и модуль импорта для проверки вызовов React, MobX и проектных хуков.
 * Учитывает переименование и доступ к свойству через
 * пространство имён. Импорт типа не даёт значения для вызова.
 */
export const importedValue = (binding: ts.Declaration, member?: string, checker?: ts.TypeChecker) => {
	const imported = ts.findAncestor(binding, ts.isImportDeclaration)
	const invalid =
		!imported ||
		!ts.isStringLiteral(imported.moduleSpecifier) ||
		imported.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword

	if (invalid) {
		return
	}

	const named = ts.isImportSpecifier(binding) && !binding.isTypeOnly
	const direct = named && !member
	const defaultAlias = named && binding.propertyName?.text === "default"
	const namespace = ts.isNamespaceImport(binding) || ts.isImportClause(binding) || defaultAlias
	const original = direct ? (binding.propertyName ?? binding.name).text : namespace ? member : undefined

	if (!original) {
		return
	}

	const source = imported.moduleSpecifier.text
	const local = checker && !["react", "mobx-react", "mobx-react-lite"].includes(source)

	if (local) {
		const module = checker.getSymbolAtLocation(imported.moduleSpecifier)
		const origin = module && valueOrigin(module, original, checker)

		if (origin?.source) {
			return { ...origin, imported }
		}
	}

	return { original, source, imported }
}
