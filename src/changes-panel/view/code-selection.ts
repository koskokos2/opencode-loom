import { onCleanup } from "solid-js"
import { codeBetween, type CodeSpot, lineOf, movedSpot, rowAt, type ShownCode, type Side } from "../selected-code"

const shownCode = new WeakMap<Element, () => ShownCode>()
/** Lets a selection read the diff drawn in `element`, whose rows are only partly mounted. */
export const showsCode = (element: Element, shown: () => ShownCode) => void shownCode.set(element, shown)

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement)
const pathOf = (element: Element) => element.closest<HTMLElement>(".wcp-file")?.dataset.path
const mountedRows = (root: ParentNode, side: Side) =>
  [...root.querySelectorAll<HTMLElement>("[data-idx]")].filter((row) => (row.dataset.side ?? side) === side)

/** Characters of the line before a point in it, without the removed words an edited line shows struck through. */
function charsBefore(code: Element, node: Node, offset: number) {
  const range = document.createRange()
  range.selectNodeContents(code)
  range.setEnd(node, offset)
  const before = range.cloneContents()
  for (const word of before.querySelectorAll(".wcp-wd-strike")) word.remove()
  return before.textContent.length
}

/** Where in a line's text nodes a count of characters ends, or the end of the line. */
function pointIn(code: Element, chars: number, skipped?: string): [Node, number] {
  let left = chars
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (skipped && node.parentElement?.closest(skipped)) continue
    const length = node.textContent?.length ?? 0
    if (left <= length) return [node, left]
    left -= length
  }
  return [code, code.childNodes.length]
}

/** Runs `draw`, which may replace the contents of lines but not their text, and leaves the selection where it was. */
export function keepSelection(draw: () => void) {
  const selection = document.getSelection()
  if (!selection?.anchorNode || !selection.focusNode) return draw()
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection
  const held = (node: Node, offset: number) => {
    const code = elementOf(node)?.closest(".wcp-code")
    if (!code) return undefined
    const range = document.createRange()
    range.selectNodeContents(code)
    range.setEnd(node, offset)
    return { code, chars: range.toString().length }
  }
  const anchor = held(anchorNode, anchorOffset)
  const focus = held(focusNode, focusOffset)
  draw()
  const stayed =
    selection.anchorNode === anchorNode &&
    selection.anchorOffset === anchorOffset &&
    selection.focusNode === focusNode &&
    selection.focusOffset === focusOffset
  if (stayed) return
  const start = anchor ? pointIn(anchor.code, anchor.chars) : ([anchorNode, anchorOffset] as const)
  const end = focus ? pointIn(focus.code, focus.chars) : ([focusNode, focusOffset] as const)
  selection.setBaseAndExtent(...start, ...end)
}

const emptyCellAt = (node: Node | null) => node && elementOf(node)?.closest('.wcp-split-cell[data-kind="empty"]')
const typing = () => document.activeElement?.matches("input, textarea, [contenteditable]")

function spotAt(node: Node, offset: number): CodeSpot | undefined {
  const code = elementOf(node)?.closest(".wcp-code")
  const row = code?.closest<HTMLElement>("[data-idx]")
  const path = row && pathOf(row)
  if (!code || !path) return undefined
  return { path, index: Number(row.dataset.idx), chars: charsBefore(code, node, offset) }
}

/**
 * Follows the text selected in the diffs: which side of a split view it's on, and where it starts and ends once those
 * rows have scrolled out and been unmounted, which the browser forgets.
 */
export function createCodeSelection(listedPaths: () => readonly string[]) {
  let diff: HTMLElement | undefined
  let ends: { anchor?: CodeSpot; focus?: CodeSpot } = {}
  let pressed = false
  // The row a drag began in was unmounted during it, and the browser goes on from another.
  let lost = false
  // The files the selection has passed, as some may be unmounted by the time it's copied.
  const seen = new Map<string, ShownCode>()
  let paths: readonly string[] = []

  const drop = () => {
    ends = {}
    lost = false
    seen.clear()
    watcher.disconnect()
  }
  const seenFiles = () =>
    paths.flatMap((path) => {
      const shown = seen.get(path)
      return shown ? [[path, shown] as const] : []
    })
  /** The code selected, and the files it's in: a file can be listed among them without having been on screen. */
  const taken = () => {
    const { anchor, focus } = ends
    if (!anchor || !focus) return undefined
    const text = codeBetween(seenFiles(), anchor, focus, side())
    const [from, to] = [paths.indexOf(anchor.path), paths.indexOf(focus.path)].sort((a, b) => a - b)
    return text === undefined ? undefined : { text, files: paths.slice(from, to + 1).join("\n") }
  }
  /** Reads the diffs on screen. True when code changed and the selection has followed its lines to their new place. */
  const collect = () => {
    const before = new Map<string, ShownCode>()
    const now = new Map<string, ShownCode>()
    for (const element of diff?.querySelectorAll(".wcp-lines") ?? []) {
      const path = pathOf(element)
      const shown = shownCode.get(element)?.()
      if (!path || !shown) continue
      const old = seen.get(path)
      if (old && old.patch !== shown.patch) before.set(path, old)
      now.set(path, shown)
    }
    const listed = listedPaths()
    const { anchor, focus } = ends
    const relisted = seen.size > 0 && listed !== paths
    const was = before.size > 0 || relisted ? taken() : undefined
    for (const [path, shown] of now) seen.set(path, shown)
    paths = listed
    if (before.size === 0 && !relisted) return false
    const follow = (spot: CodeSpot | undefined) => {
      const old = spot && before.get(spot.path)
      const shown = spot && now.get(spot.path)
      return old && shown ? movedSpot(spot, old.lines, shown.lines) : spot
    }
    if (!anchor || !focus) {
      // The other end is outside the code, and may have been moved with the lines beside it.
      const path = (anchor ?? focus)?.path
      if (path && (before.has(path) || !listed.includes(path))) clear()
      return false
    }
    ends = { anchor: follow(anchor), focus: follow(focus) }
    const is = taken()
    if (is && was && is.text === was.text && is.files === was.files) return before.size > 0
    clear()
    return false
  }
  const clear = () => {
    drop()
    if (!typing()) document.getSelection()?.removeAllRanges()
  }
  const setSide = (side: Side | undefined) => {
    if (side) diff?.setAttribute("data-select-side", side)
    else diff?.removeAttribute("data-select-side")
  }
  const side = (): Side => (diff?.getAttribute("data-select-side") === "left" ? "left" : "right")

  /** A selection made without a press in the diff takes the new side, or the old one where that's all there is. */
  const chooseSide = (selection: Selection) => {
    diff ??= document.querySelector<HTMLElement>(".wcp-diff") ?? undefined
    if (!diff || diff.hasAttribute("data-select-side") || selection.isCollapsed || !selection.containsNode(diff, true))
      return
    if (diff.querySelector(".wcp-split-cell")) setSide(mountedRows(diff, "right").length > 0 ? "right" : "left")
  }
  /** Whether nothing outside this panel is selected along with it. */
  const onlyHere = (range: Range) => {
    const panel = diff?.closest(".wcp")
    if (!panel) return false
    const before = range.cloneRange()
    if (range.comparePoint(panel, 0) >= 0) before.setEndBefore(panel)
    else before.collapse(true)
    const after = range.cloneRange()
    if (range.comparePoint(panel, panel.childNodes.length) <= 0) after.setStartAfter(panel)
    else after.collapse(false)
    return !before.toString().trim() && !after.toString().trim()
  }

  /** The nearest code selected to an end in an empty half of a split row, on that side. */
  const besideEmpty = (selection: Selection, cell: Element, other: Node): CodeSpot | undefined => {
    const path = pathOf(cell)
    const lines = cell.closest(".wcp-lines")
    if (!path || !lines) return undefined
    const forwards = !!(cell.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING)
    const past = forwards ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING
    const row = mountedRows(lines, side())
      .filter((each) => {
        const code = each.querySelector(".wcp-code")
        return code && cell.compareDocumentPosition(each) & past && selection.containsNode(code, true)
      })
      .at(forwards ? 0 : -1)
    return row && { path, index: Number(row.dataset.idx), chars: forwards ? 0 : Infinity }
  }

  const note = () => {
    const selection = document.getSelection()
    if (selection) chooseSide(selection)
    const { anchorNode, focusNode } = selection ?? {}
    if (!selection || !anchorNode || !focusNode) {
      // Some engines clear a selection whose rows are unmounted, and it's put back when they return.
      if (!pressed && ends.anchor && ends.focus && !isMounted(ends.anchor) && !isMounted(ends.focus)) return
      return drop()
    }
    if (typing()) return drop()
    const around = elementOf(anchorNode)?.closest<HTMLElement>(".wcp-diff") ?? undefined
    const focusAround = elementOf(focusNode)?.closest<HTMLElement>(".wcp-diff") ?? undefined
    diff = around ?? focusAround ?? diff
    if (pressed && ends.anchor && !isMounted(ends.anchor)) lost = true
    const keep = around && ends.anchor && (lost || !isMounted(ends.anchor))
    const emptyAnchor = emptyCellAt(anchorNode)
    const emptyFocus = emptyCellAt(focusNode)
    const anchor = keep
      ? ends.anchor
      : emptyAnchor
        ? besideEmpty(selection, emptyAnchor, focusNode)
        : (spotAt(anchorNode, selection.anchorOffset) ?? (around && ends.anchor))
    const focus = emptyFocus
      ? besideEmpty(selection, emptyFocus, anchorNode)
      : (spotAt(focusNode, selection.focusOffset) ?? (focusAround && ends.focus))
    if (!anchor && !focus) return drop()
    ends = { anchor, focus }
    if (diff) watcher.observe(diff, { childList: true, subtree: true })
    collect()
  }
  const isMounted = (spot: CodeSpot) => !!rowOf(spot)
  const rowOf = (spot: CodeSpot) => {
    const lines = linesOf(spot.path)
    return lines && mountedRows(lines, side()).find((row) => Number(row.dataset.idx) === spot.index)
  }
  const linesOf = (path: string) =>
    [...(diff?.querySelectorAll(".wcp-lines") ?? [])].find((element) => pathOf(element) === path)

  /** Where in the page a spot is, or the edge of what's mounted on its side. */
  const pointOf = (spot: CodeSpot): [Node, number] | undefined => {
    if (!diff) return undefined
    const code = rowOf(spot)?.querySelector(".wcp-code")
    if (code) return pointIn(code, spot.chars, ".wcp-wd-strike")
    const lines = linesOf(spot.path)
    const rows = seen.get(spot.path)?.rows
    if (lines && rows) {
      const first = mountedRows(lines, side()).at(0)
      const above = !!first && rowAt(rows, spot.index) < rowAt(rows, Number(first.dataset.idx))
      return [lines, above ? 0 : lines.childNodes.length]
    }
    const first = diff.querySelector<HTMLElement>(".wcp-file")?.dataset.path
    const above = first !== undefined && paths.indexOf(spot.path) < paths.indexOf(first)
    return [diff, above ? 0 : diff.childNodes.length]
  }
  /** Selects again what the page lost by unmounting rows, so what looks selected is what gets copied. */
  const restore = (moved = false) => {
    const selection = document.getSelection()
    const { anchor, focus } = ends
    if ((pressed && !moved) || !selection || !anchor || !focus || typing()) return
    const { anchorNode, focusNode } = selection
    const held = (node: Node | null, offset: number) => node?.isConnected && spotAt(node, offset)
    if (!moved && !lost && held(anchorNode, selection.anchorOffset) && held(focusNode, selection.focusOffset)) return
    const start = pointOf(anchor)
    const end = pointOf(focus)
    if (!start || !end) return
    if (start[0] === anchorNode && start[1] === selection.anchorOffset)
      if (end[0] === focusNode && end[1] === selection.focusOffset) return
    selection.setBaseAndExtent(...start, ...end)
  }
  const watcher = new MutationObserver(() => {
    restore(collect())
  })

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return
    pressed = true
    if (event.shiftKey) return
    drop()
    diff = event.target.closest<HTMLElement>(".wcp-diff") ?? diff
    const cell = event.target.closest<HTMLElement>(".wcp-split-cell")
    if (cell || diff?.contains(event.target))
      setSide(cell?.dataset.side === "left" ? "left" : cell ? "right" : undefined)
  }
  const onPointerUp = () => {
    note()
    pressed = false
    restore()
    const selection = document.getSelection()
    // Only empty halves were dragged over, so there's nothing to copy.
    if (!ends.anchor && !ends.focus && selection && !selection.isCollapsed && emptyCellAt(selection.anchorNode))
      selection.removeAllRanges()
    lost = false
  }

  /** The mounted ends of a selection that starts or ends outside the code, as selecting everything does. */
  const edgeOf = (range: Range, end: "start" | "end"): CodeSpot | undefined => {
    const files = [...(diff ?? document).querySelectorAll(".wcp-lines")].filter((lines) => range.intersectsNode(lines))
    for (const lines of end === "start" ? files : files.reverse()) {
      const path = pathOf(lines)
      const now = shownCode.get(lines)?.()
      if (!path || !now) continue
      const whole = document.createRange()
      whole.selectNode(lines)
      const past =
        end === "start"
          ? range.compareBoundaryPoints(Range.START_TO_START, whole) <= 0
          : range.compareBoundaryPoints(Range.END_TO_END, whole) >= 0
      const at = side()
      const every = now.rows.map((row) => lineOf(row, at)).filter((index) => index !== undefined)
      const inside = mountedRows(lines, at).filter((row) => {
        const code = row.querySelector(".wcp-code")
        return code && range.intersectsNode(code)
      })
      const index = past
        ? every.at(end === "start" ? 0 : -1)
        : inside.length > 0
          ? Number(inside.at(end === "start" ? 0 : -1)?.dataset.idx)
          : undefined
      if (index !== undefined) return { path, index, chars: end === "start" ? 0 : Infinity }
    }
    return undefined
  }

  /** The code selected, or nothing when the selection has none. */
  const selectedCode = () => {
    note()
    const selection = document.getSelection()
    let { anchor, focus } = ends
    if (!anchor || !focus) {
      if (!selection || selection.isCollapsed) return undefined
      const range = selection.getRangeAt(0)
      if (!onlyHere(range)) return undefined
      const { anchorNode } = selection
      const backwards = anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
      anchor ??= edgeOf(range, backwards ? "end" : "start")
      focus ??= edgeOf(range, backwards ? "start" : "end")
      collect()
    }
    if (!anchor || !focus) return undefined
    return codeBetween(seenFiles(), anchor, focus, side()) || undefined
  }

  document.addEventListener("selectionchange", note)
  document.addEventListener("pointerdown", onPointerDown, true)
  document.addEventListener("pointerup", onPointerUp, true)
  document.addEventListener("pointercancel", onPointerUp, true)
  onCleanup(() => {
    drop()
    document.removeEventListener("selectionchange", note)
    document.removeEventListener("pointerdown", onPointerDown, true)
    document.removeEventListener("pointerup", onPointerUp, true)
    document.removeEventListener("pointercancel", onPointerUp, true)
  })
  return selectedCode
}
