export const ROW_SELECTOR = ".wts-list .wts-row, .wts-list .wts-more .wts-more-button"
const OPENABLE = ".wts-session-row, .wts-new-row, .wts-pr-row, .wla-choice"
// Controls that list something else in the same place, such as Mine and Review requested.
const LIST_SWITCH = '[role="radio"], .wts-modes button'
// A list, or the message in its place, that still waits for the answer to the latest search.
const SEARCHING = '.wts-list[aria-busy="true"], .wts-empty-message [aria-busy="true"]'
/** How long after a row changes by itself a click or Enter may still have been meant for the one before it. */
const LATE_MS = 400

type Modifiers = Pick<KeyboardEvent, "altKey" | "shiftKey">
type Source = "keys" | "pointer" | "first"

// Lists rebuild their rows when data arrives, so a row is known by its item rather than by its element.
const keyOf = (element: Element | null | undefined) =>
  element?.closest<HTMLElement>("[data-wts-key]")?.dataset.wtsKey ??
  (element?.closest(ROW_SELECTOR)?.getAttribute("title") || undefined)

/**
 * The pop-up's one highlight. It starts on the first row whenever the person changes what is listed, and moves with the
 * arrow keys and the pointer. Search boxes point aria-activedescendant at it so screen readers follow along.
 * `open` acts on a row as Enter does, with the modifiers of an Enter that waited for it.
 */
export function createRowHighlight(
  root: () => HTMLElement | undefined,
  open: (row: HTMLElement, waited: Modifiers) => void,
) {
  let highlighted: HTMLElement | undefined
  let source: Source | undefined
  let picked: string | undefined
  // The highlighted row's position among all rows, kept once it's gone so the arrow keys go on from there.
  let place = 0
  let rowIds = 0
  let frame = 0
  let scrollFirst = false
  let searching = false
  let waiting: Modifiers | undefined
  let replacedAt = -Infinity
  let pointer: { x: number; y: number; key?: string; changedAt: number } | undefined

  const elements = () => [...(root()?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? [])]
  const usable = (element: HTMLElement) => element.offsetParent !== null && !element.matches(":disabled")
  const rows = () => elements().filter(usable)
  const mark = (element: HTMLElement | undefined, scroll: boolean) => {
    highlighted?.removeAttribute("data-wts-highlight")
    highlighted?.removeAttribute("aria-selected")
    highlighted = element
    if (element) {
      place = elements().indexOf(element)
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
    frame = 0
    scrollFirst = false
    source = element && from
    if (from !== "first") waiting = undefined
    picked = keyOf(element)
    if (!element) place = 0
    mark(element, scroll)
  }
  const pending = () => !!root()?.querySelector(SEARCHING)
  const highlightFirst = () => {
    const list = rows()
    // With no search, the review step starts on its suggested folder.
    const initial = root()?.querySelector<HTMLInputElement>(".wts-search input")?.value.trim()
      ? undefined
      : list.find((row) => row.matches("[data-review-initial]"))
    const first = initial ?? list.find((row) => row.matches(OPENABLE)) ?? list[0]
    // Rows that answer the person's own search are expected to replace the ones still shown for the last.
    const answered = searching
    searching = pending()
    if (source === "first" && !answered && first !== highlighted && (!picked || keyOf(first) !== picked))
      replacedAt = Date.now()
    if (first === highlighted && source === "first") frame = 0
    else highlight(first, "first", scrollFirst)
    scrollFirst = false
    if (!waiting || searching) return
    const enter = waiting
    waiting = undefined
    if (list.length) open(first, enter)
  }
  // Waits a frame, so several changes at once move the highlight once.
  const follow = (scroll: boolean) => {
    scrollFirst ||= scroll
    if (!frame) frame = requestAnimationFrame(highlightFirst)
  }
  /** The person changed what is listed, so the first row is highlighted, also when it arrives later. */
  const restart = () => {
    highlight(undefined)
    replacedAt = -Infinity
    follow(true)
  }
  // Finds the highlighted item's new row after a rebuild. A gone item leaves nothing highlighted until it comes back.
  const recover = () => {
    if (highlighted?.isConnected || !source) return
    const row = picked === undefined ? undefined : rows().find((element) => keyOf(element) === picked)
    if (row || highlighted) mark(row, false)
  }
  /** Brings the highlight up to date before a key acts on it. */
  const settle = () => {
    recover()
    if (!frame) return
    cancelAnimationFrame(frame)
    highlightFirst()
  }
  const underPointer = () => {
    const element = pointer && document.elementFromPoint(pointer.x, pointer.y)
    return element && root()?.contains(element) ? keyOf(element) : undefined
  }
  const listChanged = () => {
    const key = underPointer()
    if (pointer && key !== pointer.key) pointer = { ...pointer, key, changedAt: Date.now() }
    recover()
    if (highlighted) place = elements().indexOf(highlighted)
    // Live updates don't scroll a list the reader has moved.
    if (source !== "keys" && source !== "pointer") follow(!highlighted)
  }
  const scrolled = () => {
    const key = underPointer()
    if (pointer && key !== pointer.key) pointer = { ...pointer, key, changedAt: -Infinity }
  }
  /** Where a move by `step` rows starts in `list`: at the highlighted row, or beside the place of the one that's gone. */
  const position = (list: HTMLElement[], step: number) => {
    const index = highlighted ? list.indexOf(highlighted) : -1
    if (index !== -1) return index
    const before = elements().slice(0, place).filter(usable).length
    return step > 0 ? before - 1 : before
  }
  const pointed = (event: PointerEvent, menuOpen: boolean) => {
    // Browsers also report a move when rows change under a pointer that stays still.
    if (pointer?.x === event.clientX && pointer.y === event.clientY) return
    const target = event.target instanceof Element ? event.target : null
    pointer = { x: event.clientX, y: event.clientY, key: keyOf(target), changedAt: -Infinity }
    if (menuOpen) return
    root()?.removeAttribute("data-wts-keys")
    const row = target?.closest<HTMLElement>(ROW_SELECTOR)
    if (!row || row === highlighted || !root()?.contains(row) || row.matches(":disabled")) return
    highlight(row, "pointer", false)
  }
  const clicked = (event: MouseEvent) => {
    waiting = undefined
    if (!(event.target instanceof Element) || !root()?.contains(event.target)) return
    if (event.type === "click" && event.target.closest(LIST_SWITCH)) return restart()
    // Enter clicks its row with a count of zero.
    if (!pointer || (event.type === "click" && event.detail === 0)) return
    // Clicks can round the pointer's position down.
    const still = Math.abs(event.clientX - pointer.x) < 1 && Math.abs(event.clientY - pointer.y) < 1
    if (!still || keyOf(event.target) === undefined || Date.now() - pointer.changedAt > LATE_MS) return
    event.preventDefault()
    event.stopPropagation()
  }
  return {
    current: () => highlighted,
    source: () => (highlighted ? source : undefined),
    /** Whether the first row has only just replaced the one highlighted before it, too recently to have been seen. */
    unseen: () => source === "first" && Date.now() - replacedAt < LATE_MS,
    pending,
    /** Opens the first answer to the running search once it's here, unless the person does something else first. */
    openFirst: ({ altKey, shiftKey }: Modifiers) => (waiting = { altKey, shiftKey }),
    waiting: () => !!waiting,
    stay: () => (waiting = undefined),
    rows,
    highlight,
    restart,
    settle,
    position,
    listChanged,
    scrolled,
    pointed,
    clicked,
    dispose: () => cancelAnimationFrame(frame),
  }
}
