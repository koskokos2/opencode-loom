import type { Context } from "@opencode/plugin/gui"
import { createTopBar } from "./changes-panel/view/top-bar"
import { createModePicker } from "./changes-panel/view/mode-picker"
import { createMoreMenu } from "./changes-panel/view/more-menu"
import { createDiffList } from "./changes-panel/view/diff-list"
import { createTreePane } from "./changes-panel/view/tree-pane"
import { createCommitBox } from "./changes-panel/view/commit-box"
import { createFilesControl } from "./changes-panel/view/files-control"
import { addIdentifierHighlight } from "./changes-panel/view/identifier-highlight"
import { createToolbar } from "./changes-panel/view/toolbar"
import { createSections } from "./changes-panel/view/sections"
import { createScroll } from "./changes-panel/view/scroll"
import { createCommit } from "./changes-panel/view/commit"
import { createLoading } from "./changes-panel/view/loading"
import { late } from "./gui/late"
import { createLineSelect } from "./changes-panel/view/line-select"
import { createExplainAndPatch } from "./changes-panel/view/explain"
import { batch, createEffect, createMemo, createSignal, on, Show, untrack, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { type ChangesPanelDeps } from "./changes-panel/deps"
import { createDiffBody } from "./changes-panel/diff-body"
import { inMode } from "./changes-panel/file-state"
import { basename } from "./changes-panel/file-tree"
import { createImageCompare } from "./changes-panel/image-compare"
import type { LineSelection } from "./changes-panel/line-selection"
import { type CommitView, type DiffMode, workingMode, type WorkMode } from "./changes-panel/modes"
import { prChangesTabId, type PrRef, prRefKey } from "./changes-panel/pr-ref"
import { type MinimapMark } from "./changes-panel/rows"
import { createFileActions } from "./changes-panel/view/actions"
import { createCopyAndKeys } from "./changes-panel/view/copy-keys"
import { createFileList } from "./changes-panel/view/files"
import { createLabels } from "./changes-panel/view/labels"
import { createMinimap } from "./changes-panel/view/minimap"
import { createTreeRows } from "./changes-panel/view/tree-rows"
import { createViewed } from "./changes-panel/view/viewed"
import { type Lane } from "./requests"
import type { BranchCommits, ChangedFile } from "./rpc/git-types"

// Part of the panel's public interface, alongside createChangesPanel.
export { prChangesTabId, prRefKey, type PrRef } from "./changes-panel/pr-ref"
export type { ScrollSpot } from "./changes-panel/scroll-spot"

export function createChangesPanel(ctx: Context, deps: ChangesPanelDeps) {
  const ui = ctx.ui
  const read = <T,>(lane: Lane, label: string, task: () => Promise<T>, signal?: AbortSignal) =>
    deps.scheduler ? deps.scheduler.schedule(lane, task, { label, signal }) : task()
  const panelKey = `${ctx.id}:changes`
  // Reveal and working requests stay set after they're handled, and the panel remounts when it's shown again for a
  // session, so what was handled is tracked here rather than per mount; otherwise a remount would replay the last one.
  let lastRevealSeq = 0
  let lastWorkingSeq = 0
  const lastWorking = () => lastWorkingSeq

  /**
   * Without `pr`, the session folder's own changes. With it, that PR's commits as on GitHub, read from `directory`
   * (a folder whose origin is the PR's repo), or with `remote`, GitHub's patches without any local folder.
   */
  function View(props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    /** A local clone this PR tab could read from instead of GitHub's diff. */
    offer?: { folder: string; use: () => void }
  }): JSX.Element {
    // In lower case, as GitHub ignores case in repo names, so the PR's saved view and place don't split by casing.
    const prKey = untrack(() => (props.pr ? prRefKey(props.pr).toLowerCase() : undefined))
    const tabKey = untrack(() => (props.pr ? `${ctx.id}:${prChangesTabId(props.pr)}` : panelKey))
    const remote = () => !!props.pr && !!props.remote
    const visible = () => {
      const current = ctx.sessions.current()
      return !!current && current.id === props.sessionID && ctx.layout.state(tabKey, current) === "visible"
    }
    // A PR tab keeps its own view beside the session's, and only ever shows the PR's commits.
    const viewKey = (sessionID: string) => (prKey ? `${sessionID}\n${prKey}` : sessionID)
    const savedTurn = (saved: { commit?: CommitView; turn?: boolean } | undefined) =>
      !prKey && !!deps.lastTurn && !saved?.commit && !!saved?.turn
    const savedView = untrack(() => deps.view?.get(viewKey(props.sessionID)))
    const [workMode, setWorkMode] = createSignal<WorkMode>(savedView?.mode ?? "unstaged")
    // A saved commit view is checked against the branch's commits once they load (see loadCommits).
    const [commitView, setCommitView] = createSignal<CommitView | undefined>(
      savedView?.commit ?? (prKey ? "all" : undefined),
    )
    const [turnView, setTurnView] = createSignal(savedTurn(savedView))
    createEffect(
      on(
        [workMode, commitView, turnView],
        ([mode, commit, turn]) => deps.view?.set(viewKey(props.sessionID), { mode, commit, turn }),
        { defer: true },
      ),
    )
    createEffect(on(commitView, (view) => view && setTurnView(false), { defer: true }))
    // The render stays mounted across session switches, so each session's own view is loaded when it's shown.
    createEffect(
      on(
        () => props.sessionID,
        (sessionID) => {
          const saved = deps.view?.get(viewKey(sessionID))
          batch(() => {
            setWorkMode(saved?.mode ?? "unstaged")
            setCommitView(saved?.commit ?? (prKey ? "all" : undefined))
            setTurnView(savedTurn(saved))
          })
        },
        { defer: true },
      ),
    )
    const preview = createMemo(() => (props.pr ? deps.prDetails?.get(props.pr) : undefined), undefined, {
      equals: (a, b) =>
        a?.repo === b?.repo &&
        a?.number === b?.number &&
        a?.branch === b?.branch &&
        a?.base === b?.base &&
        a?.headSha === b?.headSha &&
        a?.baseSha === b?.baseSha &&
        a?.id === b?.id,
    })
    const previewKey = () => prKey
    // A PR has only commits to show.
    createEffect(() => {
      if (prKey && !commitView()) setCommitView("all")
    })
    const [previewStatus, setPreviewStatus] = createSignal<{ fetching: true } | { error: string }>()
    const previewFetching = () => {
      const status = previewStatus()
      return !!preview() && !!status && "fetching" in status
    }
    const previewError = () => {
      const status = previewStatus()
      return preview() && status && "error" in status ? status.error : undefined
    }
    const mode = (): DiffMode => (turnView() ? "turn" : commitView() ? "range" : workMode())
    // Commit views and the agent turn show changes that can't be staged, discarded or committed from here.
    const readOnly = () => turnView() || !!commitView()
    const [commits, setCommits] = createSignal<BranchCommits>()
    const rangeView = () => `${props.directory}\n${commitView()}`
    const [rangeFiles, setRangeFiles] = createStore<{
      key?: string
      view?: string
      files: ChangedFile[]
      total: number
    }>({
      files: [],
      total: 0,
    })
    // The commits a commit view compares; undefined until the commit list has loaded.
    const range = createMemo(
      () => {
        const view = commitView()
        const list = commits()
        if (!view || !list?.from || !list.head) return undefined
        return view === "all" ? { from: list.from, to: list.head } : { from: `${view}^`, to: view }
      },
      undefined,
      { equals: (a, b) => a?.from === b?.from && a?.to === b?.to },
    )
    // Refreshes are reconciled by path, so unchanged files keep their rows and loaded diffs instead of re-rendering.
    const [changes, setChanges] = createStore<{
      loaded: boolean
      branch?: string
      files: ChangedFile[]
      total: number
    }>({
      loaded: false,
      files: [],
      total: 0,
    })
    // Bumped whenever the listed files are replaced or updated. Computations over the whole list depend on it and read
    // the files untracked, rather than subscribing to every field of tens of thousands of files; rows on screen still
    // track their own file.
    const [filesVersion, setFilesVersion] = createSignal(0)
    const bumpFiles = () => setFilesVersion((v) => v + 1)
    const [error, setError] = createSignal<string>()
    const [selected, setSelected] = createSignal<string>()
    const [lineSelection, setLineSelection] = createSignal<LineSelection>()
    const [draggingPath, setDraggingPath] = createSignal<string>()
    const [commentOpen, setCommentOpen] = createSignal(false)
    const [draft, setDraft] = createStore<{ text: string; to: "agent" | "pr" }>({ text: "", to: "agent" })
    createEffect(() => {
      if (!commentOpen()) setDraft("text", "")
    })
    let panelRef: HTMLDivElement | undefined
    const panelElement = () => panelRef
    const { chunkMemory, clearLineSelection, extendLineSelect, gapStates, lineRangeOf, selectionFor, startLineSelect } =
      createLineSelect({ draggingPath, lineSelection, panelElement, setCommentOpen, setDraggingPath, setLineSelection })
    createEffect(() => {
      void props.directory
      void workMode()
      void commitView()
      void turnView()
      setLineSelection(undefined)
      setCommentOpen(false)
    })
    let commitInputRef: HTMLTextAreaElement | undefined
    const commitInput = () => commitInputRef
    const setCommitInput = (element: HTMLTextAreaElement) => (commitInputRef = element)
    const {
      busy,
      canCommit,
      commitDisabledReason,
      commitMsg,
      committing,
      draftCommitMessage,
      drafting,
      enterKeys,
      failureStart,
      fixActions,
      folded,
      isMac,
      modEnter,
      modShiftEnter,
      polishingCommit,
      query,
      setBusy,
      setCommitMsg,
      setFolded,
      setPolishingCommit,
      setQuery,
      shiftEnterKeys,
      stagedCount,
      submitCommit,
      unstagedFiles,
      updateCommitMsg,
    } = createCommit({
      changes,
      commitInput,
      ctx,
      deps,
      filesVersion,
      load: (...args: Parameters<typeof load>) => load(...args),
      loadCommits: (...args: Parameters<typeof loadCommits>) => loadCommits(...args),
      props,
    })

    const minimapMarks = new Map<string, MinimapMark[]>()
    // A PR tab's diff is the same whichever folder it's read from, so its place, collapsed files and viewed seeding
    // follow the PR rather than the folder and survive a move to a local clone.
    const spotKey = () => (prKey ? `${props.sessionID}\n${prKey}` : `${props.sessionID}\n${props.directory}`)
    const {
      commitBase,
      isRunning,
      load,
      loadCommits,
      loadTurn,
      prBaseSha,
      pullRequest,
      rangeLoaded,
      rangeShown,
      remoteFiles,
      remotePatches,
      turnFiles,
      turnPatches,
    } = createLoading({
      bumpFiles,
      changes,
      chunkMemory,
      commits,
      commitView,
      ctx,
      deps,
      gapStates,
      lastWorking,
      minimapMarks,
      preview,
      prKey,
      props,
      range,
      rangeFiles,
      rangeView,
      read,
      remote,
      setChanges,
      setCommitMsg,
      setCommits,
      setCommitView,
      setError,
      setForcedFiles: late(() => setForcedFiles),
      setMinimapVer: late(() => setMinimapVer),
      setPreviewStatus,
      setRangeFiles,
      setSelected,
      setSvgPreviews: late(() => setSvgPreviews),
      spotKey,
      turnView,
      visible,
    })
    const {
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
    } = createFileList({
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
    })
    const sections = new Map<string, HTMLElement>()
    const sectionHeights = new Map<string, number>()
    const {
      lineAnchors,
      listReady,
      moveOnFrom,
      place,
      placeSoon,
      scroller,
      scrollForPerson,
      scrollHeight,
      scrollToSpot,
      scrollViewport,
      setScroller,
      setScrollHeight,
      setScrollViewport,
    } = createScroll({
      changes,
      collapsedFiles,
      commitView,
      deps,
      listed,
      previewKey,
      rangeShown,
      remote,
      remoteFiles,
      sectionHeights,
      sectionModel: () => sectionModel(),
      sections,
      setCollapsedFiles,
      setHeightsVersion: late(() => setHeightsVersion),
      spotKey,
      turnFiles,
      turnView,
      workMode,
    })
    addIdentifierHighlight({ scroller })
    // Grouped tabs hide via display:none when another tab is selected; the anchor is placed again when returning.
    createEffect(() => {
      if (!visible()) return
      const root = scroller()
      if (!root) return
      queueMicrotask(() => {
        if (root.clientHeight === 0) return
        place()
        const top = root.scrollTop
        const height = root.clientHeight
        setScrollViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
      })
    })
    const {
      bindSection,
      bodyEstimate,
      forcedFiles,
      sectionEstimates,
      sectionModel,
      sectionOffset,
      sectionWindow,
      setForcedFiles,
      setHeightsVersion,
      setSvgPreviews,
      svgPreviews,
      windowFiles,
    } = createSections({
      chunkMemory,
      collapsedFiles,
      contextLines,
      deps,
      filesVersion,
      layout,
      listed,
      listedPaths,
      listReady,
      minimapMarks,
      mode,
      place,
      props,
      scrollViewport,
      sectionHeights,
      sections,
      setMinimapVer: late(() => setMinimapVer),
      showAllLines,
    })
    const { minimapThumb, scrollFromMinimap, setMinimapCanvas, setMinimapVer, updateMinimapMarks } = createMinimap({
      collapsedFiles,
      layout,
      minimapMarks,
      scroller,
      scrollForPerson,
      scrollHeight,
      scrollViewport,
      sectionEstimates,
      sectionModel,
      setScrollHeight,
    })

    // Picking a file in the tree scrolls its diff into view, expanding it first when it was collapsed. Its header is
    // the anchor, so it stays at the top while the sections around it load and settle, until the person scrolls.
    const reveal = (path: string) => {
      setSelected(path)
      setCollapsedFiles(path, false)
      queueMicrotask(() => {
        const offset = untrack(() => sectionOffset(path))
        if (offset !== undefined) scrollToSpot({ path, offset: 0, top: offset })
      })
    }

    // A new base (a PR's target branch became known, or the folder switched branches) changes which commits count.
    // GitHub's own diff of a PR doesn't move with its base branch, so only a new head reloads it (below).
    createEffect(on([commitBase, prBaseSha], () => !remote() && void loadCommits(), { defer: true }))
    // A push to the PR shows its new commits in place; the files that didn't change keep their place and state.
    createEffect(
      on(
        () => preview()?.headSha,
        (head, before) => {
          if (!prKey || !head || head === before) return
          void loadCommits()
          const pr = untrack(preview)
          if (before && pr && untrack(visible))
            ctx.toast.show({ title: ctx.t("changes.prMoved", { number: pr.number }) })
        },
        { defer: true },
      ),
    )
    // A retargeted PR compares with another branch, so the tab starts over on it.
    createEffect(
      on(
        commitBase,
        (base, before) => {
          const pr = untrack(preview)
          if (!prKey || !pr || !base || !before || base === before || !untrack(visible)) return
          ctx.toast.show({ title: ctx.t("changes.prRetargeted", { number: pr.number, base }) })
        },
        { defer: true },
      ),
    )
    const {
      loadViewed,
      prCommentState,
      prCommentTarget,
      toggleViewed,
      viewedCount,
      viewedDisabledReason,
      viewedState,
    } = createViewed({
      commits,
      commitView,
      ctx,
      deps,
      listedPaths,
      moveOnFrom,
      preview,
      pullRequest,
      read,
      remote,
      remoteFiles,
      setCollapsedFiles,
      spotKey,
      visible,
    })

    // The list stays hidden until git answers, so it never shows files the clicked count doesn't. The requested mode
    // comes from the sidebar's last check, which may be behind, so the fresh listing has the last word unless the user
    // picked a view meanwhile. A refresh already running is new enough to answer it.
    createEffect(() => {
      const req = deps.workingTarget?.()
      if (prKey || !req || req.sessionID !== props.sessionID || req.seq === lastWorkingSeq) return
      lastWorkingSeq = req.seq
      untrack(() => {
        batch(() => {
          setCommitView(undefined)
          setTurnView(false)
          setWorkMode(req.mode)
          setQuery("")
          resetFilters()
          setChanges({ loaded: false, branch: undefined, files: [], total: 0 })
          bumpFiles()
        })
        void (isRunning() ?? load()).then(() => {
          if (lastWorkingSeq !== req.seq || commitView() || turnView() || workMode() !== req.mode) return
          const listed = changes.files
          if (listed.length === 0) return
          setWorkMode(workingMode(listed.length, listed.filter((file) => file.unstaged).length))
        })
      })
    })

    createEffect(() => {
      const req = deps.revealTarget?.()
      if (!req || req.sessionID !== props.sessionID || req.seq === lastRevealSeq || !visible()) return
      if (req.pr?.toLowerCase() !== prKey?.toLowerCase()) return
      const show = () => {
        lastRevealSeq = req.seq
        setQuery("")
        resetFilters()
        reveal(req.path)
      }
      if (remote()) {
        if (remoteFiles.loaded && remoteFiles.files.some((item) => item.path === req.path)) show()
        return
      }
      if (prKey) {
        // A single commit may not touch the file, so the PR's whole diff is shown instead.
        if (!rangeLoaded()) return
        if (rangeFiles.files.some((item) => item.path === req.path)) show()
        else if (commitView() !== "all") setCommitView("all")
        return
      }
      const working = changes.files.find((item) => item.path === req.path)
      if (working) {
        if (commitView()) setCommitView(undefined)
        setTurnView(false)
        if (!inMode(working, workMode())) setWorkMode("all")
        lastRevealSeq = req.seq
        setQuery("")
        resetFilters()
        reveal(req.path)
        return
      }
      if (!commitView() && (commits()?.commits.length ?? 0) > 0) {
        setCommitView("all")
        return
      }
      // The list still shown may be the previous view's, so wait for this range's files.
      if (rangeLoaded() && rangeFiles.files.some((item) => item.path === req.path)) {
        lastRevealSeq = req.seq
        setQuery("")
        resetFilters()
        reveal(req.path)
      }
    })
    const { canRevert, mutating, revert, startResize, toggle } = createFileActions({
      busy,
      committing,
      ctx,
      deps,
      failureStart,
      fixActions,
      load,
      props,
      readOnly,
      setBusy,
      workMode,
    })

    let modeEl: HTMLDivElement | undefined
    let branchEl: HTMLSpanElement | undefined
    let contextEl: HTMLSpanElement | undefined
    // The view buttons fold together but sit apart: Split and Collapse all, then Expand and Open in after a separator.
    let viewEl: HTMLSpanElement | undefined
    let expandEl: HTMLSpanElement | undefined
    const barParts = () => ({ modeEl, branchEl, contextEl, viewEl, expandEl })
    const setModeEl = (element: HTMLDivElement) => (modeEl = element)
    const setBranchEl = (element: HTMLSpanElement) => (branchEl = element)
    const setContextEl = (element: HTMLSpanElement) => (contextEl = element)
    const setViewEl = (element: HTMLSpanElement) => (viewEl = element)
    const setExpandEl = (element: HTMLSpanElement) => (expandEl = element)
    const {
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
    } = createToolbar({ barParts, loadCommits, loadTurn, setFilterOpen, turnView })
    const copySelectedLines = createCopyAndKeys({
      closeMenu,
      commentOpen,
      ctx,
      explainMenu,
      fileAsk,
      lineRangeOf,
      lineSelection,
      setCommentOpen,
      setExplainMenu,
      setFileAsk,
      setFilesOpen,
      setFilterOpen,
      setLineSelection,
      setMenuOpen,
      setMoreOpen,
      visible,
    })
    const { BranchName, CommitOptions, currentName, ModeButton, ModeLabel, TurnLabel, viewedCommit } = createLabels({
      commits,
      commitView,
      ctx,
      deps,
      filesVersion,
      fold,
      menuOpen,
      remote,
      remoteFiles,
      setCommitView,
      setMenuOpen,
      totals,
      turnFiles,
      turnView,
      ui,
      workMode,
    })
    const {
      applyPartialPatch,
      askAboutFile,
      canExplain,
      copiedPath,
      copyFileList,
      copyPath,
      explain,
      explainFile,
      postPrComment,
      refreshAll,
      sendSelection,
    } = createExplainAndPatch({
      clearLineSelection,
      ctx,
      deps,
      failureStart,
      fileAskText,
      fixActions,
      lineRangeOf,
      listed,
      load,
      loadCommits,
      loadViewed,
      mutating,
      prCommentTarget,
      preview,
      props,
      pullRequest,
      range,
      remote,
      selectionFor,
      setBusy,
      setCommentOpen,
      setFileAsk,
      setLineSelection,
      turnView,
      viewedCommit,
      workMode,
    })
    const { DirRow, FileRow, setTreeList, treeWindow, ViewedBox, ViewedRing, visibleTreeRows } = createTreeRows({
      canRevert,
      ctx,
      folded,
      mode,
      readOnly,
      reveal,
      revert,
      selected,
      setFolded,
      toggle,
      toggleViewed,
      tree,
      ui,
      viewedDisabledReason,
      viewedState,
      workMode,
    })
    const FilesControl = createFilesControl({
      ctx,
      deps,
      filesOpen,
      filesQuery,
      filesToggleLabel,
      hideViewed,
      listed,
      mode,
      narrow,
      readOnly,
      reveal,
      selected,
      setFilesOpen,
      setFilesQuery,
      setHideViewed,
      toggle,
      treeShown,
      ui,
      ViewedBox,
      viewedCount,
      ViewedRing,
      viewedState,
    })
    const CommitBox = createCommitBox({
      busy,
      canCommit,
      changes,
      commitDisabledReason,
      commitMsg,
      committing,
      ctx,
      deps,
      draftCommitMessage,
      drafting,
      enterKeys,
      isMac,
      modEnter,
      modShiftEnter,
      polishingCommit,
      props,
      setCommitInput,
      setPolishingCommit,
      shiftEnterKeys,
      stagedCount,
      submitCommit,
      toggle,
      ui,
      unstagedFiles,
      updateCommitMsg,
    })
    const TreePane = createTreePane({
      canRevert,
      CommitBox,
      ctx,
      deps,
      DirRow,
      FileRow,
      filterCounts,
      filterOpen,
      filters,
      hasFilter,
      modeFiles,
      query,
      readOnly,
      resetFilters,
      revert,
      setFilterOpen,
      setFilters,
      setQuery,
      setTreeList,
      startResize,
      toggle,
      treeShown,
      treeWindow,
      ui,
      visibleFiles,
      visibleTreeRows,
    })
    const DiffList = createDiffList({
      applyPartialPatch,
      askAboutFile,
      bindSection,
      bodyEstimate,
      canExplain,
      chunkMemory,
      clearLineSelection,
      collapsedFiles,
      commentOpen,
      contextLines,
      copiedPath,
      copyPath,
      copySelectedLines,
      ctx,
      deps,
      DiffBody,
      draft,
      draggingPath,
      enterKeys,
      explain,
      explainFile,
      explainMenu,
      extendLineSelect,
      fileAsk,
      fileAskText,
      forcedFiles,
      gapStates,
      hasFilter,
      isMac,
      layout,
      lineAnchors,
      listed,
      mode,
      mutating,
      panelWidth,
      placeSoon,
      postPrComment,
      prCommentState,
      preview,
      props,
      query,
      range,
      readOnly,
      remote,
      remotePatches,
      resetFilters,
      revert,
      scroller,
      scrollToSpot,
      scrollViewport,
      sectionOffset,
      sectionWindow,
      selected,
      selectionFor,
      sendSelection,
      setCollapsedFiles,
      setCommentOpen,
      setDraft,
      setExplainMenu,
      setFileAsk,
      setFileAskText,
      setForcedFiles,
      setQuery,
      setScroller,
      setSvgPreviews,
      showAllLines,
      startLineSelect,
      svgPreviews,
      toggle,
      toggleViewed,
      turnPatches,
      turnView,
      ui,
      updateMinimapMarks,
      viewedDisabledReason,
      viewedState,
      windowFiles,
      workMode,
    })
    const MoreMenu = createMoreMenu({
      allCollapsed,
      canRevert,
      contextLines,
      contextStep,
      copyFileList,
      ctx,
      deps,
      fold,
      lessContext,
      listed,
      moreContext,
      moreOpen,
      prKey,
      props,
      readOnly,
      refreshAll,
      remote,
      revert,
      setMoreOpen,
      setShowAllLines,
      showAllLines,
      splitPaused,
      toggleAll,
      ui,
      workMode,
    })
    const ModePicker = createModePicker({
      CommitOptions,
      commitsOpen,
      commitView,
      ctx,
      currentName,
      deps,
      fold,
      menuOpen,
      ModeButton,
      ModeLabel,
      prKey,
      readOnly,
      setCommitsOpen,
      setCommitView,
      setMenuOpen,
      setModeEl,
      setTurnView,
      setWorkMode,
      TurnLabel,
      turnView,
      ui,
      workMode,
    })
    const TopBar = createTopBar({
      allCollapsed,
      bindBar,
      BranchName,
      changes,
      contextLines,
      contextStep,
      ctx,
      deps,
      FilesControl,
      fold,
      lessContext,
      listed,
      ModePicker,
      moreContext,
      MoreMenu,
      preview,
      prKey,
      props,
      remote,
      setBranchEl,
      setContextEl,
      setExpandEl,
      setShowAllLines,
      setViewEl,
      showAllLines,
      splitPaused,
      splitTooltip,
      toggleAll,
      ui,
    })

    return (
      <div
        ref={(el) => {
          panelRef = el
          observeWidth(el)
        }}
        tabIndex={-1}
        class="wcp"
        classList={{ "wcp-busy": busy() }}
        style={{ "--wcp-mono": ctx.appearance.font("mono") }}
      >
        <TopBar />
        <Show when={remote() && props.offer}>
          {(offer) => (
            <div class="wcp-unlisted wcp-offer" role="status">
              <ui.Icon name="branch" size="small" />
              <span>{ctx.t("changes.cloneOffer", { folder: basename(offer().folder) })}</span>
              <button type="button" class="wcp-empty-action" onClick={() => offer().use()}>
                {ctx.t("changes.cloneUse")}
              </button>
            </div>
          )}
        </Show>
        <Show
          when={listReady()}
          fallback={
            <div class="wcp-empty wcp-empty-state">
              <Show
                when={!(commitView() && previewError()) && !error()}
                fallback={
                  <>
                    <span class="wcp-preview-error">{(commitView() && previewError()) || error()}</span>
                    <Show when={prKey}>
                      <button type="button" class="wcp-empty-action" onClick={refreshAll}>
                        {ctx.t("changes.retry")}
                      </button>
                    </Show>
                  </>
                }
              >
                <span class="wcp-loading">
                  <span class="wts-spinner" aria-hidden="true" />
                  {commitView() && previewFetching()
                    ? ctx.t("changes.previewFetching", { number: preview()?.number ?? "" })
                    : ctx.t("changes.loading")}
                </span>
              </Show>
            </div>
          }
        >
          <Show
            when={files().length > 0}
            fallback={
              <div class="wcp-empty wcp-empty-state">{ctx.t(turnView() ? "changes.turnNone" : "changes.none")}</div>
            }
          >
            <Show when={unlisted() > 0}>
              <div class="wcp-unlisted" role="status">
                <ui.Icon name="warning" size="small" />
                <span>
                  {ctx.t("changes.unlisted", {
                    shown: files().length.toLocaleString(),
                    total: (files().length + unlisted()).toLocaleString(),
                  })}
                </span>
              </div>
            </Show>
            <Show when={prKey && (previewError() || (props.pr && deps.prDetails?.error?.(props.pr)))}>
              {(message) => (
                <div class="wcp-unlisted" role="status" title={message()}>
                  <ui.Icon name="warning" size="small" />
                  <span>{ctx.t("changes.refreshFailed", { number: preview()?.number ?? "" })}</span>
                  <button type="button" class="wcp-empty-action" onClick={refreshAll}>
                    {ctx.t("changes.retry")}
                  </button>
                </div>
              )}
            </Show>
            <Show when={remote() && remoteFiles.truncated}>
              <div class="wcp-unlisted" role="status">
                <ui.Icon name="warning" size="small" />
                <span>{ctx.t("changes.remoteTruncated", { shown: files().length.toLocaleString() })}</span>
              </div>
            </Show>
            <div class="wcp-body">
              <div class="wcp-diff-wrap" style={{ "--wcp-dock-h": `${dockHeight()}px` }}>
                <DiffList />
                <Show when={listed().length > 0}>
                  <div class="wcp-minimap-wrap">
                    <canvas
                      ref={setMinimapCanvas}
                      class="wcp-minimap"
                      aria-label={ctx.t("changes.minimap")}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return
                        event.currentTarget.setPointerCapture(event.pointerId)
                        scrollFromMinimap(event.clientY)
                      }}
                      onPointerMove={(event) => {
                        if ((event.buttons & 1) === 0) return
                        scrollFromMinimap(event.clientY)
                      }}
                    />
                    <Show when={minimapThumb()}>
                      {(thumb) => <div class="wcp-minimap-thumb" style={thumb()} aria-hidden="true" />}
                    </Show>
                  </div>
                </Show>
                <Show when={!treeShown() && !readOnly()}>
                  <div class="wcp-commit-dock" ref={observeDock}>
                    <CommitBox place="dock" />
                  </div>
                </Show>
              </div>
              <TreePane />
            </div>
          </Show>
        </Show>
      </div>
    )
  }
  const { ImageCompare, LfsBadge } = createImageCompare({ ctx })
  const DiffBody = createDiffBody({ ctx, deps, ImageCompare, LfsBadge, read, ui })

  return { View, panelKey }
}
