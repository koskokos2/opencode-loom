import { CONTEXT_LINES, type DiffLine, NO_EOL_MARKER } from "./parse"

const hasDiscontinuity = (prev: DiffLine, next: DiffLine) =>
  (prev.old !== undefined && next.old !== undefined && next.old - prev.old > 1) ||
  (prev.new !== undefined && next.new !== undefined && next.new - prev.new > 1)

/**
 * The patch that creates a file with these added lines, naming the path as it is so a host can check it. `mode` keeps an
 * executable file executable when an unstage is undone.
 */
export function buildNewFilePatch(path: string, lines: readonly DiffLine[], mode = "100644") {
  return [
    `diff --git a/${path} b/${path}`,
    `new file mode ${mode}`,
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.flatMap((line) => [`+${line.text}`, ...(line.noEol ? [NO_EOL_MARKER] : [])]),
    "",
  ].join("\n")
}

/**
 * Builds a unified patch applying or reversing only the changed lines in `selected`.
 * - `"forward"` targets the old side (staging unstaged changes onto the index): unselected deletions stay as context, unselected additions are omitted.
 * - `"reverse"` targets the new side (unstaging from index or discarding from worktree): unselected additions stay as context, unselected deletions are omitted.
 */
export function buildPartialPatch(
  path: string,
  lines: readonly DiffLine[],
  selected: ReadonlySet<number>,
  direction: "forward" | "reverse",
): string | undefined {
  const pickedIndices: number[] = []
  for (const idx of selected) {
    const line = lines.at(idx)
    if (line && line.kind !== "context") pickedIndices.push(idx)
  }
  if (pickedIndices.length === 0) return undefined
  pickedIndices.sort((a, b) => a - b)

  // Group selected indices into contiguous windows (merging when within 2*CONTEXT_LINES and without a line-number jump).
  const windows: [number, number][] = []
  const expandWindow = (first: number, last: number): [number, number] => {
    let from = first
    let before = 0
    while (from > 0 && before < CONTEXT_LINES) {
      if (hasDiscontinuity(lines[from - 1], lines[from])) break
      from--
      if (lines[from].kind === "context") before++
    }
    let to = last + 1
    let after = 0
    while (to < lines.length && after < CONTEXT_LINES) {
      if (hasDiscontinuity(lines[to - 1], lines[to])) break
      to++
      if (lines[to - 1].kind === "context") after++
    }
    return [from, to]
  }
  for (const idx of pickedIndices) {
    const [from, to] = expandWindow(idx, idx)
    const prev = windows.at(-1)
    if (prev && from <= prev[1]) {
      let continuous = true
      for (let k = prev[1]; k <= from && k < lines.length; k++) {
        if (k > 0 && hasDiscontinuity(lines[k - 1], lines[k])) {
          continuous = false
          break
        }
      }
      if (continuous) {
        prev[1] = Math.max(prev[1], to)
        continue
      }
    }
    windows.push([from, to])
  }

  // The base is the content the patch applies to (old side forward, new side reverse); the result is what it becomes.
  type Entry = { text: string; base: boolean; result: boolean; noEol: boolean; baseNum?: number }
  const baseKind = direction === "forward" ? "del" : "add"
  const entryOf = (i: number): Entry | undefined => {
    const line = lines[i]
    const picked = selected.has(i)
    const noEol = !!line.noEol
    const baseNum = direction === "forward" ? line.old : line.new
    if (line.kind === "context") return { text: line.text, base: true, result: true, noEol, baseNum }
    if (line.kind === baseKind) return { text: line.text, base: true, result: !picked, noEol, baseNum }
    if (picked) return { text: line.text, base: false, result: true, noEol }
  }
  // git lists a change's removed lines before its added ones (`-two -three +TWO +THREE`). Emitting them in that order
  // would put a picked `+TWO` after an unpicked `three` kept as context, so the nth removed and nth added lines go out
  // as a pair, old line first: removals keep their order and each picked line lands where the line it replaces was.
  const entriesOf = ([from, to]: [number, number]) => {
    const entries: Entry[] = []
    for (let i = from; i < to;) {
      if (lines[i].kind === "context") {
        const entry = entryOf(i)
        if (entry) entries.push(entry)
        i++
        continue
      }
      const removed: number[] = []
      const added: number[] = []
      for (; i < to && lines[i].kind !== "context"; i++) (lines[i].kind === "del" ? removed : added).push(i)
      for (let k = 0; k < Math.max(removed.length, added.length); k++) {
        for (const index of [removed.at(k), added.at(k)]) {
          const entry = index === undefined ? undefined : entryOf(index)
          if (entry) entries.push(entry)
        }
      }
    }
    return entries
  }
  const windowEntries = windows.map(entriesOf)
  // A line kept without its newline must end the result; one followed by other result lines gains a newline.
  const lastResult = windowEntries
    .flat()
    .filter((entry) => entry.result)
    .pop()

  const hunks: string[] = []
  let delta = 0
  windows.forEach(([from], w) => {
    const entries = windowEntries[w]
    if (entries.length === 0) return
    const body: string[] = []
    let oldCount = 0
    let newCount = 0
    const baseStart =
      entries.find((entry) => entry.base && entry.baseNum !== undefined)?.baseNum ??
      (() => {
        for (let i = from - 1; i >= 0; i--) {
          const num = direction === "forward" ? lines[i].old : lines[i].new
          if (num !== undefined) return num
        }
        return 0
      })()
    const emit = (sign: string, text: string, noEol: boolean) => {
      body.push(`${sign}${text}`)
      if (noEol) body.push(NO_EOL_MARKER)
    }

    for (const entry of entries) {
      const baseNoEol = entry.base && entry.noEol
      const resultNoEol = entry === lastResult && entry.noEol
      const [inOld, inNew] = direction === "forward" ? [entry.base, entry.result] : [entry.result, entry.base]
      const [oldNoEol, newNoEol] = direction === "forward" ? [baseNoEol, resultNoEol] : [resultNoEol, baseNoEol]
      if (inOld && inNew) {
        if (oldNoEol === newNoEol) emit(" ", entry.text, oldNoEol)
        else {
          emit("-", entry.text, oldNoEol)
          emit("+", entry.text, newNoEol)
        }
        oldCount++
        newCount++
      } else if (inOld) {
        emit("-", entry.text, oldNoEol)
        oldCount++
      } else {
        emit("+", entry.text, newNoEol)
        newCount++
      }
    }

    const oldStart = direction === "forward" ? baseStart : newCount === 0 ? baseStart + delta + 1 : baseStart + delta
    const newStart = direction === "forward" ? (oldCount === 0 ? baseStart + delta + 1 : baseStart + delta) : baseStart

    hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...body)
    delta += direction === "forward" ? newCount - oldCount : oldCount - newCount
  })

  if (hunks.length === 0) return undefined
  return [`--- a/${path}`, `+++ b/${path}`, ...hunks, ""].join("\n")
}
