import type { Context, Ui } from "@opencode/plugin/gui"
import { For, Show } from "solid-js"
import { Checkbox } from "../checkbox"
import type { ChangesPanelDeps } from "../deps"
import { bulkStageState } from "../bulk-stage"
import type { createFileActions } from "./actions"
import type { createCommit } from "./commit"
import type { createCommitBox } from "./commit-box"
import type { createFileList } from "./files"
import { listedLabels } from "./listed-labels"
import type { createTreeRows } from "./tree-rows"

export type TreePaneDeps = {
  canRevert: ReturnType<typeof createFileActions>["canRevert"]
  CommitBox: ReturnType<typeof createCommitBox>
  ctx: Context
  deps: ChangesPanelDeps
  DirRow: ReturnType<typeof createTreeRows>["DirRow"]
  FileRow: ReturnType<typeof createTreeRows>["FileRow"]
  filterCounts: ReturnType<typeof createFileList>["filterCounts"]
  filterOpen: ReturnType<typeof createFileList>["filterOpen"]
  filters: ReturnType<typeof createFileList>["filters"]
  hasFilter: ReturnType<typeof createFileList>["hasFilter"]
  modeFiles: ReturnType<typeof createFileList>["modeFiles"]
  query: ReturnType<typeof createCommit>["query"]
  readOnly: () => boolean
  resetFilters: ReturnType<typeof createFileList>["resetFilters"]
  revert: ReturnType<typeof createFileActions>["revert"]
  setFilterOpen: ReturnType<typeof createFileList>["setFilterOpen"]
  setFilters: ReturnType<typeof createFileList>["setFilters"]
  setQuery: ReturnType<typeof createCommit>["setQuery"]
  setTreeList: ReturnType<typeof createTreeRows>["setTreeList"]
  startResize: ReturnType<typeof createFileActions>["startResize"]
  toggle: ReturnType<typeof createFileActions>["toggle"]
  treeShown: ReturnType<typeof createFileList>["treeShown"]
  treeWindow: ReturnType<typeof createTreeRows>["treeWindow"]
  ui: Ui
  unlisted: ReturnType<typeof createFileList>["unlisted"]
  visibleFiles: ReturnType<typeof createFileList>["visibleFiles"]
  visibleTreeRows: ReturnType<typeof createTreeRows>["visibleTreeRows"]
}

export function createTreePane(input: TreePaneDeps) {
  const {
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
    unlisted,
    visibleFiles,
    visibleTreeRows,
  } = input
  const labels = listedLabels(ctx, unlisted)

  const TreePane = () => (
    <aside
      class="wcp-tree"
      hidden={!treeShown()}
      style={deps.fileList.width() ? { width: `${deps.fileList.width()}px`, "max-width": "none" } : undefined}
    >
      <div
        class="wcp-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={ctx.t("changes.resize")}
        title={ctx.t("changes.resize")}
        onPointerDown={startResize}
        onDblClick={() => deps.fileList.setWidth(0)}
      />
      <div class="wcp-search">
        <ui.TextInput
          type="search"
          label={ctx.t("changes.search")}
          placeholder={ctx.t("changes.search")}
          value={query()}
          onInput={setQuery}
        />
        <div class="wcp-filter">
          <ui.Tooltip value={ctx.t("changes.filter")}>
            <span class="wcp-filter-trigger" data-active={hasFilter() ? "" : undefined}>
              <ui.IconButton
                icon={deps.icons.filter}
                size="small"
                variant="ghost-muted"
                pressed={filterOpen() || hasFilter()}
                label={ctx.t("changes.filter")}
                onClick={() => setFilterOpen((open) => !open)}
              />
            </span>
          </ui.Tooltip>
          <Show when={filterOpen()}>
            <div class="wcp-filter-menu" role="menu" aria-label={ctx.t("changes.filter")}>
              <div class="wcp-filter-head">
                <span>{ctx.t("changes.filterShow")}</span>
                <Show when={hasFilter()}>
                  <button type="button" class="wcp-filter-reset" onClick={resetFilters}>
                    {ctx.t("changes.filterReset")}
                  </button>
                </Show>
              </div>
              {(["deleted", "tests", "generated"] as const).map((key) => (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={filters[key]}
                  class="wcp-filter-row"
                  disabled={filterCounts()[key] === 0}
                  onClick={() => setFilters(key, !filters[key])}
                >
                  <span class="wcp-filter-label">{ctx.t(`changes.filter.${key}`)}</span>
                  <Show when={filterCounts()[key] > 0}>
                    <span class="wcp-filter-count">{filterCounts()[key]}</span>
                  </Show>
                  <span class="wcp-check" data-checked={filters[key] ? "" : undefined} aria-hidden="true" />
                </button>
              ))}
            </div>
          </Show>
        </div>
      </div>
      <div class="wcp-row wcp-all">
        <Show when={!readOnly()}>
          <Checkbox
            state={bulkStageState(visibleFiles())}
            label={labels.stageAll()}
            onToggle={() => toggle(visibleFiles(), { bulk: true })}
          />
        </Show>
        <span class="wcp-name">
          {visibleFiles().length !== modeFiles().length
            ? ctx.t("changes.filesFiltered", { shown: visibleFiles().length, total: modeFiles().length })
            : ctx.plural("changes.filesChanged", visibleFiles().length)}
        </span>
        <span class="wcp-spacer" />
        <Show when={canRevert(visibleFiles())}>
          <span class="wcp-row-revert">
            <ui.Tooltip value={labels.revertAll()}>
              <ui.IconButton
                icon="arrow-undo-down"
                size="small"
                variant="ghost-muted"
                label={labels.revertAll()}
                onClick={() => void revert(visibleFiles())}
              />
            </ui.Tooltip>
          </span>
        </Show>
      </div>
      <div class="wcp-list" ref={setTreeList}>
        <div style={{ "padding-top": `${treeWindow().top}px`, "padding-bottom": `${treeWindow().bottom}px` }}>
          <For each={visibleTreeRows()}>
            {(row) =>
              row.kind === "dir" ? (
                <DirRow node={row.node} depth={row.depth} />
              ) : (
                <FileRow file={row.file} depth={row.depth} sep={row.sep} />
              )
            }
          </For>
        </div>
      </div>
      <Show when={!readOnly()}>
        <CommitBox place="list" />
      </Show>
    </aside>
  )
  return TreePane
}
