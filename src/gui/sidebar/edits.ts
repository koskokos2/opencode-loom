export type Edit = { directory: string; id: string; file: string; at: number; lines: number[] }

// Keep changed line numbers only, excluding context lines and patch contents.
export function changedLines(patch: string) {
  const lines = new Set<number>()
  let line = 0
  for (const text of patch.slice(0, 200000).split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text)
    if (hunk) line = Number(hunk[1]) || 1
    else if (line) {
      if (text.startsWith("+")) lines.add(line++)
      else if (text.startsWith("-")) lines.add(line)
      else if (text.startsWith(" ")) line++
      else line = 0
    }
    if (lines.size >= 500) break
  }
  return [...lines]
}

function relative(path: unknown, directory: string) {
  if (typeof path !== "string") return
  const prefix = directory.replaceAll("\\", "/").replace(/\/$/, "") + "/"
  const normalized = path.replaceAll("\\", "/")
  const file = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized.replace(/^\.\//, "")
  if (!file || /^(\/|[A-Za-z]:)/.test(file) || file.split("/").includes("..")) return
  return file
}

export function targets(name: string, input: Record<string, unknown>, directory: string) {
  const paths = new Set<string>()
  const add = (path: unknown) => {
    const file = relative(path, directory)
    if (file) paths.add(file)
  }
  if (["edit", "write", "multiedit"].includes(name)) add(input.filePath ?? input.path)
  if (["patch", "apply_patch"].includes(name)) {
    const patch = input.patchText ?? input.patch
    if (typeof patch === "string")
      for (const m of patch.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm)) add(m[1])
  }
  return [...paths].slice(0, 100)
}

export function overlaps(edits: Edit[], now: number) {
  const files = new Map<string, Map<string, Edit>>()
  for (const edit of edits) {
    if (now - edit.at > 10 * 60_000) continue
    const key = JSON.stringify([edit.directory, edit.file])
    const sessions = files.get(key) ?? new Map<string, Edit>()
    sessions.set(edit.id, edit)
    files.set(key, sessions)
  }
  return [...files.values()]
    .filter((group) => group.size > 1)
    .map((group) => {
      const rows = [...group.values()]
      const seen = new Set<number>()
      const shared = new Set<number>()
      for (const edit of rows)
        for (const line of edit.lines) {
          if (seen.has(line)) shared.add(line)
          seen.add(line)
        }
      return { directory: rows[0].directory, file: rows[0].file, rows, shared: [...shared].sort((a, b) => a - b) }
    })
    .sort((a, b) => b.shared.length - a.shared.length)
}
