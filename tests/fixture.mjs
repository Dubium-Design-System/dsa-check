import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { checkProject } from "../dist/index.js"

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
export const fixture = (context, files) => {
	const root = mkdtempSync(path.join(tmpdir(), "dsa-test-"))
	context.after(() => {
		rmSync(root, { recursive: true, force: true })
	})
	const write = (file, content) => {
		const target = path.join(root, file)
		mkdirSync(path.dirname(target), { recursive: true })
		writeFileSync(target, content)
	}
	for (const [file, content] of Object.entries(files)) {
		write(file, content)
	}
	const check = (options = {}) => {
		return checkProject({ root, ...options })
	}

	const run = (...parameters) => {
		return spawnSync(process.execPath, [cli, root, ...parameters], { encoding: "utf8" })
	}

	return { root, write, check, run }
}
