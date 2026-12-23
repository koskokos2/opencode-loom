import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createMemo, createSignal, For, Show } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { ChangedFile } from "../../rpc/git-types"
import { Checkbox } from "../checkbox"
import { badgeOf } from "../file-badges"
import { bulkStageState } from "../bulk-stage"
import { countsIn, stageStateOf, statusOf } from "../file-state"
import { basename, filesUnder, type TreeNode } from "../file-tree"
import { TREE_OVERSCAN_PX, TREE_ROW_HEIGHT } from "../layout"
import type { DiffMode } from "../modes"
import { createScrollViewport, listWindow, sameWindow } from "../rows"
import type { createFileActions } from "./actions"
import type { createFileList } from "./files"
import { listedLabels } from "./listed-labels"
import type { createViewed } from "./viewed"

export type TreeRowsDeps = {
  canRevert: ReturnType<typeof createFileActions>["canRevert"]
  ctx: Context
  folded: Partial<Record<string, boolean>>
  mode: () => DiffMode
  readOnly: () => boolean
  reveal: (path: string) => void
  revert: ReturnType<typeof createFileActions>["revert"]
  selected: Accessor<string | undefined>
  setFolded: SetStoreFunction<Partial<Record<string, boolean>>>
  toggle: ReturnType<typeof createFileActions>["toggle"]
  toggleViewed: ReturnType<typeof createViewed>["toggleViewed"]
  tree: ReturnType<typeof createFileList>["tree"]
  ui: Ui
  unlisted: ReturnType<typeof createFileList>["unlisted"]
  viewedDisabledReason: ReturnType<typeof createViewed>["viewedDisabledReason"]
  viewedState: ReturnType<typeof createViewed>["viewedState"]
  workMode: Accessor<"unstaged" | "staged" | "all">
}

export function createTreeRows(deps: TreeRowsDeps) {
  const {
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
    unlisted,
    viewedDisabledReason,
    viewedState,
    workMode,
  } = deps
  const labels = listedLabels(ctx, unlisted)

  const Guides = (guideProps: { depth: number }) => (
    <For each={Array.from({ length: guideProps.depth }, (_, level) => level)}>
      {(level) => <span class="wcp-guide" style={{ left: `${15 + level * 12}px` }} aria-hidden="true" />}
    </For>
  )

  // The viewed checkbox for list rows: only for files GitHub lists for the PR, tinted when a push un-marked it.
  const ViewedBox = (boxProps: { path: string }) => (
    <Show when={viewedState(boxProps.path)}>
      {(state) => {
        const changed = () => state() === "DISMISSED"
        const withHint = (text: string) => (changed() ? `${ctx.t("changes.viewedChangedHint")}. ${text}` : text)
        return (
          <Checkbox
            state={state() === "VIEWED" ? "all" : "none"}
            class={changed() ? "wcp-check-changed" : undefined}
            label={withHint(ctx.t("changes.viewed"))}
            title={withHint(
              viewedDisabledReason() ?? ctx.t(state() === "VIEWED" ? "changes.unmarkViewed" : "changes.markViewed"),
            )}
            disabled={!!viewedDisabledReason()}
            onToggle={() => void toggleViewed(boxProps.path)}
          />
        )
      }}
    </Show>
  )

  // The tree as a flat list of fixed-height rows, so only those near the list's viewport are mounted. Consecutive file
  // rows are separated by a border inside the row.
  type TreeRow =
    | { kind: "dir"; node: TreeNode; depth: number; top: number }
    | { kind: "file"; file: ChangedFile; depth: number; top: number; sep: boolean }
  const treeRows = createMemo(() => {
    const rows: TreeRow[] = []
    let top = 0
    let afterFile = false
    const walk = (node: TreeNode, depth: number) => {
      for (const dir of node.dirs) {
        rows.push({ kind: "dir", node: dir, depth, top })
        top += TREE_ROW_HEIGHT
        afterFile = false
        if (!folded[dir.path]) walk(dir, depth + 1)
      }
      for (const file of node.files) {
        rows.push({ kind: "file", file, depth, top, sep: afterFile })
        top += TREE_ROW_HEIGHT
        afterFile = true
      }
    }
    walk(tree(), 0)
    return { rows, height: top }
  })
  const [treeList, setTreeList] = createSignal<HTMLElement>()
  const treeViewport = createScrollViewport(treeList)
  const treeWindow = createMemo(
    () => listWindow(treeRows().rows, treeRows().height, treeViewport(), TREE_OVERSCAN_PX),
    undefined,
    { equals: sameWindow },
  )
  const visibleTreeRows = createMemo(() => {
    const { start, end } = treeWindow()
    return treeRows().rows.slice(start, end)
  })

  const DirRow = (rowProps: { node: TreeNode; depth: number }) => {
    const dir = rowProps.node
    const group = () => filesUnder(dir)
    return (
      <div
        class="wcp-row wcp-dir"
        style={{ "padding-left": `${8 + rowProps.depth * 12}px` }}
        onClick={() => setFolded(dir.path, !folded[dir.path])}
      >
        <Guides depth={rowProps.depth} />
        <ui.Icon name={folded[dir.path] ? "chevron-right" : "chevron-down"} size="small" class="wcp-chevron" />
        <Show when={!readOnly()}>
          <Checkbox state={bulkStageState(group())} label={dir.path} onToggle={() => toggle(group(), { bulk: true })} />
        </Show>
        <span class="wcp-name">{dir.name}</span>
        <span class="wcp-spacer" />
        <Show when={canRevert(group())}>
          <span class="wcp-row-revert" onClick={(event) => event.stopPropagation()}>
            <ui.Tooltip value={labels.revertFolder()}>
              <ui.IconButton
                icon="arrow-undo-down"
                size="small"
                variant="ghost-muted"
                label={labels.revertFolder()}
                onClick={() => void revert(group())}
              />
            </ui.Tooltip>
          </span>
        </Show>
      </div>
    )
  }

  const FileRow = (rowProps: { file: ChangedFile; depth: number; sep: boolean }) => {
    const file = rowProps.file
    const badge = badgeOf(file.path)
    const counts = () => countsIn(file, mode())
    return (
      <div
        class="wcp-row wcp-file"
        classList={{
          "wcp-selected": selected() === file.path,
          "wcp-file-viewed": viewedState(file.path) === "VIEWED",
        }}
        data-sep={rowProps.sep ? "" : undefined}
        style={{ "padding-left": `${8 + rowProps.depth * 12 + 20}px` }}
        title={file.path}
        onClick={() => reveal(file.path)}
      >
        <Guides depth={rowProps.depth} />
        <Show when={!readOnly()}>
          <Checkbox state={stageStateOf([file])} label={file.path} onToggle={() => toggle([file])} />
        </Show>
        <ViewedBox path={file.path} />
        <span class="wcp-badge" style={{ color: badge.color }}>
          {badge.label}
        </span>
        <span class="wcp-name">{basename(file.path)}</span>
        <span class="wcp-spacer" />
        <span class="wcp-meta">
          <Show when={counts().added}>
            <span class="wcp-added">+{counts().added}</span>
          </Show>
          <Show when={counts().deleted}>
            <span class="wcp-deleted">−{counts().deleted}</span>
          </Show>
          <span class="wcp-status" data-status={statusOf(file, mode())} />
        </span>
        <Show when={file.unstaged && workMode() !== "staged" && !readOnly()}>
          <span class="wcp-row-revert" onClick={(event) => event.stopPropagation()}>
            <ui.Tooltip value={ctx.t("changes.revert")}>
              <ui.IconButton
                icon="arrow-undo-down"
                size="small"
                variant="ghost-muted"
                label={ctx.t("changes.revert")}
                onClick={() => void revert([file])}
              />
            </ui.Tooltip>
          </span>
        </Show>
      </div>
    )
  }

  // A ring filled by the share of files marked viewed on the PR.
  const ViewedRing = (ringProps: { viewed: number; total: number }) => (
    <svg
      class="wcp-viewed-ring"
      data-done={ringProps.viewed === ringProps.total ? "" : undefined}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <circle class="wcp-viewed-ring-track" cx="8" cy="8" r="6" />
      <circle
        class="wcp-viewed-ring-fill"
        cx="8"
        cy="8"
        r="6"
        pathLength="100"
        stroke-dasharray={`${Math.round((ringProps.viewed / ringProps.total) * 100)} 100`}
        transform="rotate(-90 8 8)"
      />
    </svg>
  )
  return { DirRow, FileRow, setTreeList, treeWindow, ViewedBox, ViewedRing, visibleTreeRows }
}
