import { createHash } from "node:crypto"
import { rules, version, type TRule } from "./core.js"
import { explain } from "./explain.js"

export const contract = "dsa-agent/1"

// Полное покрытие относится к узкому предикату, а не ко всей странице правил.
const formal: Partial<Record<TRule, string>> = {
	"DSA-STYLE-005": "Фигурные скобки в проверяемых ветвях if и else, кроме else if.",
	"DSA-ARCH-002": "Циклы по статически разрешённым локальным рёбрам построенного графа, включая типы.",
	"DSA-TSDOC-001": "Многострочная форма распознанного комментария TSDoc.",
	"DSA-TSDOC-002": "Ошибки разбора распознанного TSDoc настроенным парсером.",
}

const manual = [
	"Смысл требований, поведение и тесты.",
	"Выбор владельца, границы ответственности и динамические зависимости.",
	"Корректность публичного контракта и смысл документации.",
]

/**
 * Связывает проверяемый предикат с редакцией документа и границами автоматического зачёта.
 */
const describe = (id: TRule) => {
	const { title, severity, documentation, documentVersion, section, exceptions, recommendation } = explain(id)
	const condition = formal[id]

	return {
		id,
		title,
		severity,
		documentation,
		documentVersion,
		section,
		level: condition ? "full" : "partial",
		condition: condition ?? title,
		exceptions,
		manual: condition ? null : recommendation,
	}
}

/**
 * Считает отпечаток стабильной JSON-записи для локальной сверки потребителем.
 */
export const fingerprint = (value: unknown) => {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

/**
 * Собирает реестр без чтения проекта. Изменение области правила меняет отпечаток.
 */
export const ruleCoverage = () => {
	const ids = Object.keys(rules) as TRule[]
	const data = { contract, version, rules: ids.sort().map(describe), manual }

	return { ...data, registry: fingerprint(data) }
}
