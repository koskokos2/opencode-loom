import type { Accessor } from "solid-js"
import { createEffect, createSignal, onCleanup, untrack } from "solid-js"
import { BRANCH_ELLIPSIS_WIDTH, BRANCH_MIN_WIDTH } from "../layout"
import type { createFileList } from "./files"
import type { createLoading } from "./loading"

export type ToolbarDeps = {
  barParts: () => {
    modeEl: HTMLDivElement | undefined
    branchEl: HTMLSpanElement | undefined
    contextEl: HTMLSpanElement | undefined
    viewEl: HTMLSpanElement | undefined
    expandEl: HTMLSpanElement | undefined
  }
  loadCommits: ReturnType<typeof createLoading>["loadCommits"]
  loadTurn: ReturnType<typeof createLoading>["loadTurn"]
  setFilterOpen: ReturnType<typeof createFileList>["setFilterOpen"]
  turnView: Accessor<boolean>
}

export function createToolbar(deps: ToolbarDeps) {
  const { barParts, loadCommits, loadTurn, setFilterOpen, turnView } = deps
  const [menuOpen, setMenuOpen] = createSignal(false)
  // Opening the menu loads the agent turn's totals so its row shows them before it is picked.
  createEffect(() => {
    if (menuOpen() && !turnView()) void untrack(loadTurn)
  })
  const [commitsOpen, setCommitsOpen] = createSignal(false)
  const [moreOpen, setMoreOpen] = createSignal(false)
  const [explainMenu, setExplainMenu] = createSignal<string>()
  const [fileAsk, setFileAsk] = createSignal<string>()
  const [fileAskText, setFileAskText] = createSignal("")
  createEffect(() => {
    if (!fileAsk()) setFileAskText("")
  })
  const [filesOpen, setFilesOpen] = createSignal(false)
  const [filesQuery, setFilesQuery] = createSignal("")
  const [hideViewed, setHideViewed] = createSignal(false)

  // How much of the toolbar folds away, chosen from measured widths rather than fixed breakpoints: 1 moves the
  // context controls into More, 2 also the view buttons, 3 also shortens the change-view picker to its counts, and
  // 4 also reduces the branch button to its icon.
  // Widths of hidden groups are remembered from when they last showed.
  const [fold, setFold] = createSignal(0)
  const BAR_GAP = 6
  const barWidths = {
    mode: 0,
    modeCompact: 0,
    branch: 0,
    branchFixed: 0,
    branchTail: 0,
    branchCompact: 0,
    context: 0,
    view: 0,
  }
  let barEl: HTMLDivElement | undefined
  const measureBar = () => {
    if (!barEl || !barEl.isConnected) return
    const { modeEl, branchEl, contextEl, viewEl, expandEl } = barParts()
    const level = fold()
    if (modeEl?.isConnected) {
      if (level < 3) {
        barWidths.mode = modeEl.offsetWidth
        // The compact picker drops just the name and its gap. Measure both
        // sizes now so the branch doesn't flash to an icon on first resize.
        const name = modeEl.querySelector<HTMLElement>(".wcp-mode-button .wcp-mode-name")
        if (name) barWidths.modeCompact = barWidths.mode - name.offsetWidth - BAR_GAP
      } else barWidths.modeCompact = modeEl.offsetWidth
    }
    if (contextEl?.isConnected && level < 1) barWidths.context = contextEl.offsetWidth
    if (viewEl?.isConnected && expandEl?.isConnected && level < 2)
      barWidths.view = viewEl.offsetWidth + expandEl.offsetWidth
    if (!branchEl?.isConnected) {
      barWidths.branch = 0
      barWidths.branchFixed = 0
      barWidths.branchTail = 0
      barWidths.branchCompact = 0
    } else if (level < 4) {
      const start = branchEl.querySelector<HTMLElement>(".wcp-branch-start")
      const end = branchEl.querySelector<HTMLElement>(".wcp-branch-end")
      // A jump from Full width to the side panel can squeeze the slot to
      // zero before folding. That measurement loses the icons and insets.
      if (!barWidths.branch || !end || end.clientWidth) {
        const endHidden = end ? end.scrollWidth - end.clientWidth : 0
        barWidths.branch = branchEl.offsetWidth + (start ? start.scrollWidth - start.clientWidth : 0) + endHidden
        // The narrowest the button gets with the whole end of the name showing: the start cut to its ellipsis.
        barWidths.branchTail = start
          ? barWidths.branch - start.scrollWidth + Math.min(start.scrollWidth, BRANCH_ELLIPSIS_WIDTH)
          : barWidths.branch
        // A PR's number never shrinks, so the branch floor grows by its width.
        const chip = branchEl.querySelector<HTMLElement>(".wcp-branch")
        const chipItem = Array.from(branchEl.children).find((child) => chip && child.contains(chip))
        const number = branchEl.querySelector<HTMLElement>(".wcp-preview-number")
        const numberGap = chip ? parseFloat(getComputedStyle(chip).columnGap) || 0 : 0
        barWidths.branchFixed =
          (chipItem instanceof HTMLElement ? branchEl.offsetWidth - chipItem.offsetWidth : 0) +
          (number ? number.offsetWidth + numberGap : 0)
      }
    } else barWidths.branchCompact = branchEl.offsetWidth
    const style = getComputedStyle(barEl)
    let fixed = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    let items = 0
    for (const child of barEl.children) {
      if (!(child instanceof HTMLElement) || child.offsetParent === null) continue
      items++
      if (child === modeEl || child === branchEl || child === contextEl || child === viewEl || child === expandEl)
        continue
      if (child.classList.contains("wcp-spacer")) continue
      fixed += child.offsetWidth
    }
    const groups = (next: number) => (next < 1 ? 1 : 0) + (next < 2 ? 2 : 0)
    const shown = items - groups(level)
    const need = (next: number) =>
      fixed +
      BAR_GAP * (shown + groups(next) - 1) +
      (next < 3 ? barWidths.mode : barWidths.modeCompact || barWidths.mode) +
      (next < 4
        ? Math.min(barWidths.branch, Math.max(BRANCH_MIN_WIDTH + barWidths.branchFixed, barWidths.branchTail))
        : barWidths.branchCompact) +
      (next < 1 ? barWidths.context : 0) +
      (next < 2 ? barWidths.view : 0)
    const width = barEl.clientWidth
    let next = 0
    while (next < 4 && need(next) > width) next++
    if (next !== level) setFold(next)
  }
  let barFrame = 0
  const scheduleBarMeasure = () => {
    cancelAnimationFrame(barFrame)
    barFrame = requestAnimationFrame(measureBar)
  }
  const bindBar = (element: HTMLDivElement) => {
    barEl = element
    // ResizeObserver already runs after layout and before paint. Waiting one
    // more frame clips the branch suffix when controls move into More.
    const resize = new ResizeObserver(measureBar)
    resize.observe(element)
    const mutations = new MutationObserver(scheduleBarMeasure)
    mutations.observe(element, { childList: true, subtree: true, characterData: true })
    onCleanup(() => {
      cancelAnimationFrame(barFrame)
      resize.disconnect()
      mutations.disconnect()
    })
  }
  createEffect(() => {
    if (!menuOpen()) setCommitsOpen(false)
    else void loadCommits()
  })
  const closeMenu = (event: PointerEvent) => {
    if (!(event.target instanceof Element)) {
      setMenuOpen(false)
      setFilterOpen(false)
      setMoreOpen(false)
      setFilesOpen(false)
      setExplainMenu(undefined)
      return
    }
    if (!event.target.closest(".wcp-mode")) setMenuOpen(false)
    if (!event.target.closest(".wcp-explain-wrap")) setExplainMenu(undefined)
    if (!event.target.closest(".wcp-filter")) setFilterOpen(false)
    if (!event.target.closest(".wcp-more")) setMoreOpen(false)
    if (!event.target.closest(".wcp-files-menu-slot")) setFilesOpen(false)
  }
  return {
    bindBar,
    closeMenu,
    commitsOpen,
    explainMenu,
    fileAsk,
    fileAskText,
    filesOpen,
    filesQuery,
    fold,
    hideViewed,
    menuOpen,
    moreOpen,
    setCommitsOpen,
    setExplainMenu,
    setFileAsk,
    setFileAskText,
    setFilesOpen,
    setFilesQuery,
    setHideViewed,
    setMenuOpen,
    setMoreOpen,
  }
}
