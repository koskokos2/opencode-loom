import type { DiffLine } from "./parse"

export type MovedInfo = { role: "from" | "to"; targetIndex: number; targetLine: number; isFirst: boolean }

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
