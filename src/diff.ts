// Unchanged lines kept around each change; longer unchanged stretches collapse into a bar.
const CONTEXT_LINES = 3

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

const NO_EOL_MARKER = "\\ No newline at end of file"

/** Lines of a unified diff with their old and new line numbers; file headers and hunk markers are dropped. */
export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = []
  let old = 1
  let next = 1
  let inHunk = false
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
      pendingScope = hunk[5]?.trim() || undefined
      continue
    }
    if (!inHunk) continue
    if (text.startsWith("\\")) {
      const last = lines[lines.length - 1]
      if (last) last.noEol = true
      continue
    }
    const kind = text.startsWith("+")
      ? "add"
      : text.startsWith("-")
        ? "del"
        : text.startsWith(" ")
          ? "context"
          : undefined
    if (!kind) continue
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

export type Block =
  { kind: "lines"; from: number; to: number } | { kind: "gap"; id: number; from: number; to: number; scope?: string }

const SCOPE_PATTERNS = [
  /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+\S+/,
  /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\s+\S+/,
  /^(?:async\s+)?def\s+\S+/,
  /^func\s+(?:\([^)]*\)\s+)?\S+/,
  /^(?:public|private|protected|internal|static|override|virtual|final|async|\s)*[A-Za-z_][\w$<>,\s[\]]*\s+[A-Za-z_]\w*\s*\([^;]*\)\s*(?:\{|$)/,
  /^#{1,4}\s+\S+/,
  // Class members with nothing before the name, e.g. `feeFor(entry: Entry) {`; control-flow lines are excluded separately.
  /^(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*[A-Za-z_$][\w$]*\s*\([^;]*\)\s*(?::\s*[^={;]+)?\{$/,
]

const cleanScope = (raw: string) => {
  const trimmed = raw
    .trim()
    .replace(/\s*\{\s*$/, "")
    .replace(/\s+/g, " ")
  return trimmed.length > 64 ? `${trimmed.slice(0, 61)}…` : trimmed
}

const CONTROL_FLOW = /^(?:if|else|for|while|switch|catch|return|throw|await|yield|new|case|do)\b/

// Signatures whose parameters continue on the following lines. These also match multi-line calls, so they only count
// when the matching `)` line opens a body.
const OPEN_SIGNATURE_PATTERNS = [
  /^(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*[A-Za-z_$][\w$]*\s*(?:<.*>)?\s*\($/,
  /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*(?:\s*:[^=]+)?\s*=\s*(?:async\s+)?\($/,
]
const SIGNATURE_CLOSE = /^\)[^;]*(?:\{|=>|:)$/

const declarationOf = (line: DiffLine, patterns: readonly RegExp[] = SCOPE_PATTERNS): string | undefined => {
  if (line.kind === "del") return undefined
  const trimmed = line.text.trim()
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) return undefined
  if (CONTROL_FLOW.test(trimmed)) return undefined
  // Only match top-level or shallowly indented declarations so nested callbacks don't steal the scope label.
  const indent = line.text.length - line.text.trimStart().length
  if (indent > 4) return undefined
  return patterns.some((pattern) => pattern.test(trimmed)) ? cleanScope(trimmed) : undefined
}

/** The index of the `)` line that ends a parameter list opened on line `from`, if that line opens a body. */
const signatureCloseOf = (lines: readonly DiffLine[], from: number, indent: number): number | undefined => {
  for (let j = from + 1; j < lines.length && j <= from + 40; j++) {
    const line = lines[j]
    if (line.kind === "del") continue
    const trimmed = line.text.trim()
    if (!trimmed) continue
    const lineIndent = line.text.length - line.text.trimStart().length
    if (lineIndent < indent) return undefined
    if (lineIndent === indent) return trimmed.startsWith(")") && SIGNATURE_CLOSE.test(trimmed) ? j : undefined
  }
  return undefined
}

/** A declaration and the line index it sits on; `index` is -1 when it comes from a hunk header outside the patch. */
export type ScopeRef = { text: string; index: number }

/**
 * The chain of declarations enclosing each line, outermost first. A declaration closes at the first closing bracket
 * indented no deeper than itself; lines that share a chain share the same array.
 */
export function scopesOf(lines: readonly DiffLine[]): (readonly ScopeRef[])[] {
  const out = new Array<readonly ScopeRef[]>(lines.length)
  let stack: readonly (ScopeRef & { indent: number })[] = []
  // The `)` line ending a multi-line parameter list, which continues the declaration rather than closing it.
  let signatureClose = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.headerScope) stack = [{ text: cleanScope(line.headerScope), index: -1, indent: 0 }]
    if (line.kind !== "del") {
      const indent = line.text.length - line.text.trimStart().length
      if (i === signatureClose) {
        out[i] = stack
        continue
      }
      if (/^[}\])]/.test(line.text.trimStart()) && stack.some((scope) => scope.indent >= indent)) {
        out[i] = stack
        stack = stack.filter((scope) => scope.indent < indent)
        continue
      }
      let declared = declarationOf(line)
      if (line.text.trimEnd().endsWith("(")) {
        const close = signatureCloseOf(lines, i, indent)
        if (close !== undefined) {
          declared ??= declarationOf(line, OPEN_SIGNATURE_PATTERNS)
          if (declared) signatureClose = close
        }
      }
      if (declared) stack = [...stack.filter((scope) => scope.indent < indent), { text: declared, index: i, indent }]
    }
    out[i] = stack
  }
  return out
}

/** Splits diff lines into visible runs and collapsible gaps of unchanged lines. */
export function blocksOf(lines: readonly DiffLine[], contextLines = CONTEXT_LINES): Block[] {
  const blocks: Block[] = []
  let scopes: (readonly ScopeRef[])[] | undefined
  let start = 0
  let id = 0
  // Lines the patch leaves out end a run like the file's edges do, so no gap spans them.
  const edge = (index: number) => index === 0 || index === lines.length || !!lines[index].skipped
  while (start < lines.length) {
    if (lines[start].kind !== "context") {
      let end = start + 1
      while (end < lines.length && lines[end].kind !== "context" && !lines[end].skipped) end++
      blocks.push({ kind: "lines", from: start, to: end })
      start = end
      continue
    }
    let end = start + 1
    while (end < lines.length && lines[end].kind === "context" && !lines[end].skipped) end++
    const keepBefore = edge(start) ? 0 : contextLines
    const keepAfter = edge(end) ? 0 : contextLines
    if (end - start > keepBefore + keepAfter + 1) {
      if (keepBefore) blocks.push({ kind: "lines", from: start, to: start + keepBefore })
      const gapFrom = start + keepBefore
      const gapTo = end - keepAfter
      scopes ??= scopesOf(lines)
      const scope = gapTo < lines.length ? scopes[gapTo].at(-1)?.text : undefined
      blocks.push({ kind: "gap", id: id++, from: gapFrom, to: gapTo, ...(scope ? { scope } : {}) })
      if (keepAfter) blocks.push({ kind: "lines", from: gapTo, to: end })
    } else blocks.push({ kind: "lines", from: start, to: end })
    start = end
  }
  return blocks
}

export type SplitRow = {
  left?: { line: DiffLine; index: number }
  right?: { line: DiffLine; index: number }
}

export type TextRange = readonly [start: number, end: number]

const MAX_INLINE_LEN = 500
const MAX_LCS_CELLS = 4096
// Large contiguous block replacements rarely correspond line-for-line, so skip token diffing above these bounds.
const MAX_HUNK_PAIRS = 80
const MAX_FILE_PAIRS = 250

const tokenize = (text: string) => {
  const tokens: { text: string; start: number; end: number }[] = []
  const pattern = /\w+|\s+|[^\w\s]+/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length })
  }
  return tokens
}

// Unchanged text this short between two changes reads as noise, so the changes on either side merge across it.
const isSmallGap = (text: string) => text.length <= 1 || text.trim() === ""

const mergeRanges = (ranges: TextRange[], text: string): TextRange[] => {
  if (ranges.length <= 1) return ranges
  const merged: [number, number][] = [[ranges[0][0], ranges[0][1]]]
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1]
    const next = ranges[i]
    if (next[0] <= prev[1] || isSmallGap(text.slice(prev[1], next[0]))) prev[1] = Math.max(prev[1], next[1])
    else merged.push([next[0], next[1]])
  }
  return merged
}

const pairDiff = (oldText: string, newText: string): { old: TextRange[]; next: TextRange[] } | undefined => {
  if (!oldText || !newText || oldText === newText) return undefined
  if (oldText.length > MAX_INLINE_LEN || newText.length > MAX_INLINE_LEN) return undefined
  const a = tokenize(oldText)
  const b = tokenize(newText)
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix].text === b[prefix].text) prefix++
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix].text === b[b.length - 1 - suffix].text
  ) {
    suffix++
  }
  const aMid = a.slice(prefix, a.length - suffix)
  const bMid = b.slice(prefix, b.length - suffix)
  const oldRanges: TextRange[] = []
  const newRanges: TextRange[] = []
  if (aMid.length === 0) {
    if (bMid.length > 0) newRanges.push([bMid[0].start, bMid[bMid.length - 1].end])
  } else if (bMid.length === 0) {
    oldRanges.push([aMid[0].start, aMid[aMid.length - 1].end])
  } else if (aMid.length * bMid.length > MAX_LCS_CELLS) {
    oldRanges.push([aMid[0].start, aMid[aMid.length - 1].end])
    newRanges.push([bMid[0].start, bMid[bMid.length - 1].end])
  } else {
    const rows = aMid.length + 1
    const cols = bMid.length + 1
    const dp = new Uint16Array(rows * cols)
    for (let i = aMid.length - 1; i >= 0; i--) {
      for (let j = bMid.length - 1; j >= 0; j--) {
        dp[i * cols + j] =
          aMid[i].text === bMid[j].text
            ? dp[(i + 1) * cols + (j + 1)] + 1
            : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)])
      }
    }
    let i = 0
    let j = 0
    while (i < aMid.length && j < bMid.length) {
      if (aMid[i].text === bMid[j].text) {
        i++
        j++
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        oldRanges.push([aMid[i].start, aMid[i].end])
        i++
      } else {
        newRanges.push([bMid[j].start, bMid[j].end])
        j++
      }
    }
    while (i < aMid.length) oldRanges.push([aMid[i].start, aMid[i++].end])
    while (j < bMid.length) newRanges.push([bMid[j].start, bMid[j++].end])
  }
  const mergedOld = mergeRanges(oldRanges, oldText)
  const mergedNew = mergeRanges(newRanges, newText)
  // Skip highlighting when nearly the entire line changed so full-line rewrites stay calm.
  const oldChanged = mergedOld.reduce((sum, [s, e]) => sum + (e - s), 0)
  const newChanged = mergedNew.reduce((sum, [s, e]) => sum + (e - s), 0)
  const oldBase = oldText.trim().length || 1
  const newBase = newText.trim().length || 1
  if (oldChanged / oldBase > 0.75 && newChanged / newBase > 0.75) return undefined
  return { old: mergedOld, next: mergedNew }
}

/** Intra-line changed character ranges keyed by diff line index, pairing consecutive del/add runs. */
export function inlineDiffsOf(lines: readonly DiffLine[]): Map<number, TextRange[]> {
  const map = new Map<number, TextRange[]>()
  let index = 0
  let totalPairs = 0
  while (index < lines.length && totalPairs < MAX_FILE_PAIRS) {
    if (lines[index].kind === "context") {
      index++
      continue
    }
    const dels: number[] = []
    const adds: number[] = []
    while (index < lines.length && lines[index].kind !== "context") {
      if (lines[index].kind === "del") dels.push(index)
      else adds.push(index)
      index++
    }
    const pairs = Math.min(dels.length, adds.length)
    if (pairs > MAX_HUNK_PAIRS) continue
    for (let k = 0; k < pairs && totalPairs < MAX_FILE_PAIRS; k++) {
      totalPairs++
      const diff = pairDiff(lines[dels[k]].text, lines[adds[k]].text)
      if (!diff) continue
      if (diff.old.length > 0) map.set(dels[k], diff.old)
      if (diff.next.length > 0) map.set(adds[k], diff.next)
    }
  }
  return map
}

export type BlendOp = { kind: "eq" | "add" | "del"; start: number; end: number }
export type BlendedPair = { delIndex: number; addIndex: number; ops: BlendOp[] }
export type MovedInfo = { role: "from" | "to"; targetIndex: number; targetLine: number; isFirst: boolean }

const pairOps = (oldText: string, newText: string): BlendOp[] | undefined => {
  if (!oldText || !newText || oldText === newText || oldText.trim() === newText.trim()) return undefined
  if (oldText.length > MAX_INLINE_LEN || newText.length > MAX_INLINE_LEN) return undefined
  const a = tokenize(oldText)
  const b = tokenize(newText)
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix].text === b[prefix].text) prefix++
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix].text === b[b.length - 1 - suffix].text
  ) {
    suffix++
  }
  const aMid = a.slice(prefix, a.length - suffix)
  const bMid = b.slice(prefix, b.length - suffix)
  const ops: BlendOp[] = []
  const push = (kind: BlendOp["kind"], start: number, end: number) => {
    if (start >= end) return
    const prev = ops[ops.length - 1]
    if (prev && prev.kind === kind && prev.end === start) prev.end = end
    else ops.push({ kind, start, end })
  }
  if (prefix > 0) push("eq", 0, b[prefix - 1].end)
  if (aMid.length === 0) {
    if (bMid.length > 0) push("add", bMid[0].start, bMid[bMid.length - 1].end)
  } else if (bMid.length === 0) {
    push("del", aMid[0].start, aMid[aMid.length - 1].end)
  } else if (aMid.length * bMid.length > MAX_LCS_CELLS) {
    push("del", aMid[0].start, aMid[aMid.length - 1].end)
    push("add", bMid[0].start, bMid[bMid.length - 1].end)
  } else {
    const rows = aMid.length + 1
    const cols = bMid.length + 1
    const dp = new Uint16Array(rows * cols)
    for (let i = aMid.length - 1; i >= 0; i--) {
      for (let j = bMid.length - 1; j >= 0; j--) {
        dp[i * cols + j] =
          aMid[i].text === bMid[j].text
            ? dp[(i + 1) * cols + (j + 1)] + 1
            : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)])
      }
    }
    let i = 0
    let j = 0
    while (i < aMid.length && j < bMid.length) {
      if (aMid[i].text === bMid[j].text) {
        push("eq", bMid[j].start, bMid[j].end)
        i++
        j++
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        push("del", aMid[i].start, aMid[i].end)
        i++
      } else {
        push("add", bMid[j].start, bMid[j].end)
        j++
      }
    }
    while (i < aMid.length) {
      push("del", aMid[i].start, aMid[i].end)
      i++
    }
    while (j < bMid.length) {
      push("add", bMid[j].start, bMid[j].end)
      j++
    }
  }
  if (suffix > 0) push("eq", b[b.length - suffix].start, newText.length)
  let delChars = 0
  let addChars = 0
  for (const op of ops) {
    if (op.kind === "del") delChars += op.end - op.start
    else if (op.kind === "add") addChars += op.end - op.start
  }
  const oldBase = oldText.trim().length || 1
  const newBase = newText.trim().length || 1
  // Skip blending full-line rewrites so they remain crisp 2-line diffs.
  if (delChars / oldBase > 0.65 && addChars / newBase > 0.65) return undefined
  return mergeBlendGaps(ops, newText)
}

// `eq` and `add` offsets index the new text and `del` offsets index the old text; equal runs share text, so the old cursor advances by their length.
const mergeBlendGaps = (ops: readonly BlendOp[], newText: string): BlendOp[] => {
  const out: BlendOp[] = []
  let del: [number, number] | undefined
  let add: [number, number] | undefined
  let oldPos = 0
  const flush = () => {
    if (del) out.push({ kind: "del", start: del[0], end: del[1] })
    if (add) out.push({ kind: "add", start: add[0], end: add[1] })
    del = add = undefined
  }
  ops.forEach((op, k) => {
    if (op.kind === "del") {
      del = [del ? del[0] : op.start, op.end]
      oldPos = op.end
      return
    }
    if (op.kind === "add") {
      add = [add ? add[0] : op.start, op.end]
      return
    }
    const length = op.end - op.start
    const next = ops[k + 1]
    if ((del || add) && next && next.kind !== "eq" && isSmallGap(newText.slice(op.start, op.end))) {
      del = [del ? del[0] : oldPos, oldPos + length]
      add = [add ? add[0] : op.start, op.end]
    } else {
      flush()
      out.push(op)
    }
    oldPos += length
  })
  flush()
  return out
}

/** Single-line del+add hunks eligible for blended unified display, keyed by the deleted line index. */
export function blendedPairsOf(
  lines: readonly DiffLine[],
  moved: ReadonlyMap<number, MovedInfo>,
): Map<number, BlendedPair> {
  const map = new Map<number, BlendedPair>()
  let i = 0
  while (i < lines.length) {
    if (lines[i].kind === "context") {
      i++
      continue
    }
    const start = i
    let dels = 0
    let adds = 0
    while (i < lines.length && lines[i].kind !== "context") {
      if (lines[i].kind === "del") dels++
      else adds++
      i++
    }
    if (dels === 1 && adds === 1 && lines[start].kind === "del" && lines[start + 1].kind === "add") {
      if (moved.has(start) || moved.has(start + 1)) continue
      const ops = pairOps(lines[start].text, lines[start + 1].text)
      if (ops) map.set(start, { delIndex: start, addIndex: start + 1, ops })
    }
  }
  return map
}

const MIN_MOVED_LINES = 3
const MIN_MOVED_CHARS = 40

/** Detects relocated blocks (3+ trimmed lines) between deletions and additions so moves read cleanly instead of churn. */
export function movedBlocksOf(lines: readonly DiffLine[]): Map<number, MovedInfo> {
  const map = new Map<number, MovedInfo>()
  if (lines.length > 15_000) return map
  type Run = { from: number; to: number; norms: string[] }
  const delRuns: Run[] = []
  const addRuns: Run[] = []
  let i = 0
  while (i < lines.length) {
    const kind = lines[i].kind
    if (kind === "context") {
      i++
      continue
    }
    const from = i
    const norms: string[] = []
    while (i < lines.length && lines[i].kind === kind) {
      norms.push(lines[i].text.trim())
      i++
    }
    if (i - from >= MIN_MOVED_LINES) {
      const run = { from, to: i, norms }
      if (kind === "del") delRuns.push(run)
      else addRuns.push(run)
    }
  }
  if (delRuns.length === 0 || addRuns.length === 0) return map

  // Index 3-line normalized shingles from addRuns to locate candidate move destinations in O(N).
  const shingleMap = new Map<string, { runIdx: number; offset: number }[]>()
  for (let r = 0; r < addRuns.length; r++) {
    const { norms } = addRuns[r]
    for (let o = 0; o <= norms.length - MIN_MOVED_LINES; o++) {
      const key = `${norms[o]}\n${norms[o + 1]}\n${norms[o + 2]}`
      if (key.length < 18) continue
      let list = shingleMap.get(key)
      if (!list) {
        list = []
        shingleMap.set(key, list)
      }
      if (list.length < 8) list.push({ runIdx: r, offset: o })
    }
  }

  const usedDel = new Set<number>()
  const usedAdd = new Set<number>()

  for (const dRun of delRuns) {
    let o = 0
    while (o <= dRun.norms.length - MIN_MOVED_LINES) {
      if (usedDel.has(dRun.from + o)) {
        o++
        continue
      }
      const key = `${dRun.norms[o]}\n${dRun.norms[o + 1]}\n${dRun.norms[o + 2]}`
      const candidates = shingleMap.get(key)
      if (!candidates) {
        o++
        continue
      }
      let bestLen = 0
      let bestAddStart = -1
      for (const cand of candidates) {
        const aRun = addRuns[cand.runIdx]
        if (usedAdd.has(aRun.from + cand.offset)) continue
        let len = 0
        while (
          o + len < dRun.norms.length &&
          cand.offset + len < aRun.norms.length &&
          !usedDel.has(dRun.from + o + len) &&
          !usedAdd.has(aRun.from + cand.offset + len) &&
          dRun.norms[o + len] === aRun.norms[cand.offset + len]
        ) {
          len++
        }
        if (len > bestLen) {
          bestLen = len
          bestAddStart = aRun.from + cand.offset
        }
      }
      if (bestLen >= MIN_MOVED_LINES && bestAddStart !== -1) {
        let chars = 0
        for (let k = 0; k < bestLen; k++) chars += dRun.norms[o + k].length
        if (chars >= MIN_MOVED_CHARS) {
          const delStart = dRun.from + o
          const addLine = lines[bestAddStart].new ?? bestAddStart + 1
          const delLine = lines[delStart].old ?? delStart + 1
          for (let k = 0; k < bestLen; k++) {
            usedDel.add(delStart + k)
            usedAdd.add(bestAddStart + k)
            map.set(delStart + k, { role: "from", targetIndex: bestAddStart, targetLine: addLine, isFirst: k === 0 })
            map.set(bestAddStart + k, { role: "to", targetIndex: delStart, targetLine: delLine, isFirst: k === 0 })
          }
          o += bestLen
          continue
        }
      }
      o++
    }
  }
  return map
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

const hasDiscontinuity = (prev: DiffLine, next: DiffLine) =>
  (prev.old !== undefined && next.old !== undefined && next.old - prev.old > 1) ||
  (prev.new !== undefined && next.new !== undefined && next.new - prev.new > 1)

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
    const line = lines[idx]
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
    const prev = windows[windows.length - 1]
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
        entries.push(entryOf(i)!)
        i++
        continue
      }
      const removed: number[] = []
      const added: number[] = []
      for (; i < to && lines[i].kind !== "context"; i++) (lines[i].kind === "del" ? removed : added).push(i)
      for (let k = 0; k < Math.max(removed.length, added.length); k++) {
        for (const index of [removed[k], added[k]]) {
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

// GitHub's PR diff keeps this many unchanged lines around each change, and only lines inside it take comments.
const GITHUB_CONTEXT_LINES = 3

export type PrCommentPosition = {
  line: number
  side: "LEFT" | "RIGHT"
  startLine?: number
  startSide?: "LEFT" | "RIGHT"
}

/**
 * Where a review comment on `lines[from..to]` goes in GitHub's PR diff, or undefined when GitHub wouldn't accept it.
 * The lines must come from the same diff GitHub shows (same base and head, whitespace not ignored). An unchanged line
 * counts when it's within GITHUB_CONTEXT_LINES of a change; two changes that close share one section, so this also
 * keeps a range from spanning sections. A range anchors on new-file lines when it has any, else on removed lines; a
 * one-line edit selected as removed plus added comments on the added line.
 */
export function prCommentPosition(lines: readonly DiffLine[], from: number, to: number): PrCommentPosition | undefined {
  // A change's place in new-file numbering: an added line at its number, a removed line just before the next
  // new-file line (or just after the previous one at the end of a file).
  const positions: number[] = []
  let nextNew: number | undefined
  const nextNewAt: (number | undefined)[] = new Array(lines.length)
  for (let i = lines.length - 1; i >= 0; i--) {
    nextNewAt[i] = nextNew
    if (lines[i].new !== undefined) nextNew = lines[i].new
  }
  let prevNew = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.kind === "add" && line.new !== undefined) positions.push(line.new)
    if (line.kind === "del") positions.push(nextNewAt[i] !== undefined ? nextNewAt[i]! - 0.5 : prevNew + 0.5)
    if (line.new !== undefined) prevNew = line.new
  }
  positions.sort((a, b) => a - b)
  const inDiff = (n: number) => {
    let low = 0
    let high = positions.length - 1
    let best = Infinity
    while (low <= high) {
      const mid = (low + high) >> 1
      best = Math.min(best, Math.ceil(Math.abs(n - positions[mid])))
      if (positions[mid] < n) low = mid + 1
      else high = mid - 1
    }
    return best <= GITHUB_CONTEXT_LINES
  }

  let picked = lines.slice(from, to + 1)
  if (picked.length === 2 && picked[0].kind === "del" && picked[1].kind === "add") picked = [picked[1]]
  if (picked.length === 0) return undefined
  let lastNew: number | undefined
  for (const line of picked) {
    if (line.kind === "context" && (line.new === undefined || !inDiff(line.new))) return undefined
    if (line.new === undefined) continue
    // Unchanged lines hidden between two selected lines (a collapsed stretch) must be in the diff too.
    if (lastNew !== undefined && line.new - lastNew > 1) {
      if (line.new - lastNew - 1 > 2 * GITHUB_CONTEXT_LINES) return undefined
      for (let n = lastNew + 1; n < line.new; n++) if (!inDiff(n)) return undefined
    }
    lastNew = line.new
  }

  const right = picked.filter((line) => line.new !== undefined).map((line) => line.new!)
  const left = picked.filter((line) => line.kind === "del" && line.old !== undefined).map((line) => line.old!)
  const [numbers, side] = right.length > 0 ? ([right, "RIGHT"] as const) : ([left, "LEFT"] as const)
  if (numbers.length === 0) return undefined
  const first = numbers[0]
  const last = numbers[numbers.length - 1]
  return first === last ? { line: last, side } : { line: last, side, startLine: first, startSide: side }
}
