/**
 * Проверяет, начинается ли относительный путь с src/data/,
 * чтобы определить принадлежность файла к слою данных.
 */
export const inData = (file: string) => {
	return file.startsWith("src/data/")
}

/**
 * Распознаёт индексный файл модуля для проверки его публичных экспортов и структуры.
 */
export const entry = (file: string) => {
	return /\/index\.[cm]?[jt]sx?$/.test(file)
}
