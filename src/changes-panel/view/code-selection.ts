import { onCleanup } from "solid-js"
import { codeBetween, type CodeSpot, lineOf, rowAt, type ShownCode, type Side } from "../selected-code"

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

  const drop = () => {
    ends = {}
    lost = false
    seen.clear()
    watcher.disconnect()
  }
  const collect = () => {
    for (const element of diff?.querySelectorAll(".wcp-lines") ?? []) {
      const path = pathOf(element)
      const now = shownCode.get(element)?.()
      if (!path || !now) continue
      const before = seen.get(path)
      // Another version of the file: the lines selected in the one before are gone.
      if (before && before.patch !== now.patch && (ends.anchor?.path === path || ends.focus?.path === path)) {
        drop()
        return
      }
      seen.set(path, now)
    }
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

  const note = () => {
    const selection = document.getSelection()
    if (selection) chooseSide(selection)
    const { anchorNode, focusNode } = selection ?? {}
    if (!selection || !anchorNode || !focusNode) {
      // Some engines clear a selection whose rows are unmounted, and it's put back when they return.
      if (!pressed && ends.anchor && ends.focus && !isMounted(ends.anchor) && !isMounted(ends.focus)) return
      return drop()
    }
    const active = document.activeElement
    if (active?.matches("input, textarea, [contenteditable]")) return drop()
    const around = elementOf(anchorNode)?.closest<HTMLElement>(".wcp-diff") ?? undefined
    const focusAround = elementOf(focusNode)?.closest<HTMLElement>(".wcp-diff") ?? undefined
    diff = around ?? focusAround ?? diff
    if (pressed && ends.anchor && !isMounted(ends.anchor)) lost = true
    const keep = around && ends.anchor && (lost || !isMounted(ends.anchor))
    const anchor = keep ? ends.anchor : (spotAt(anchorNode, selection.anchorOffset) ?? (around && ends.anchor))
    const focus = spotAt(focusNode, selection.focusOffset) ?? (focusAround && ends.focus)
    if (!anchor && !focus) return drop()
    ends = { anchor, focus }
    collect()
    if (diff) watcher.observe(diff, { childList: true, subtree: true })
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
    if (code) {
      let left = spot.chars
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest(".wcp-wd-strike")) continue
        const length = node.textContent?.length ?? 0
        if (left <= length) return [node, left]
        left -= length
      }
      return [code, code.childNodes.length]
    }
    const lines = linesOf(spot.path)
    const rows = seen.get(spot.path)?.rows
    if (lines && rows) {
      const first = mountedRows(lines, side()).at(0)
      const above = !!first && rowAt(rows, spot.index) < rowAt(rows, Number(first.dataset.idx))
      return [lines, above ? 0 : lines.childNodes.length]
    }
    const paths = listedPaths()
    const first = diff.querySelector<HTMLElement>(".wcp-file")?.dataset.path
    const above = first !== undefined && paths.indexOf(spot.path) < paths.indexOf(first)
    return [diff, above ? 0 : diff.childNodes.length]
  }
  /** Selects again what the page lost by unmounting rows, so what looks selected is what gets copied. */
  const restore = () => {
    const selection = document.getSelection()
    const { anchor, focus } = ends
    if (pressed || !selection || !anchor || !focus) return
    if (document.activeElement?.matches("input, textarea, [contenteditable]")) return
    const { anchorNode, focusNode } = selection
    const held = (node: Node | null, offset: number) => node?.isConnected && spotAt(node, offset)
    if (!lost && held(anchorNode, selection.anchorOffset) && held(focusNode, selection.focusOffset)) return
    const start = pointOf(anchor)
    const end = pointOf(focus)
    if (!start || !end) return
    if (start[0] === anchorNode && start[1] === selection.anchorOffset)
      if (end[0] === focusNode && end[1] === selection.focusOffset) return
    selection.setBaseAndExtent(...start, ...end)
  }
  const watcher = new MutationObserver(() => {
    collect()
    restore()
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
    const paths = listedPaths()
    const files = paths.flatMap((path) => {
      const shown = seen.get(path)
      return shown ? [[path, shown] as const] : []
    })
    return codeBetween(files, anchor, focus, side()) || undefined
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
