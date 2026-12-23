// Unchanged lines kept around each change; longer unchanged stretches collapse into a bar.
export const CONTEXT_LINES = 3

export type DiffLine = {
  kind: "context" | "add" | "del"
  text: string
  old?: number
  new?: number
  headerScope?: string
  /** The line is its file's last and has no trailing newline: in the old side for "del", the new for "add", both for "context". */
  noEol?: boolean
  /** Unchanged lines the patch leaves out just before this line, as between the sections of a short-context diff. */
  skipped?: number
}

export const NO_EOL_MARKER = "\\ No newline at end of file"

/** Lines of a unified diff with their old and new line numbers; file headers and hunk markers are dropped. */
export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = []
  let old = 1
  let next = 1
  let inHunk = false
  // Lines the section still expects on each side, by its header.
  let oldLeft = 0
  let newLeft = 0
  let pendingScope: string | undefined
  let pendingSkip = 0
  for (const text of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: (.*))?$/.exec(text)
    if (hunk) {
      const oldStart = Number(hunk[1])
      const newStart = Number(hunk[3])
      // A side with no lines names the line before the section, so the other side tells where it starts.
      const skip = hunk[4] === "0" ? oldStart - old : newStart - next
      pendingSkip = Math.max(0, skip)
      old = oldStart
      next = newStart
      inHunk = true
      oldLeft = Number(hunk[2] || 1)
      newLeft = Number(hunk[4] || 1)
      pendingScope = hunk[5]?.trim() || undefined
      continue
    }
    // A file that changed type, such as to a symlink, has one patch that removes it and another that adds it.
    if (text.startsWith("diff --")) inHunk = false
    if (!inHunk) continue
    if (text.startsWith("\\")) {
      const last = lines.at(-1)
      if (last) last.noEol = true
      continue
    }
    const kind = text.startsWith("+")
      ? "add"
      : text.startsWith("-")
        ? "del"
        : // With `diff.suppressBlankEmpty`, git leaves the space out of an unchanged empty line.
          text.startsWith(" ") || (text === "" && oldLeft > 0 && newLeft > 0)
          ? "context"
          : undefined
    if (!kind) continue
    if (kind !== "add") oldLeft--
    if (kind !== "del") newLeft--
    const extra = {
      ...(pendingScope ? { headerScope: pendingScope } : {}),
      ...(pendingSkip ? { skipped: pendingSkip } : {}),
    }
    pendingScope = undefined
    pendingSkip = 0
    if (kind === "add") lines.push({ kind, text: text.slice(1), new: next++, ...extra })
    else if (kind === "del") lines.push({ kind, text: text.slice(1), old: old++, ...extra })
    else lines.push({ kind, text: text.slice(1), old: old++, new: next++, ...extra })
  }
  return lines
}

export type SplitRow = {
  left?: { line: DiffLine; index: number }
  right?: { line: DiffLine; index: number }
}

/** Pairs consecutive deletions and additions side-by-side for split view; context lines appear on both sides. */
export function splitRowsOf(lines: readonly DiffLine[], from: number, to: number): SplitRow[] {
  const rows: SplitRow[] = []
  let index = from
  while (index < to) {
    const line = lines[index]
    if (line.kind === "context") {
      rows.push({ left: { line, index }, right: { line, index } })
      index++
      continue
    }
    const dels: { line: DiffLine; index: number }[] = []
    const adds: { line: DiffLine; index: number }[] = []
    while (index < to && lines[index].kind !== "context") {
      if (lines[index].kind === "del") dels.push({ line: lines[index], index })
      else adds.push({ line: lines[index], index })
      index++
    }
    const count = Math.max(dels.length, adds.length)
    for (let k = 0; k < count; k++) rows.push({ left: dels[k], right: adds[k] })
  }
  return rows
}
