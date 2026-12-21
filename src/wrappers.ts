import ts from "typescript"
import { importedValue } from "./imported-value.js"

/**
 * Прослеживает импорты React и MobX через локальные константы.
 * Цикл ссылок и затенение исключают распознавание обёртки.
 */
export const importedReactName = (
	callee: ts.Expression,
	checker?: ts.TypeChecker,
	seen = new Set<ts.Node>(),
	field?: string,
): string | undefined => {
	if (seen.has(callee)) {
		return ""
	}

	seen.add(callee)
	const transparent =
		ts.isParenthesizedExpression(callee) ||
		ts.isAsExpression(callee) ||
		ts.isSatisfiesExpression(callee) ||
		ts.isNonNullExpression(callee)

	if (transparent) {
		return importedReactName(callee.expression, checker, seen, field)
	}

	const access = ts.isPropertyAccessExpression(callee)
	const bracket = ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
	const member = field ?? (access ? callee.name.text : bracket ? callee.argumentExpression.text : undefined)
	const receiver = access || bracket
	const root = receiver ? callee.expression : callee
	const binding = checker?.getSymbolAtLocation(root)?.declarations?.[0]

	if (!binding) {
		return
	}

	const alias =
		ts.isVariableDeclaration(binding) && binding.initializer && binding.parent.flags & ts.NodeFlags.Const

	if (alias) {
		return importedReactName(binding.initializer, checker, seen, member) ?? ""
	}

	const fromObject =
		ts.isBindingElement(binding) &&
		!member &&
		!binding.dotDotDotToken &&
		!binding.initializer &&
		ts.isObjectBindingPattern(binding.parent)

	if (fromObject) {
		const owner = binding.parent.parent
		const name = binding.propertyName ?? binding.name
		const fixed =
			ts.isVariableDeclaration(owner) &&
			owner.initializer &&
			owner.parent.flags & ts.NodeFlags.Const &&
			(ts.isIdentifier(name) || ts.isStringLiteralLike(name))

		if (fixed) {
			return importedReactName(owner.initializer, checker, seen, name.text) ?? ""
		}
	}

	const origin = importedValue(binding, member, checker)

	if (!origin) {
		return ""
	}

	const { original, source } = origin
	const allowed = original === "observer" ? ["mobx-react", "mobx-react-lite"] : ["react"]

	return allowed.includes(source) ? original : ""
}

/**
 * Проверяет, что функция передана через распознанные обёртки React
 * или MobX и результат присвоен переменной с заглавной буквы.
 */
export const wrappedOwner = (node: ts.Node, checker?: ts.TypeChecker) => {
	let current = node
	let wrapped = false

	while (current.parent) {
		const parent: ts.Node = current.parent
		const transparent =
			ts.isParenthesizedExpression(parent) ||
			ts.isAsExpression(parent) ||
			ts.isSatisfiesExpression(parent) ||
			ts.isNonNullExpression(parent)

		if (transparent) {
			current = parent
			continue
		}

		const wrapper =
			ts.isCallExpression(parent) &&
			parent.arguments[0] === current &&
			["observer", "forwardRef", "memo"].includes(importedReactName(parent.expression, checker) ?? "")

		if (!wrapper) {
			break
		}
		wrapped = true
		current = parent
	}

	const owned =
		wrapped &&
		ts.isVariableDeclaration(current.parent) &&
		ts.isIdentifier(current.parent.name) &&
		/^\p{Lu}/u.test(current.parent.name.text)

	return owned
}
