import type { DiffLine } from "../diff/parse"

/**
 * A diff line, named so it can be found again after the layout, the context shown or the patch changes: its kind,
 * its line numbers and a hash of its text, which tells it apart once lines above it were added or removed.
 */
export type SpotLine = { kind: DiffLine["kind"]; old?: number; new?: number; hash: number }
/**
 * What's at the top of the diff column: the file there and how far into it, and the diff line there and how far into
 * that line. The line, when known, wins over the offset, which depends on estimated heights and settings. `top` is the
 * fallback when the file is gone and the files around it aren't known.
 */
export type ScrollSpot = { path?: string; offset: number; top: number; line?: SpotLine; lineOffset?: number }
/** Finds lines in a mounted diff body, in the diff column's scroll coordinates. */
export type LineAnchor = {
  /** The line painted at the top of the view and how far into it, or undefined above its first line. */
  locate: () => { line: SpotLine; within: number } | undefined
  /** Where to scroll to show `line` `within` pixels in at the top; for a hidden line, the gap that hides it. */
  place: (line: SpotLine, within: number) => number | undefined
  /** Measures the mounted chunks of a long wrapped diff now rather than when the resize observer next reports. */
  measure: () => void
}
export const textHash = (text: string) => {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0
  return hash
}
export const sameSpotLine = (a: SpotLine, b: SpotLine) =>
  a.kind === b.kind && a.old === b.old && a.new === b.new && a.hash === b.hash
// How many lines either way a saved line is looked for by its text, once lines above it were added or removed.
export const LINE_SEARCH = 2_000
/** The line whose number is closest to the saved line's, on the side it has. */
export const nearestLine = (lines: readonly DiffLine[], line: SpotLine) => {
  const side = line.old !== undefined ? "old" : "new"
  const target = line[side]
  if (target === undefined) return undefined
  let best: number | undefined
  let distance = Infinity
  lines.forEach((item, index) => {
    const number = item[side]
    if (number !== undefined && Math.abs(number - target) < distance) {
      distance = Math.abs(number - target)
      best = index
    }
  })
  return best
}
export const spotLineOf = (line: DiffLine): SpotLine => ({
  kind: line.kind,
  old: line.old,
  new: line.new,
  hash: textHash(line.text),
})
