import { putLru } from "../../lru"
import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createMemo, For, Show, untrack } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import { isSvgPath } from "../../image-types"
import { KeyHint } from "../../key-hint"
import type { BranchPullRequest } from "../../rpc/github-types"

import { Checkbox } from "../checkbox"
import type { ChangesPanelDeps } from "../deps"
import type { DiffBodyProps } from "../diff-body-props"
import { badgeOf } from "../file-badges"
import { countsIn, stageStateOf, statusOf } from "../file-state"
import { basename, dirOf } from "../file-tree"
import { CHUNK_MEMORY_MAX } from "../layout"
import type { DiffMode } from "../modes"
import type { PrRef } from "../pr-ref"
import type { createFileActions } from "./actions"
import type { createCommentKeeper } from "./comment-keeper"
import type { createCommit } from "./commit"
import type { createCopyAndKeys } from "./copy-keys"
import type { createExplainAndPatch } from "./explain"
import type { createFileList } from "./files"
import type { createLineSelect } from "./line-select"
import type { createLoading } from "./loading"
import type { createMinimap } from "./minimap"
import type { createScroll } from "./scroll"
import type { createSections } from "./sections"
import type { createToolbar } from "./toolbar"
import type { createViewed } from "./viewed"

// The file heading can be anywhere in the scroller. Leave room for the
// docked commit box as well as the bottom edge of the embedded viewport.
function placeExplainMenu(menu: HTMLDivElement) {
  queueMicrotask(() => {
    const scroller = menu.closest(".wcp-diff")
    if (!menu.isConnected || !scroller || !menu.parentElement) return
    const bounds = scroller.getBoundingClientRect()
    const dock = scroller.parentElement?.querySelector(".wcp-commit-dock")?.getBoundingClientRect()
    const anchor = menu.parentElement.getBoundingClientRect()
    const bottom = dock && dock.right > anchor.right - menu.offsetWidth ? dock.top : bounds.bottom
    const below = bottom - anchor.bottom - 4
    const above = Math.min(bottom, anchor.top) - bounds.top - 4
    if (menu.offsetHeight > below && above > below) {
      menu.style.top = "auto"
      // The arrow may be visible beside the dock while the wider menu overlaps it.
      menu.style.bottom = `calc(100% + ${4 + Math.max(0, anchor.top - bottom)}px)`
    }
    menu.style.maxHeight = `${Math.max(0, below, above)}px`
  })
}

export type DiffListDeps = {
  applyPartialPatch: ReturnType<typeof createExplainAndPatch>["applyPartialPatch"]
  askAboutFile: ReturnType<typeof createExplainAndPatch>["askAboutFile"]
  bindSection: ReturnType<typeof createSections>["bindSection"]
  bodyEstimate: ReturnType<typeof createSections>["bodyEstimate"]
  canExplain: ReturnType<typeof createExplainAndPatch>["canExplain"]
  chunkMemory: ReturnType<typeof createLineSelect>["chunkMemory"]
  clearLineSelection: ReturnType<typeof createLineSelect>["clearLineSelection"]
  collapsedFiles: ReturnType<typeof createFileList>["collapsedFiles"]
  commentKeeper: ReturnType<typeof createCommentKeeper>
  commentOpen: Accessor<boolean>
  contextLines: ReturnType<typeof createFileList>["contextLines"]
  copiedPath: ReturnType<typeof createExplainAndPatch>["copiedPath"]
  copyPath: ReturnType<typeof createExplainAndPatch>["copyPath"]
  copySelectedLines: ReturnType<typeof createCopyAndKeys>
  ctx: Context
  deps: ChangesPanelDeps
  DiffBody: (props: DiffBodyProps) => JSX.Element
  draft: { text: string; to: "agent" | "pr" }
  draggingPath: Accessor<string | undefined>
  enterKeys: ReturnType<typeof createCommit>["enterKeys"]
  explain: ReturnType<typeof createExplainAndPatch>["explain"]
  explainFile: ReturnType<typeof createExplainAndPatch>["explainFile"]
  explainMenu: ReturnType<typeof createToolbar>["explainMenu"]
  extendLineSelect: ReturnType<typeof createLineSelect>["extendLineSelect"]
  fileAsk: ReturnType<typeof createToolbar>["fileAsk"]
  fitLineSelection: ReturnType<typeof createLineSelect>["fitLineSelection"]
  fileAskText: ReturnType<typeof createToolbar>["fileAskText"]
  forcedFiles: ReturnType<typeof createSections>["forcedFiles"]
  gapStates: ReturnType<typeof createLineSelect>["gapStates"]
  hasFilter: ReturnType<typeof createFileList>["hasFilter"]
  isMac: ReturnType<typeof createCommit>["isMac"]
  layout: ReturnType<typeof createFileList>["layout"]
  lineAnchors: ReturnType<typeof createScroll>["lineAnchors"]
  listed: ReturnType<typeof createFileList>["listed"]
  mode: () => DiffMode
  mutating: ReturnType<typeof createFileActions>["mutating"]
  panelWidth: ReturnType<typeof createFileList>["panelWidth"]
  placeSoon: ReturnType<typeof createScroll>["placeSoon"]
  postPrComment: ReturnType<typeof createExplainAndPatch>["postPrComment"]
  prCommentState: ReturnType<typeof createViewed>["prCommentState"]
  preview: Accessor<BranchPullRequest | undefined>
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  query: ReturnType<typeof createCommit>["query"]
  range: Accessor<{ from: string; to: string } | undefined>
  readOnly: () => boolean
  refreshes: Accessor<number>
  remote: () => boolean
  remotePatches: ReturnType<typeof createLoading>["remotePatches"]
  resetFilters: ReturnType<typeof createFileList>["resetFilters"]
  revert: ReturnType<typeof createFileActions>["revert"]
  scroller: ReturnType<typeof createScroll>["scroller"]
  scrollToSpot: ReturnType<typeof createScroll>["scrollToSpot"]
  scrollViewport: ReturnType<typeof createScroll>["scrollViewport"]
  sectionOffset: ReturnType<typeof createSections>["sectionOffset"]
  sectionWindow: ReturnType<typeof createSections>["sectionWindow"]
  selected: Accessor<string | undefined>
  selectionFor: ReturnType<typeof createLineSelect>["selectionFor"]
  sendSelection: ReturnType<typeof createExplainAndPatch>["sendSelection"]
  setCollapsedFiles: ReturnType<typeof createFileList>["setCollapsedFiles"]
  setCommentOpen: Setter<boolean>
  setDraft: SetStoreFunction<{ text: string; to: "agent" | "pr" }>
  setExplainMenu: ReturnType<typeof createToolbar>["setExplainMenu"]
  setFileAsk: ReturnType<typeof createToolbar>["setFileAsk"]
  setFileAskText: ReturnType<typeof createToolbar>["setFileAskText"]
  setForcedFiles: ReturnType<typeof createSections>["setForcedFiles"]
  setQuery: ReturnType<typeof createCommit>["setQuery"]
  setScroller: ReturnType<typeof createScroll>["setScroller"]
  setSvgPreviews: ReturnType<typeof createSections>["setSvgPreviews"]
  showAllLines: ReturnType<typeof createFileList>["showAllLines"]
  startLineSelect: ReturnType<typeof createLineSelect>["startLineSelect"]
  svgPreviews: ReturnType<typeof createSections>["svgPreviews"]
  toggle: ReturnType<typeof createFileActions>["toggle"]
  toggleViewed: ReturnType<typeof createViewed>["toggleViewed"]
  turnPatches: ReturnType<typeof createLoading>["turnPatches"]
  turnView: Accessor<boolean>
  ui: Ui
  updateMinimapMarks: ReturnType<typeof createMinimap>["updateMinimapMarks"]
  viewedDisabledReason: ReturnType<typeof createViewed>["viewedDisabledReason"]
  viewedState: ReturnType<typeof createViewed>["viewedState"]
  windowFiles: ReturnType<typeof createSections>["windowFiles"]
  workMode: Accessor<"unstaged" | "staged" | "all">
}

export function createDiffList(input: DiffListDeps) {
  const {
    applyPartialPatch,
    askAboutFile,
    bindSection,
    bodyEstimate,
    canExplain,
    chunkMemory,
    clearLineSelection,
    collapsedFiles,
    commentKeeper,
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
    fitLineSelection,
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
    refreshes,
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
  } = input

  let pressedOutside = false
  const DiffList = () => (
    <section
      class="wcp-diff"
      // Takes the focus of a click, so the keys that scroll reach it rather than the panel around it.
      tabIndex={-1}
      ref={setScroller}
      onPointerDown={(event) => {
        const { button, currentTarget, target } = event
        // Selecting a line can already have drawn the row pressed again, so it's in neither.
        pressedOutside =
          button === 0 && target instanceof Element && currentTarget.contains(target) && !target.closest(".wcp-lines")
      }}
      // Clearing on the press would close the box and move the button pressed out from under the pointer. File headers
      // keep their clicks to themselves, so it's heard on the way down.
      on:click={{
        capture: true,
        handleEvent() {
          if (pressedOutside && !commentKeeper.writing()) clearLineSelection()
          pressedOutside = false
        },
      }}
    >
      <Show
        when={listed().length > 0}
        fallback={
          <div class="wcp-empty wcp-empty-state">
            <span>{ctx.t("changes.noneInMode")}</span>
            <Show when={query().trim() || hasFilter()}>
              <button
                type="button"
                class="wcp-empty-action"
                onClick={() => {
                  setQuery("")
                  resetFilters()
                }}
              >
                {ctx.t("changes.resetFilters")}
              </button>
            </Show>
          </div>
        }
      >
        <Show when={sectionWindow().top > 0}>
          <div class="wcp-file-spacer" style={{ height: `${sectionWindow().top}px` }} aria-hidden="true" />
        </Show>
        <For each={windowFiles()}>
          {(file) => {
            const counts = () => countsIn(file, mode())
            const pathHint = () => {
              const { added, deleted } = counts()
              const path = file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path
              return added || deleted ? `${path}\n+${added} −${deleted}` : path
            }
            const badge = badgeOf(file.path)
            const fileSelection = createMemo(() => selectionFor(file.path))
            return (
              <div class="wcp-file" data-path={file.path} ref={(element) => bindSection(file.path, element)}>
                <div
                  class="wcp-file-head"
                  data-wide-counts={counts().added >= 100 || counts().deleted >= 100 ? "" : undefined}
                  classList={{
                    "wcp-selected-head": selected() === file.path,
                    "wcp-file-viewed": viewedState(file.path) === "VIEWED",
                  }}
                  onClick={() => setCollapsedFiles(file.path, !collapsedFiles[file.path])}
                >
                  <ui.Icon
                    name={collapsedFiles[file.path] ? "chevron-right" : "chevron-down"}
                    size="small"
                    class="wcp-chevron"
                  />
                  <Show when={!readOnly()}>
                    <Checkbox state={stageStateOf([file])} label={file.path} onToggle={() => toggle([file])} />
                  </Show>
                  <span class="wcp-badge" style={{ color: badge.color }}>
                    {badge.label}
                  </span>
                  <span class="wcp-path" title={pathHint()}>
                    <bdi>
                      <span class="wcp-path-dir">{dirOf(file.path)}</span>
                      <span class="wcp-path-name">{basename(file.path)}</span>
                    </bdi>
                  </span>
                  <Show when={file.oldPath !== file.path && file.oldPath}>
                    {(oldPath) => (
                      <span class="wcp-rename" title={oldPath()}>
                        ← {basename(oldPath())}
                      </span>
                    )}
                  </Show>
                  <span
                    class="wcp-copy-path"
                    data-copied={copiedPath() === file.path ? "" : undefined}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <ui.Tooltip value={ctx.t(copiedPath() === file.path ? "changes.copied" : "changes.copyPath")}>
                      <ui.IconButton
                        icon={copiedPath() === file.path ? "check" : "copy"}
                        size="small"
                        variant="ghost-muted"
                        label={ctx.t("changes.copyPath")}
                        onClick={() => void copyPath(file.path)}
                      />
                    </ui.Tooltip>
                  </span>
                  <Show
                    when={!preview() && statusOf(file, mode()) !== "D" && deps.openIn?.(props.directory, file.path)}
                  >
                    {(action) => (
                      <span class="wcp-open-file" onClick={(event) => event.stopPropagation()}>
                        <ui.Tooltip value={action().label}>
                          <ui.IconButton
                            icon={action().icon}
                            size="small"
                            variant="ghost-muted"
                            label={action().label}
                            onClick={() => action().run()}
                          />
                        </ui.Tooltip>
                      </span>
                    )}
                  </Show>
                  <Show when={mode() !== "turn" && !remote() && isSvgPath(file.path)}>
                    <span
                      class="wcp-svg-toggle"
                      data-on={svgPreviews[file.path] ? "" : undefined}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <ui.Tooltip
                        value={ctx.t(svgPreviews[file.path] ? "changes.showSvgDiff" : "changes.showSvgPreview")}
                      >
                        <ui.IconButton
                          icon={svgPreviews[file.path] ? "code-lines" : "photo"}
                          size="small"
                          variant="ghost-muted"
                          label={ctx.t(svgPreviews[file.path] ? "changes.showSvgDiff" : "changes.showSvgPreview")}
                          onClick={() => setSvgPreviews(file.path, !svgPreviews[file.path])}
                        />
                      </ui.Tooltip>
                    </span>
                  </Show>
                  <Show when={counts().added}>
                    <span class="wcp-added">+{counts().added}</span>
                  </Show>
                  <Show when={counts().deleted}>
                    <span class="wcp-deleted">−{counts().deleted}</span>
                  </Show>
                  <Show when={viewedState(file.path) === "DISMISSED"}>
                    <span class="wcp-viewed-changed" title={ctx.t("changes.viewedChangedHint")}>
                      {ctx.t("changes.viewedChanged")}
                    </span>
                  </Show>
                  <span class="wcp-spacer" />
                  <span class="wcp-head-actions" onClick={(event) => event.stopPropagation()}>
                    <Show when={viewedState(file.path)}>
                      {(state) => (
                        <ui.Tooltip value={viewedDisabledReason() ?? ctx.t("changes.viewedHint")}>
                          <label
                            class="wcp-viewed"
                            data-on={state() === "VIEWED" ? "" : undefined}
                            data-disabled={viewedDisabledReason() ? "" : undefined}
                          >
                            <Checkbox
                              state={state() === "VIEWED" ? "all" : "none"}
                              label={ctx.t("changes.viewed")}
                              disabled={!!viewedDisabledReason()}
                              onToggle={() => void toggleViewed(file.path)}
                            />
                            <span class="wcp-viewed-label">{ctx.t("changes.viewed")}</span>
                          </label>
                        </ui.Tooltip>
                      )}
                    </Show>
                    <span class="wcp-explain-wrap" data-open={explainMenu() === file.path ? "" : undefined}>
                      <ui.Button
                        size="small"
                        variant="ghost"
                        class="wcp-explain-main"
                        disabled={!canExplain()}
                        onClick={() => void explainFile(file)}
                      >
                        {ctx.t("changes.explain")}
                      </ui.Button>
                      <button
                        type="button"
                        class="wcp-explain-caret"
                        disabled={!canExplain()}
                        aria-label={ctx.t("changes.explainMore")}
                        aria-haspopup="menu"
                        aria-expanded={explainMenu() === file.path}
                        onClick={() => setExplainMenu((open) => (open === file.path ? undefined : file.path))}
                      >
                        <ui.Icon name="chevron-down" size="small" />
                      </button>
                      <Show when={explainMenu() === file.path}>
                        <div
                          ref={(menu) => {
                            if (deps.embedded) placeExplainMenu(menu)
                          }}
                          class="wcp-more-menu wcp-explain-menu"
                          role="menu"
                          aria-label={ctx.t("changes.explainMore")}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            class="wcp-more-row"
                            title={ctx.t("changes.askFileHint")}
                            onClick={() => {
                              setExplainMenu(undefined)
                              commentKeeper.askAbout(file.path)
                            }}
                          >
                            <span class="wcp-more-label">{ctx.t("changes.comment")}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            class="wcp-more-row"
                            title={ctx.t("changes.attachHint")}
                            onClick={() => {
                              setExplainMenu(undefined)
                              void sendSelection(file, "", false, true)
                            }}
                          >
                            <span class="wcp-more-label">{ctx.t("changes.attach")}</span>
                          </button>
                        </div>
                      </Show>
                    </span>
                    <Show when={file.unstaged && workMode() !== "staged" && !readOnly()}>
                      <ui.Tooltip value={ctx.t("changes.revert")}>
                        <ui.IconButton
                          icon="arrow-undo-down"
                          size="small"
                          variant="ghost-muted"
                          label={ctx.t("changes.revert")}
                          onClick={() => void revert([file])}
                        />
                      </ui.Tooltip>
                    </Show>
                  </span>
                </div>
                <Show when={fileAsk() === file.path}>
                  <div class="wcp-sel-bar-row wcp-file-ask">
                    <div class="wcp-inline-comment" data-target="agent">
                      <div class="wcp-inline-head">
                        <ui.Icon name="file-document" size="small" />
                        <span class="wcp-inline-head-title">
                          {ctx.t("changes.askFileTitle", { file: basename(file.path) })}
                        </span>
                      </div>
                      <textarea
                        ref={commentKeeper.questionFocus.ref}
                        class="wcp-inline-input"
                        rows={2}
                        value={fileAskText()}
                        placeholder={ctx.t("changes.askFilePlaceholder")}
                        onInput={(event) => setFileAskText(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.isComposing) return
                          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                            event.preventDefault()
                            void askAboutFile(file)
                          }
                        }}
                      />
                      <div class="wcp-inline-actions">
                        <span class="wcp-spacer" />
                        <button type="button" class="wcp-sel-btn" onClick={() => setFileAsk(undefined)}>
                          {ctx.t("changes.cancel")}
                        </button>
                        <button
                          type="button"
                          class="wcp-sel-btn wcp-sel-primary"
                          disabled={!fileAskText().trim() || !canExplain()}
                          onClick={() => void askAboutFile(file)}
                        >
                          {ctx.t("changes.send")}
                          <KeyHint keys={enterKeys} mac={isMac} />
                        </button>
                      </div>
                    </div>
                  </div>
                </Show>
                <Show when={!collapsedFiles[file.path]}>
                  <DiffBody
                    readOnly={readOnly()}
                    directory={props.directory}
                    file={file}
                    mode={mode()}
                    range={range()}
                    refreshes={refreshes()}
                    patch={
                      remote()
                        ? (remotePatches()[file.path] ?? "")
                        : turnView()
                          ? (turnPatches()[file.path] ?? "")
                          : undefined
                    }
                    noPatch={
                      remote() &&
                      remotePatches()[file.path] === undefined &&
                      !(file.oldPath && file.stagedAdded + file.stagedDeleted === 0)
                        ? { text: ctx.t("changes.remoteNoPatch"), url: preview()?.url }
                        : undefined
                    }
                    root={scroller()}
                    viewport={scrollViewport}
                    layout={layout()}
                    wrap={deps.prefs.wrap()}
                    ignoreWhitespace={!remote() && deps.prefs.ignoreWhitespace()}
                    contextLines={contextLines()}
                    showAllLines={showAllLines()}
                    selection={fileSelection}
                    dragging={() => draggingPath() === file.path}
                    commentOpen={() => commentOpen() && !!fileSelection()}
                    setCommentOpen={setCommentOpen}
                    commentFocus={commentKeeper.lineFocus}
                    canChat={canExplain}
                    onStartSelect={(index, all, shift, fromIndex) =>
                      startLineSelect(file.path, index, all, shift, fromIndex)
                    }
                    onExtendSelect={(index, all) => extendLineSelect(file.path, index, all)}
                    onFitSelect={(ends) => fitLineSelection(file.path, ends)}
                    onResetSelect={() => {
                      commentKeeper.hold(file.path)
                      clearLineSelection(file.path)
                    }}
                    onLines={(lines) => commentKeeper.lines(file.path, lines)}
                    onComment={(text) => void sendSelection(file, text, true)}
                    prComment={prCommentState}
                    onPrComment={(text, position) => postPrComment(file, text, position)}
                    posting={() => commentKeeper.posting(file.path)}
                    onExplain={() => void explain(file)}
                    onAttach={() => void sendSelection(file, "", false)}
                    onCopy={() => void copySelectedLines(undefined, true)}
                    onApplyPatch={(patch, target, shown, toastTitle, undoTarget) =>
                      void applyPartialPatch(file, patch, target, shown, toastTitle, undoTarget)
                    }
                    busy={mutating}
                    onMarks={(marks) => updateMinimapMarks(file.path, marks)}
                    forced={!!forcedFiles[file.path]}
                    onForce={() => setForcedFiles(file.path, true)}
                    svgPreview={!!svgPreviews[file.path]}
                    draft={draft}
                    setDraft={setDraft}
                    savedGaps={{
                      get: () => gapStates.get(file.path) ?? commentKeeper.gaps(file.path),
                      set: (state) => gapStates.set(file.path, state),
                    }}
                    savedChunks={() => {
                      const key = `${file.path}\n${Math.round(panelWidth())}`
                      let heights = chunkMemory.get(key)
                      if (!heights) {
                        heights = new Map()
                        putLru(chunkMemory, key, heights, CHUNK_MEMORY_MAX)
                      }
                      return heights
                    }}
                    anchor={{
                      set: (anchor) => {
                        lineAnchors.set(file.path, anchor)
                        placeSoon()
                      },
                      unset: (anchor) => {
                        if (lineAnchors.get(file.path) === anchor) lineAnchors.delete(file.path)
                      },
                      changed: placeSoon,
                      jump: (line, within) =>
                        scrollToSpot(
                          {
                            path: file.path,
                            offset: 0,
                            top: untrack(() => sectionOffset(file.path)) ?? 0,
                            line,
                            lineOffset: within,
                          },
                          true,
                        ),
                    }}
                    estimatedHeight={bodyEstimate(file)}
                  />
                </Show>
              </div>
            )
          }}
        </For>
        <Show when={sectionWindow().bottom > 0}>
          <div class="wcp-file-spacer" style={{ height: `${sectionWindow().bottom}px` }} aria-hidden="true" />
        </Show>
      </Show>
    </section>
  )
  return DiffList
}
