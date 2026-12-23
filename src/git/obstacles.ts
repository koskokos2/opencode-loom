import { lstat, readdir } from "node:fs/promises"
import { dirname, join } from "node:path"

/**
 * Files other than `leaving` that restoring the missing files at `paths` would delete: git clears whatever took a
 * file's place, whether that's a folder of the same name or a file where its folder was.
 */
export async function obstacles(top: string, paths: string[], leaving: ReadonlySet<string>) {
  const found = new Set<string>()
  const checked = new Set<string>()
  const add = (path: string) => {
    if (!leaving.has(path)) found.add(path)
  }
  for (const path of paths) {
    const info = await lstat(join(top, path)).catch(() => undefined)
    if (info?.isDirectory()) {
      const entries = await readdir(join(top, path), { recursive: true, withFileTypes: true })
      for (const entry of entries)
        if (!entry.isDirectory()) add(join(path, join(entry.parentPath, entry.name).slice(join(top, path).length + 1)))
      continue
    }
    for (let folder = dirname(path); folder !== "." && !checked.has(folder); folder = dirname(folder)) {
      checked.add(folder)
      const above = await lstat(join(top, folder)).catch(() => undefined)
      if (above && !above.isDirectory()) add(folder)
    }
  }
  return [...found]
}
