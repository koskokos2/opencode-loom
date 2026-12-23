export const ROW_SELECTOR = ".wts-list .wts-row, .wts-list .wts-more .wts-more-button"
const OPENABLE = ".wts-session-row, .wts-new-row, .wts-pr-row, .wla-choice"
// Controls that show another list in the same place, such as Mine and Review requested.
const LIST_SWITCH = '[role="radio"], .wts-modes button'
/** How long after a list changes a click may still have been meant for the row that was there before. */
const LATE_CLICK_MS = 400

type Source = "keys" | "pointer" | "typed"

// Lists rebuild their rows when data arrives, so a row is known by its item rather than by its element.
const keyOf = (row: HTMLElement | null | undefined) => {
  if (!row) return undefined
  const { wtsKey, sessionId } = row.closest<HTMLElement>("[data-wts-key]")?.dataset ?? row.dataset
  return wtsKey ?? sessionId ?? (row.getAttribute("title") || undefined)
}

/**
 * The pop-up's one highlight, moved by the arrow keys, the pointer, or typing a search (which picks the first match).
 * Search boxes point aria-activedescendant at it so screen readers follow along.
 */
export function createRowHighlight(root: () => HTMLElement | undefined) {
  let highlighted: HTMLElement | undefined
  let source: Source | undefined
  let picked: string | undefined
  let rowIds = 0
  let frame = 0
  let scrollFirst = false
  let changedAt = -Infinity
  let pointer: { x: number; y: number; key?: string } | undefined

  const rows = () =>
    [...(root()?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? [])].filter(
      (element) => element.offsetParent !== null && !element.matches(":disabled"),
    )
  const mark = (element: HTMLElement | undefined, scroll: boolean) => {
    highlighted?.removeAttribute("data-wts-highlight")
    highlighted?.removeAttribute("aria-selected")
    highlighted = element
    if (element) {
      element.setAttribute("data-wts-highlight", "")
      if (element.getAttribute("role") === "option") element.setAttribute("aria-selected", "true")
      if (!element.id) element.id = `wts-row-${++rowIds}`
      if (source !== "pointer") root()?.setAttribute("data-wts-keys", "")
      if (scroll) element.scrollIntoView({ block: "nearest" })
    }
    for (const input of root()?.querySelectorAll<HTMLInputElement>(".wts-search input") ?? []) {
      if (element) input.setAttribute("aria-activedescendant", element.id)
      else input.removeAttribute("aria-activedescendant")
    }
  }
  const highlight = (element: HTMLElement | undefined, from?: Source, scroll = true) => {
    cancelAnimationFrame(frame)
    scrollFirst = false
    source = element ? from : undefined
    picked = keyOf(element)
    mark(element, scroll)
  }
  // Every list keeps its first openable row highlighted, with or without a search, so Enter always acts.
  const highlightFirst = (input?: HTMLInputElement, scroll = true) => {
    cancelAnimationFrame(frame)
    // Rows arriving before the frame mustn't drop the scroll the typed text asked for.
    scrollFirst ||= scroll
    // Waits a frame so the list has re-rendered for the new search text.
    frame = requestAnimationFrame(() => {
      const list = rows()
      const field = input ?? root()?.querySelector<HTMLInputElement>(".wts-search input")
      // With no search, the review step starts on its suggested folder.
      const initial = field?.value.trim() ? undefined : list.find((row) => row.matches("[data-review-initial]"))
      const first = initial ?? list.find((row) => row.matches(OPENABLE)) ?? list[0]
      if (first === highlighted && source === "typed") {
        scrollFirst = false
        return
      }
      highlight(first, "typed", scrollFirst)
    })
  }
  /**
   * Finds the highlighted item's new row after a rebuild. An item that's gone leaves nothing highlighted, so Enter
   * can't open the one that took its place, until it comes back or another row is picked.
   */
  const recover = () => {
    if (highlighted?.isConnected || !source) return
    const row = picked === undefined ? undefined : rows().find((element) => keyOf(element) === picked)
    if (row || highlighted) mark(row, false)
  }
  // Rows can arrive after the search text, such as a link pasted while the PRs tab is still loading. Until a key or
  // the pointer picks a row, the highlight follows the first match. Live updates (a session starting, a PR refreshing)
  // don't scroll a list the reader has moved.
  const listChanged = () => {
    changedAt = Date.now()
    recover()
    if (source !== "keys" && source !== "pointer") highlightFirst(undefined, !highlighted)
  }
  /** From the next change on, the highlight follows the first row again. */
  const followFirst = () => {
    if (highlighted) source = "typed"
    else highlight(undefined)
  }
  const rowAt = (event: Event) =>
    event.target instanceof Element ? event.target.closest<HTMLElement>(ROW_SELECTOR) : null
  // Controls beside a row, such as Later, act on its item too.
  const itemAt = (event: Event) =>
    keyOf(
      event.target instanceof Element ? (event.target.closest<HTMLElement>("[data-wts-key]") ?? rowAt(event)) : null,
    )
  const pointed = (event: PointerEvent, menuOpen: boolean) => {
    // Browsers also report a move when rows change under a pointer that stays still.
    if (pointer?.x === event.clientX && pointer.y === event.clientY) return
    const row = rowAt(event)
    pointer = { x: event.clientX, y: event.clientY, key: itemAt(event) }
    if (menuOpen) return
    root()?.removeAttribute("data-wts-keys")
    if (!row || row === highlighted || !root()?.contains(row) || row.matches(":disabled")) return
    highlight(row, "pointer", false)
  }
  const clicked = (event: MouseEvent) => {
    if (!(event.target instanceof Element) || !root()?.contains(event.target)) return
    if (event.target.closest(LIST_SWITCH)) return followFirst()
    // Enter clicks its row with a count of zero.
    if (event.type === "click" && event.detail === 0) return
    const key = itemAt(event)
    if (!key || !pointer?.key || key === pointer.key || Date.now() - changedAt > LATE_CLICK_MS) return
    event.preventDefault()
    event.stopPropagation()
  }
  return {
    current: () => highlighted,
    source: () => (highlighted ? source : undefined),
    rows,
    highlight,
    highlightFirst,
    recover,
    listChanged,
    followFirst,
    pointed,
    clicked,
    dispose: () => cancelAnimationFrame(frame),
  }
}
