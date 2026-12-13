import type { Accessor, Setter } from "solid-js"
import { onCleanup } from "solid-js"
import {
  JOIN_BRANCH_MIN,
  JOIN_GAP,
  NARROW_WIDTH,
  STACKED_ACTIONS_WIDTH,
  TOOLS_INLINE_WIDTH,
  WIDE_WIDTH,
} from "../layout"

export type LayoutDeps = {
  setMetaJoined: Setter<boolean>
  setNarrow: Setter<boolean>
  setStackedActions: Setter<boolean>
  setToolsInline: Setter<boolean>
  setWide: Setter<boolean>
  stackedActions: Accessor<boolean>
}

export function createLayout(deps: LayoutDeps) {
  const { setMetaJoined, setNarrow, setStackedActions, setToolsInline, setWide, stackedActions } = deps

  let root: HTMLDivElement | undefined
  const rootElement = () => root

  const observeRoot = (el: HTMLDivElement) => {
    root = el
    const observer = new ResizeObserver(([entry]) => {
      setWide(entry.contentRect.width >= WIDE_WIDTH)
      setStackedActions(entry.contentRect.width <= STACKED_ACTIONS_WIDTH)
      setNarrow(entry.contentRect.width <= NARROW_WIDTH)
      setToolsInline(entry.contentRect.width > TOOLS_INLINE_WIDTH)
    })
    observer.observe(el)
    onCleanup(() => observer.disconnect())
  }

  // Measures both meta lines at their natural width, so they join only when the author line fits whole; a joined
  // line never wraps inside, so the header is never taller than with two lines. Re-measures when the header's width
  // or content changes (reviewers loading, a button appearing).
  const observeMeta = (stack: HTMLDivElement) => {
    let frame = 0
    const measure = () => {
      frame = 0
      const rows = Array.from(stack.children)
      const branchRow = rows.at(0)
      const whoRow = rows.at(1)
      if (!branchRow || !whoRow || stackedActions()) return setMetaJoined(false)
      stack.setAttribute("data-measure", "")
      const branchWidth = branchRow.scrollWidth
      const branch = branchRow.querySelector<HTMLElement>(".wpr-branch-inline")
      const give = branch ? Math.max(0, branch.scrollWidth - JOIN_BRANCH_MIN) : 0
      const whoWidth = whoRow.scrollWidth
      stack.removeAttribute("data-measure")
      const style = getComputedStyle(stack)
      const room = stack.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      setMetaJoined(whoWidth + JOIN_GAP + branchWidth - give <= room)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    const resize = new ResizeObserver(schedule)
    const mutation = new MutationObserver(schedule)
    resize.observe(stack)
    mutation.observe(stack, { childList: true, subtree: true, characterData: true })
    // A late font changes text widths without resizing a joined line, which doesn't wrap.
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- some test DOMs have no font loading API
    void document.fonts?.ready.then(schedule)
    onCleanup(() => {
      resize.disconnect()
      mutation.disconnect()
      cancelAnimationFrame(frame)
    })
  }
  return { observeMeta, observeRoot, rootElement }
}
