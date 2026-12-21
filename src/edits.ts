import type ts from "typescript"
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import type { IEdit } from "./core.js"

/**
 * Добавляет текст по краям фрагментов, начиная с внешнего диапазона.
 * Отклоняет совпадающие диапазоны и пересечения, при которых один фрагмент не помещается внутри другого.
 */
export const applyEdits = (content: string, edits: IEdit[]) => {
	const ordered = [...edits].sort((left, right) => {
		return left.start - right.start || right.end - left.end
	})
	const stack: IEdit[] = []
	let cursor = 0
	let output = ""

	/**
	 * Дописывает остаток вложенного фрагмента и его закрывающую часть, затем сдвигает позицию чтения.
	 */
	const close = () => {
		const previous = stack.pop()!
		output += content.slice(cursor, previous.end) + previous.after
		cursor = previous.end
	}

	for (const edit of ordered) {
		while (true) {
			const completed = stack.length && stack.at(-1)!.end <= edit.start

			if (!completed) {
				break
			}
			close()
		}

		const parent = stack.at(-1)
		const conflicting =
			edit.start < cursor ||
			edit.end <= edit.start ||
			edit.end > content.length ||
			(parent && (edit.end > parent.end || (edit.start === parent.start && edit.end === parent.end)))

		if (conflicting) {
			throw new Error("Пересечение или неверный диапазон правок. Запись отменена.")
		}

		output += content.slice(cursor, edit.start) + edit.before
		cursor = edit.start
		stack.push(edit)
	}

	while (stack.length) {
		close()
	}

	return output + content.slice(cursor)
}

/**
 * Готовит временные файлы и заменяет исходники после повторной сверки. При
 * сбое пытается восстановить уже заменённые файлы и сообщает о неудачах.
 */
export const commitEdits = (root: string, sources: Map<string, string>, updates: Map<string, string>) => {
	const staged = new Map<string, string>()
	const written: string[] = []

	/**
	 * Проверяет путь, число жёстких ссылок и совпадение байтов файла
	 * со снимком. Возвращает права доступа для временной копии.
	 */
	const verify = (target: string, expected?: string) => {
		const fileStatus = fs.lstatSync(target)
		const changed =
			!fileStatus.isFile() ||
			fileStatus.nlink !== 1 ||
			fs.realpathSync(target) !== target ||
			expected === undefined ||
			!fs.readFileSync(target).equals(Buffer.from(expected, "utf8"))

		if (changed) {
			throw new Error("Файл изменён или является ссылкой. Проверьте " + target)
		}

		return fileStatus.mode
	}

	/**
	 * Записывает новую версию рядом с исходником с сохранением прав
	 * и регистрирует временный файл для последующей очистки.
	 */
	const prepare = (target: string, content: string, mode: number) => {
		const temporary = target + ".dsa-" + randomUUID()
		const handle = fs.openSync(temporary, "wx", mode)
		staged.set(target, temporary)

		try {
			fs.writeFileSync(handle, content)
			fs.fchmodSync(handle, mode)
		} finally {
			fs.closeSync(handle)
		}

		return temporary
	}

	try {
		for (const [file, output] of updates) {
			const target = path.join(root, file)
			const mode = verify(target, sources.get(file))
			prepare(target, output, mode)
		}

		for (const file of updates.keys()) {
			const target = path.join(root, file)
			verify(target, sources.get(file))
			fs.renameSync(staged.get(target)!, target)
			staged.delete(target)
			written.push(file)
		}
	} catch (error) {
		const failed: string[] = []

		for (const file of written.reverse()) {
			try {
				const target = path.join(root, file)
				const mode = verify(target, updates.get(file))
				const backup = prepare(target, sources.get(file)!, mode)
				fs.renameSync(backup, target)
				staged.delete(target)
			} catch {
				failed.push(file)
			}
		}

		if (failed.length) {
			throw new Error("Не удалось восстановить файлы " + failed.join(", "), { cause: error })
		}

		throw error
	} finally {
		for (const temporary of staged.values()) {
			fs.rmSync(temporary, { force: true })
		}
	}
}

/**
 * Описывает вставки по краям узла без перезаписи его содержимого, чтобы сохранить вложенные исправления.
 */
export const wrap = (node: ts.Node, before: string, after: string): IEdit => {
	return { start: node.getStart(), end: node.end, before, after }
}
