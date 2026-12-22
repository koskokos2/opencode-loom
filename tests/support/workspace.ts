import { lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// tests/desktop/workspace.py uses the same names and marker. Never claim an unmarked directory.
const marker = ".loom-test"
const day = 24 * 60 * 60 * 1000
let root: string | undefined

function running(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

export function pruneWorkspaces(base: string) {
  const cutoff = Date.now() - day
  for (const name of readdirSync(base)) {
    const match = /^loom-(?:run-([1-9]\d{0,8})|captures)-[a-zA-Z0-9_]{6,8}$/.exec(name)
    if (!match) continue
    const path = join(base, name)
    try {
      const dir = lstatSync(path)
      if (!dir.isDirectory() || (process.getuid && dir.uid !== process.getuid())) continue
      const stamp = lstatSync(join(path, marker))
      if (!stamp.isFile() || stamp.mtimeMs > cutoff || (match[1] && running(Number(match[1])))) continue
      rmSync(path, { recursive: true, force: true })
    } catch (error) {
      // Another worker may already have removed it.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Skipping ${path}:`, error)
    }
  }
}

export function cleanupWorkspace() {
  if (!root) return
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  root = undefined
}

/** One private root per process, including all Git checkouts and fake gh state. */
export function tempDir(name = "dir") {
  if (!root) {
    const base = tmpdir()
    pruneWorkspaces(base)
    root = mkdtempSync(join(base, `loom-run-${process.pid}-`))
    process.once("exit", cleanupWorkspace)
    writeFileSync(join(root, marker), "")
  }
  return mkdtempSync(join(root, `${name}-`))
}
