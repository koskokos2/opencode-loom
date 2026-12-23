import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import type { ChangedFile } from "../../rpc/git-types"
import { Checkbox } from "../checkbox"
import type { ChangesPanelDeps } from "../deps"
import { badgeOf } from "../file-badges"
import { stageStateOf, statusOf } from "../file-state"
import { basename, lowerPath } from "../file-tree"
import { MENU_GROUP_HEIGHT, TREE_OVERSCAN_PX, TREE_ROW_HEIGHT } from "../layout"
import type { DiffMode } from "../modes"
import { createScrollViewport, listWindow, sameWindow } from "../rows"
import type { createFileActions } from "./actions"
import type { createFileList } from "./files"
import type { createToolbar } from "./toolbar"
import type { createTreeRows } from "./tree-rows"
import type { createViewed } from "./viewed"

export type FilesControlDeps = {
  ctx: Context
  deps: ChangesPanelDeps
  filesOpen: ReturnType<typeof createToolbar>["filesOpen"]
  filesQuery: ReturnType<typeof createToolbar>["filesQuery"]
  filesToggleLabel: ReturnType<typeof createFileList>["filesToggleLabel"]
  hideViewed: ReturnType<typeof createToolbar>["hideViewed"]
  listed: ReturnType<typeof createFileList>["listed"]
  mode: () => DiffMode
  narrow: ReturnType<typeof createFileList>["narrow"]
  readOnly: () => boolean
  reveal: (path: string) => void
  selected: Accessor<string | undefined>
  setFilesOpen: ReturnType<typeof createToolbar>["setFilesOpen"]
  setFilesQuery: ReturnType<typeof createToolbar>["setFilesQuery"]
  setHideViewed: ReturnType<typeof createToolbar>["setHideViewed"]
  toggle: ReturnType<typeof createFileActions>["toggle"]
  treeShown: ReturnType<typeof createFileList>["treeShown"]
  ui: Ui
  ViewedBox: ReturnType<typeof createTreeRows>["ViewedBox"]
  viewedCount: ReturnType<typeof createViewed>["viewedCount"]
  ViewedRing: ReturnType<typeof createTreeRows>["ViewedRing"]
  viewedState: ReturnType<typeof createViewed>["viewedState"]
}

export function createFilesControl(input: FilesControlDeps) {
  const {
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
  } = input

  // The file list's toggle joined with its stand-in for when the list is hidden: a searchable list to jump to a
  // file, with staging checkboxes. The label shows the file count and, on a PR, how many files are marked viewed.
  const FilesControl = () => {
    const isViewed = (path: string) => viewedState(path) === "VIEWED"
    // On a PR, files still to review come first, and Hide viewed drops the rest. Only worked out while the menu is open.
    const shown = createMemo(() => {
      if (!filesOpen()) return []
      const needle = filesQuery().trim().toLowerCase()
      const matches = listed().filter((file) => !needle || lowerPath(file).includes(needle))
      if (!viewedCount()) return matches
      const pending = matches.filter((file) => !isViewed(file.path))
      return hideViewed() ? pending : [...pending, ...matches.filter((file) => isViewed(file.path))]
    })
    const firstViewed = createMemo(() => (viewedCount() ? shown().findIndex((file) => isViewed(file.path)) : -1))
    const pendingCount = () => (firstViewed() === -1 ? shown().length : firstViewed())
    const label = () => {
      const files = ctx.plural("changes.filesChanged", listed().length)
      const count = viewedCount()
      return count ? `${files} · ${ctx.t("changes.viewedCountHint", count)}` : files
    }
    const Label = () => (
      <>
        <Show when={viewedCount()}>{(count) => <ViewedRing viewed={count().viewed} total={count().total} />}</Show>
        <span class="wcp-files-count">{listed().length}</span>
      </>
    )
    // Like the other searchable lists, the first match stays highlighted as the search changes, so Enter jumps to it.
    const [highlight, setHighlight] = createSignal(0)
    const [list, setList] = createSignal<HTMLDivElement>()
    createEffect(on([filesQuery, filesOpen, hideViewed], () => setHighlight(0)))
    // Rows with their offsets, so only those in view are mounted; a group heading precedes the files to review and
    // the viewed ones on a PR.
    type MenuItem =
      | { kind: "pending" | "viewed"; top: number }
      | { kind: "file"; file: ChangedFile; index: number; top: number; sep: boolean }
    const menuItems = createMemo(() => {
      const files = shown()
      const first = firstViewed()
      const grouped = !!viewedCount()
      const items: MenuItem[] = []
      let top = 0
      let afterFile = false
      files.forEach((file, index) => {
        const heading = grouped && index === 0 && first !== 0 ? "pending" : index === first ? "viewed" : undefined
        if (heading) {
          items.push({ kind: heading, top })
          top += MENU_GROUP_HEIGHT
          afterFile = false
        }
        items.push({ kind: "file", file, index, top, sep: afterFile })
        top += TREE_ROW_HEIGHT
        afterFile = true
      })
      return { items, height: top }
    })
    const menuViewport = createScrollViewport(list)
    const menuWindow = createMemo(
      () => listWindow(menuItems().items, menuItems().height, menuViewport(), TREE_OVERSCAN_PX),
      undefined,
      { equals: sameWindow },
    )
    const visibleMenuItems = createMemo(() => {
      const { start, end } = menuWindow()
      return menuItems().items.slice(start, end)
    })
    const scrollMenuTo = (index: number) => {
      const element = list()
      const item = menuItems().items.find((entry) => entry.kind === "file" && entry.index === index)
      if (!element || !item) return
      if (item.top < element.scrollTop) element.scrollTop = item.top
      else if (item.top + TREE_ROW_HEIGHT > element.scrollTop + element.clientHeight)
        element.scrollTop = item.top + TREE_ROW_HEIGHT - element.clientHeight
    }
    const jump = (path: string) => {
      reveal(path)
      setFilesOpen(false)
    }
    const onSearchKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      const count = shown().length
      if (event.key === "Enter") {
        const file = shown().at(Math.min(highlight(), count - 1))
        if (!file) return
        event.preventDefault()
        jump(file.path)
        return
      }
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0
      if (!step || count === 0) return
      event.preventDefault()
      const next = (Math.min(highlight(), count - 1) + step + count) % count
      setHighlight(next)
      scrollMenuTo(next)
    }
    const hasFiles = () => listed().length > 0
    return (
      <Show when={!narrow() || hasFiles()}>
        <div class="wcp-files-menu-slot">
          <div class="wcp-files-control">
            {/* Too narrow for the file list, the toggle gives way to the menu instead of sitting disabled. */}
            <Show when={!narrow()}>
              <ui.Tooltip value={ctx.t(filesToggleLabel())}>
                <button
                  type="button"
                  class="wcp-files-toggle"
                  aria-label={ctx.t(filesToggleLabel())}
                  aria-pressed={treeShown()}
                  onClick={() => deps.fileList.set(!deps.fileList.shown())}
                >
                  <ui.Icon name={treeShown() ? "file-tree-active" : "file-tree"} size="small" />
                </button>
              </ui.Tooltip>
            </Show>
            <Show when={hasFiles()}>
              <Show
                when={!treeShown()}
                fallback={
                  <ui.Tooltip value={label()}>
                    <span class="wcp-files-button" role="img" aria-label={label()}>
                      <Label />
                    </span>
                  </ui.Tooltip>
                }
              >
                <ui.Tooltip value={label()}>
                  <button
                    type="button"
                    class="wcp-files-button"
                    aria-label={label()}
                    aria-expanded={filesOpen()}
                    onClick={() => setFilesOpen((open) => !open)}
                  >
                    <Label />
                    <ui.Icon name="chevron-down" size="small" class="wcp-chevron" />
                  </button>
                </ui.Tooltip>
              </Show>
            </Show>
          </div>
          <Show when={filesOpen() && !treeShown() && hasFiles()}>
            <div class="wcp-files-menu" aria-label={label()}>
              <div class="wcp-files-head">
                <input
                  ref={(element) => requestAnimationFrame(() => element.focus())}
                  type="search"
                  class="wcp-files-search"
                  placeholder={ctx.t("changes.search")}
                  aria-label={ctx.t("changes.search")}
                  value={filesQuery()}
                  onInput={(event) => setFilesQuery(event.currentTarget.value)}
                  onKeyDown={onSearchKey}
                />
                <Show when={viewedCount()}>
                  <label class="wcp-files-hide">
                    <input
                      type="checkbox"
                      class="wcp-check"
                      checked={hideViewed()}
                      onChange={(event) => setHideViewed(event.currentTarget.checked)}
                    />
                    {ctx.t("changes.hideViewed")}
                  </label>
                </Show>
              </div>
              <div class="wcp-files-list" ref={setList}>
                <Show when={shown().length === 0 && hideViewed() && !filesQuery().trim()}>
                  <div class="wcp-menu-note">{ctx.t("changes.allViewed")}</div>
                </Show>
                <Show when={shown().length === 0 && filesQuery().trim()}>
                  <div class="wcp-menu-note">{ctx.t("changes.noMatchingFiles")}</div>
                </Show>
                <div style={{ "padding-top": `${menuWindow().top}px`, "padding-bottom": `${menuWindow().bottom}px` }}>
                  <For each={visibleMenuItems()}>
                    {(item) => {
                      if (item.kind !== "file")
                        return (
                          <div class="wcp-files-group">
                            {item.kind === "pending"
                              ? ctx.t("changes.toReview", { count: pendingCount() })
                              : ctx.t("changes.viewedGroup", { count: shown().length - pendingCount() })}
                          </div>
                        )
                      const file = item.file
                      const badge = badgeOf(file.path)
                      const folder = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""
                      return (
                        <div
                          class="wcp-row wcp-file"
                          classList={{
                            "wcp-selected": selected() === file.path,
                            "wcp-file-viewed": isViewed(file.path),
                          }}
                          data-sep={item.sep ? "" : undefined}
                          data-highlight={Math.min(highlight(), shown().length - 1) === item.index ? "" : undefined}
                          title={file.path}
                          onPointerMove={() => setHighlight(item.index)}
                          onClick={() => jump(file.path)}
                        >
                          <Show when={!readOnly()}>
                            <Checkbox state={stageStateOf([file])} label={file.path} onToggle={() => toggle([file])} />
                          </Show>
                          <ViewedBox path={file.path} />
                          <span class="wcp-badge" style={{ color: badge.color }}>
                            {badge.label}
                          </span>
                          <span class="wcp-name">{basename(file.path)}</span>
                          <span class="wcp-files-dir">{folder}</span>
                          <span class="wcp-spacer" />
                          <span class="wcp-status" data-status={statusOf(file, mode())} />
                        </div>
                      )
                    }}
                  </For>
                </div>
              </div>
            </div>
          </Show>
        </div>
      </Show>
    )
  }
  return FilesControl
}
