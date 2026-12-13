import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import type { ChangedFile } from "../../rpc/git-types"
import type { ChangesPanelDeps } from "../deps"
import { isGeneratedPath, isTestPath } from "../file-badges"
import { countsIn, inMode, statusOf } from "../file-state"
import { buildTree, filesUnder, lowerPath, samePaths } from "../file-tree"
import { CONTEXT_STEPS, NARROW_WIDTH, SPLIT_MIN_WIDTH } from "../layout"
import { type DiffMode, MODES, type WorkMode } from "../modes"

export type FileListDeps = {
  changes: { loaded: boolean; branch?: string; files: ChangedFile[]; total: number }
  commitView: Accessor<string | undefined>
  ctx: Context
  deps: ChangesPanelDeps
  filesVersion: Accessor<number>
  mode: () => DiffMode
  query: Accessor<string>
  rangeFiles: { key?: string; view?: string; files: ChangedFile[]; total: number }
  remote: () => boolean
  remoteFiles: { loaded: boolean; files: ChangedFile[]; headSha?: string; truncated: boolean }
  turnFiles: { loaded: boolean; files: ChangedFile[] }
  turnView: Accessor<boolean>
}

export function createFileList(input: FileListDeps) {
  const {
    changes,
    commitView,
    ctx,
    deps,
    filesVersion,
    mode,
    query,
    rangeFiles,
    remote,
    remoteFiles,
    turnFiles,
    turnView,
  } = input

  const [filters, setFilters] = createStore({ deleted: true, tests: true, generated: true })
  const [filterOpen, setFilterOpen] = createSignal(false)
  const hasFilter = () => !filters.deleted || !filters.tests || !filters.generated
  const resetFilters = () => setFilters({ deleted: true, tests: true, generated: true })

  const files = () =>
    remote() ? remoteFiles.files : turnView() ? turnFiles.files : commitView() ? rangeFiles.files : changes.files
  // Changed files past the server's listing limit, which the panel can't show.
  const unlisted = () => {
    if (turnView() || remote()) return 0
    const source = commitView() ? rangeFiles : changes
    return Math.max(0, source.total - source.files.length)
  }
  const modeFiles = createMemo(() => {
    void filesVersion()
    const currentMode = mode()
    const list = files()
    return untrack(() => list.filter((file) => inMode(file, currentMode)))
  })
  const filterCounts = createMemo(() => {
    const currentMode = mode()
    const list = modeFiles()
    return untrack(() => {
      let deleted = 0
      let tests = 0
      let generated = 0
      for (const file of list) {
        if (statusOf(file, currentMode) === "D") deleted++
        if (isTestPath(file.path)) tests++
        if (isGeneratedPath(file.path)) generated++
      }
      return { deleted, tests, generated }
    })
  })
  const visibleFiles = createMemo(() => {
    const currentMode = mode()
    const needle = query().trim().toLowerCase()
    const { deleted, tests, generated } = filters
    const list = modeFiles()
    if (deleted && tests && generated && !needle) return list
    return untrack(() =>
      list.filter((file) => {
        if (!deleted && statusOf(file, currentMode) === "D") return false
        if (!tests && isTestPath(file.path)) return false
        if (!generated && isGeneratedPath(file.path)) return false
        return !needle || lowerPath(file).includes(needle)
      }),
    )
  })
  // Rebuilt only when the set of listed paths changes; counts and staging update in place.
  const tree = createMemo(
    () => {
      const list = visibleFiles()
      return untrack(() => buildTree(list))
    },
    undefined,
    { equals: samePaths },
  )
  // Each working-copy mode's line totals, worked out in one pass.
  const modeTotals = createMemo(() => {
    void filesVersion()
    return untrack(() => {
      const sums: Record<WorkMode, { added: number; deleted: number }> = {
        unstaged: { added: 0, deleted: 0 },
        staged: { added: 0, deleted: 0 },
        all: { added: 0, deleted: 0 },
      }
      for (const file of changes.files) {
        for (const target of MODES) {
          if (!inMode(file, target)) continue
          const counts = countsIn(file, target)
          sums[target].added += counts.added
          sums[target].deleted += counts.deleted
        }
      }
      return sums
    })
  })
  const totals = (target: WorkMode) => modeTotals()[target]

  const listed = createMemo(() => filesUnder(tree()))
  // Paths never change for a file, so they are read once without subscribing to each.
  const listedPaths = createMemo(() => {
    const list = listed()
    return untrack(() => list.map((file) => file.path))
  })
  const [collapsedFiles, setCollapsedFiles] = createStore<Partial<Record<string, boolean>>>({})
  const [showAllLines, setShowAllLines] = createSignal(false)
  const contextStep = () => {
    const saved = deps.prefs.contextLines()
    const exact = (CONTEXT_STEPS as readonly number[]).indexOf(saved)
    if (exact !== -1) return exact
    const next = CONTEXT_STEPS.findIndex((step) => step >= saved)
    return next === -1 ? CONTEXT_STEPS.length - 1 : next
  }
  const contextLines = () => CONTEXT_STEPS[contextStep()]
  const lessContext = () => {
    if (showAllLines()) setShowAllLines(false)
    else deps.prefs.setContextLines(CONTEXT_STEPS[Math.max(0, contextStep() - 1)])
  }
  const moreContext = () =>
    deps.prefs.setContextLines(CONTEXT_STEPS[Math.min(CONTEXT_STEPS.length - 1, contextStep() + 1)])
  // Below NARROW_WIDTH the file list is dropped so the diffs keep the full width; below SPLIT_MIN_WIDTH a saved
  // split layout shows as unified until the panel widens again.
  const [panelWidth, setPanelWidth] = createSignal(Infinity)
  const narrow = () => panelWidth() < NARROW_WIDTH
  const splitPaused = () => deps.prefs.layout() === "split" && panelWidth() < SPLIT_MIN_WIDTH
  const layout = () => (splitPaused() ? "unified" : deps.prefs.layout())
  const observeWidth = (element: HTMLElement) => {
    const observer = new ResizeObserver(([entry]) => setPanelWidth(entry.contentRect.width))
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  }
  const treeShown = () => deps.fileList.shown() && !narrow()
  // The docked commit box floats over the diffs, which pad their end by its height so the last lines scroll clear.
  const [dockHeight, setDockHeight] = createSignal(0)
  const observeDock = (element: HTMLElement) => {
    const observer = new ResizeObserver(() => setDockHeight(element.offsetHeight))
    observer.observe(element)
    onCleanup(() => {
      observer.disconnect()
      setDockHeight(0)
    })
  }
  const filesToggleLabel = () => (deps.fileList.shown() ? "changes.hideFiles" : "changes.showFiles")
  const splitTooltip = () =>
    splitPaused()
      ? ctx.t("changes.splitPaused")
      : ctx.t(deps.prefs.layout() === "split" ? "changes.unified" : "changes.split")

  const allCollapsed = () => listedPaths().length > 0 && listedPaths().every((path) => collapsedFiles[path])
  const toggleAll = () => {
    const collapse = !allCollapsed()
    setCollapsedFiles(Object.fromEntries(listedPaths().map((path) => [path, collapse])))
  }
  return {
    allCollapsed,
    collapsedFiles,
    contextLines,
    contextStep,
    dockHeight,
    files,
    filesToggleLabel,
    filterCounts,
    filterOpen,
    filters,
    hasFilter,
    layout,
    lessContext,
    listed,
    listedPaths,
    modeFiles,
    moreContext,
    narrow,
    observeDock,
    observeWidth,
    panelWidth,
    resetFilters,
    setCollapsedFiles,
    setFilterOpen,
    setFilters,
    setShowAllLines,
    showAllLines,
    splitPaused,
    splitTooltip,
    toggleAll,
    totals,
    tree,
    treeShown,
    unlisted,
    visibleFiles,
  }
}
