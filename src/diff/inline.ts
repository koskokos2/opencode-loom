import type { MovedInfo } from "./moved"
import type { DiffLine } from "./parse"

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
