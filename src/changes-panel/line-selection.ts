import type { BlendedPair } from "../diff/inline"
import type { DiffLine } from "../diff/parse"

export type LineSelection = { path: string; anchor: number; focus: number; lines: readonly DiffLine[] }

/** The ends that take in both lines of an edit drawn as one row, or undefined if the selection already does. */
export function wholePairs(sel: { anchor: number; focus: number }, pairs: ReadonlyMap<number, BlendedPair>) {
  const lo = Math.min(sel.anchor, sel.focus)
  const hi = Math.max(sel.anchor, sel.focus)
  const from = pairs.get(lo - 1)?.addIndex === lo ? lo - 1 : lo
  const to = pairs.get(hi)?.addIndex ?? hi
  if (from === lo && to === hi) return undefined
  return sel.focus < sel.anchor ? { anchor: to, focus: from } : { anchor: from, focus: to }
}
