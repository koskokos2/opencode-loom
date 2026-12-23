import { CONTEXT_LINES, type DiffLine } from "../diff/parse"
import { patchKey } from "./caches"
import type { LineSelection } from "./line-selection"

/** Lines an unsent comment was written on, to find again in a diff that may have changed since. */
export type KeptLines = {
  /** Fingerprints of the lines, of the first of them, and of the whole diff. */
  text: string
  first: string
  diff: string
  /** Fingerprints of the few lines on each side, and whether there are any. */
  before: string
  after: string
  hasBefore: boolean
  hasAfter: boolean
  /** Fingerprint of the lines that enclose the first one, such as its function and the `if` it's in. */
  inside: string
  /** Fingerprints of everything from the diff's start to just past the lines, and from just before them to its end. */
  head: string
  tail: string
  /** How often the diff had the same text, and whether any of the others also had the same lines on one side. */
  seen: number
  repeated: boolean
  /** Where the lines were in the old file, for a diff that leaves out part of the file. */
  partial: boolean
  position: number
  count: number
  index: number
  /** Lines from the first of them to the end of the diff. */
  left: number
  backwards: boolean
}

const NEAR = 3
// An added line becomes an unchanged one when it's staged, so the two count as the same.
const slot = (line: DiffLine | undefined) => (line ? `${line.kind === "del" ? "-" : "+"}${line.text}` : "")
const fingerprint = (lines: readonly (DiffLine | undefined)[]) => patchKey("", lines.map(slot).join("\n"))
// Past either end of the diff the slots are empty, so being first or last counts as part of what's around a line.
const beforeOf = (lines: readonly DiffLine[], from: number) =>
  fingerprint(Array.from({ length: NEAR }, (_, i) => lines[from - NEAR + i]))
const afterOf = (lines: readonly DiffLine[], end: number) =>
  fingerprint(Array.from({ length: NEAR }, (_, i) => lines[end + i]))

/** The nearest lines above that are indented less and less, by which two copies of a block can be told apart. */
function insideOf(lines: readonly DiffLine[], index: number) {
  const indentOf = (text: string) => text.length - text.trimStart().length
  const { text } = lines[index]
  // A closing line belongs to an opening one with the same indent, and an empty line to whatever is above it.
  let limit = !text.trim() ? Infinity : indentOf(text) + (/^\s*[\w@#"'`<]/.test(text) ? 0 : 1)
  const enclosing: DiffLine[] = []
  for (let i = index - 1; i >= 0 && limit > 0; i--) {
    const line = lines[i]
    if (line.kind === "del" && lines[index].kind !== "del") continue
    if (!/^\s*[\w@#"'`<]/.test(line.text) || indentOf(line.text) >= limit) continue
    limit = indentOf(line.text)
    enclosing.push(line)
  }
  return fingerprint(enclosing)
}

/** Every place with the same text, and which sides of it look the same too. */
function placesOf(kept: Pick<KeptLines, "text" | "first" | "count" | "before" | "after">, lines: readonly DiffLine[]) {
  const places: { from: number; before: boolean; after: boolean }[] = []
  for (let from = 0; from + kept.count <= lines.length; from++) {
    if (fingerprint([lines[from]]) !== kept.first) continue
    const end = from + kept.count
    if (kept.count > 1 && fingerprint(lines.slice(from, end)) !== kept.text) continue
    places.push({ from, before: beforeOf(lines, from) === kept.before, after: afterOf(lines, end) === kept.after })
  }
  return places
}

/** Whether lines of the file may be missing, so the same text can be somewhere the diff doesn't show. */
function isPartial(lines: readonly DiffLine[]) {
  const first = lines.at(0)
  if (!first || Math.max(first.old ?? 1, first.new ?? 1) > 1 || lines.some((line) => line.skipped)) return true
  // A short-context diff doesn't say that it stops before the end of the file.
  const last = lines.slice(-CONTEXT_LINES - 1)
  return last.length > CONTEXT_LINES && last.every((line, i) => (line.kind === "context") === i > 0)
}

/** The line's number in the old file, or halfway past the one before it for an added line. */
function positionOf(lines: readonly DiffLine[], index: number) {
  for (let i = index; i >= 0; i--) {
    const { old, skipped } = lines[i]
    if (old !== undefined) return i === index ? old : old + 0.5
    if (skipped) break
  }
  const next = lines.slice(index).find((line) => line.old !== undefined)
  return (next?.old ?? 1) - 0.5
}

export function keepLines({ anchor, focus, lines }: LineSelection): KeptLines {
  const from = Math.min(anchor, focus)
  const end = Math.max(anchor, focus) + 1
  const around = {
    text: fingerprint(lines.slice(from, end)),
    first: fingerprint([lines[from]]),
    before: beforeOf(lines, from),
    after: afterOf(lines, end),
    count: end - from,
  }
  const places = placesOf(around, lines)
  return {
    ...around,
    diff: fingerprint(lines),
    hasBefore: from > 0,
    hasAfter: end < lines.length,
    inside: insideOf(lines, from),
    head: fingerprint(lines.slice(0, end + NEAR)),
    tail: fingerprint(lines.slice(Math.max(0, from - NEAR))),
    seen: places.length,
    repeated: places.some((place) => place.from !== from && (place.before || place.after)),
    partial: isPartial(lines),
    position: positionOf(lines, from),
    index: from,
    left: lines.length - from,
    backwards: focus < anchor,
  }
}

/**
 * Where the lines are now. Undefined when they're gone, and also whenever they could be confused with the same text
 * elsewhere, as a comment on the wrong lines is worse than one without any.
 */
export function findKept(kept: KeptLines, lines: readonly DiffLine[]): number | undefined {
  const same = fingerprint(lines) === kept.diff
  const from = same ? kept.index : placeIn(kept, lines)
  if (from === undefined || (!same && insideOf(lines, from) !== kept.inside)) return
  // The same text can have been in a part of the file that wasn't shown then, but not at the same place in it.
  if ((kept.partial || isPartial(lines)) && positionOf(lines, from) !== kept.position) return
  return from
}

function placeIn(kept: KeptLines, lines: readonly DiffLine[]) {
  if (kept.repeated) return
  const places = placesOf(kept, lines)
  const alike = places.filter((place) => place.before || place.after)
  if (alike.length !== 1) return
  const [{ from, before, after }] = alike
  // Text that's nowhere else can have been edited on one side.
  if (kept.seen === 1 && places.length === 1)
    return (before && kept.hasBefore) || (after && kept.hasAfter) ? from : undefined
  // Deleting a block leaves another's last line next to what followed it, so repeated text needs both sides.
  if (!before || !after) return
  // More of the same text than before may be the original, edited all around, next to a new copy of it.
  if (places.length <= kept.seen) return from
  const end = from + kept.count
  const sameHead = from === kept.index && fingerprint(lines.slice(0, end + NEAR)) === kept.head
  const sameTail = lines.length - from === kept.left && fingerprint(lines.slice(Math.max(0, from - NEAR))) === kept.tail
  return sameHead || sameTail ? from : undefined
}
