import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { Show } from "solid-js"
import type { ChangedFile } from "../../rpc/git-types"
import type { BranchPullRequest } from "../../rpc/github-types"
import type { ChangesPanelDeps } from "../deps"
import { basename } from "../file-tree"
import { CONTEXT_STEPS } from "../layout"
import type { PrRef } from "../pr-ref"
import type { createFileList } from "./files"
import type { createFilesControl } from "./files-control"
import type { createLabels } from "./labels"
import type { createModePicker } from "./mode-picker"
import type { createMoreMenu } from "./more-menu"
import type { createToolbar } from "./toolbar"

export type TopBarDeps = {
  allCollapsed: ReturnType<typeof createFileList>["allCollapsed"]
  bindBar: ReturnType<typeof createToolbar>["bindBar"]
  BranchName: ReturnType<typeof createLabels>["BranchName"]
  changes: { loaded: boolean; branch?: string; files: ChangedFile[]; total: number }
  contextLines: ReturnType<typeof createFileList>["contextLines"]
  contextStep: ReturnType<typeof createFileList>["contextStep"]
  ctx: Context
  deps: ChangesPanelDeps
  FilesControl: ReturnType<typeof createFilesControl>
  fold: ReturnType<typeof createToolbar>["fold"]
  lessContext: ReturnType<typeof createFileList>["lessContext"]
  listed: ReturnType<typeof createFileList>["listed"]
  ModePicker: ReturnType<typeof createModePicker>
  moreContext: ReturnType<typeof createFileList>["moreContext"]
  MoreMenu: ReturnType<typeof createMoreMenu>
  preview: Accessor<BranchPullRequest | undefined>
  prKey: string | undefined
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  remote: () => boolean
  setBranchEl: (element: HTMLSpanElement) => HTMLSpanElement
  setContextEl: (element: HTMLSpanElement) => HTMLSpanElement
  setExpandEl: (element: HTMLSpanElement) => HTMLSpanElement
  setShowAllLines: ReturnType<typeof createFileList>["setShowAllLines"]
  setViewEl: (element: HTMLSpanElement) => HTMLSpanElement
  showAllLines: ReturnType<typeof createFileList>["showAllLines"]
  splitPaused: ReturnType<typeof createFileList>["splitPaused"]
  splitTooltip: ReturnType<typeof createFileList>["splitTooltip"]
  toggleAll: ReturnType<typeof createFileList>["toggleAll"]
  ui: Ui
}

export function createTopBar(input: TopBarDeps) {
  const {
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
  } = input

  const chipTip = (pr: BranchPullRequest) => {
    const from = remote()
      ? ctx.t("changes.prFromGitHub", { number: pr.number, branch: pr.branch })
      : ctx.t("changes.prFromFolder", { number: pr.number, branch: pr.branch, folder: basename(props.directory) })
    const count = deps.prStatus?.().behind
    return count ? `${from} · ${ctx.plural("changes.prLocalBehind", count)}` : from
  }
  const UpdateButton = () => (
    <Show when={deps.prStatus?.().update}>
      {(update) => {
        const label = () => ctx.t(update().state === "base" ? "changes.prNewBase" : "changes.prNewCommits")
        const tip = () =>
          ctx.t(
            update().state === "failed"
              ? "changes.prUpdateFailed"
              : update().draft
                ? "changes.prUpdateDraft"
                : "changes.prUpdateHeld",
          )
        return (
          <ui.Tooltip value={tip()}>
            <button
              type="button"
              class="wcp-empty-action wcp-preview-update"
              data-state={update().state}
              aria-label={`${label()}. ${tip()}`}
              onClick={() => update().run()}
            >
              <ui.Icon name={update().state === "failed" ? "warning" : "outline-rotate-clockwise"} size="small" />
              <Show when={fold() < 4}>{label()}</Show>
            </button>
          </ui.Tooltip>
        )
      }}
    </Show>
  )
  const TopBar = () => (
    <div class="wcp-bar" ref={bindBar}>
      <ModePicker />
      <Show
        when={preview()}
        fallback={
          <Show when={changes.branch}>
            {(name) => (
              <span class="wcp-branch-slot" ref={setBranchEl}>
                <Show
                  when={fold() >= 4}
                  fallback={
                    <ui.Button
                      variant="ghost"
                      size="small"
                      onClick={() => deps.switchBranch(props.directory)}
                      class="wcp-branch"
                    >
                      <ui.Icon name="branch" size="small" class="wcp-branch-icon" />
                      <BranchName name={name()} />
                      <ui.Icon name="chevron-down" size="small" class="wcp-chevron" />
                    </ui.Button>
                  }
                >
                  <ui.Tooltip value={name()}>
                    <ui.IconButton
                      icon="branch"
                      size="small"
                      variant="ghost"
                      label={name()}
                      onClick={() => deps.switchBranch(props.directory)}
                      class="wcp-branch wcp-branch-compact"
                    />
                  </ui.Tooltip>
                </Show>
              </span>
            )}
          </Show>
        }
      >
        {(pr) => (
          <span class="wcp-branch-slot wcp-preview" ref={setBranchEl}>
            <ui.Tooltip value={chipTip(pr())}>
              <span class="wcp-branch wcp-preview-chip">
                <ui.Icon name={deps.icons.pr} size="small" class="wcp-branch-icon" />
                <span class="wcp-preview-number">#{pr().number}</span>
                <Show when={fold() < 4}>
                  <BranchName name={pr().branch} />
                </Show>
                <Show when={deps.prStatus?.().behind}>
                  {(count) => <span class="wcp-preview-behind">↓{count()}</span>}
                </Show>
                <Show when={remote()}>
                  <span class="wcp-preview-remote" role="img" aria-label="GitHub">
                    <ui.Icon name="github" size="small" />
                  </span>
                </Show>
              </span>
            </ui.Tooltip>
            <UpdateButton />
          </span>
        )}
      </Show>
      <Show when={fold() < 1}>
        <span class="wcp-context-slot" ref={setContextEl}>
          <span class="wcp-bar-sep" />
          <div class="wcp-context-group">
            <ui.Tooltip
              value={ctx.t(showAllLines() ? "changes.restoreContext" : "changes.lessContext", {
                count: contextLines(),
              })}
            >
              <ui.IconButton
                icon={deps.icons.contextLess}
                size="small"
                variant="ghost-muted"
                disabled={!showAllLines() && contextStep() === 0}
                label={ctx.t(showAllLines() ? "changes.restoreContext" : "changes.lessContext", {
                  count: contextLines(),
                })}
                onClick={lessContext}
              />
            </ui.Tooltip>
            <ui.Tooltip value={ctx.t("changes.moreContext", { count: contextLines() })}>
              <ui.IconButton
                icon={deps.icons.contextMore}
                size="small"
                variant="ghost-muted"
                disabled={showAllLines() || contextStep() === CONTEXT_STEPS.length - 1}
                label={ctx.t("changes.moreContext", { count: contextLines() })}
                onClick={moreContext}
              />
            </ui.Tooltip>
            <span class="wcp-icon-toggle" data-active={showAllLines() ? "" : undefined}>
              <ui.Tooltip
                value={
                  showAllLines()
                    ? ctx.t("changes.restoreContext", { count: contextLines() })
                    : ctx.t("changes.showAllLines")
                }
              >
                <ui.IconButton
                  icon={deps.icons.contextAll}
                  size="small"
                  variant="ghost-muted"
                  pressed={showAllLines()}
                  label={
                    showAllLines()
                      ? ctx.t("changes.restoreContext", { count: contextLines() })
                      : ctx.t("changes.showAllLines")
                  }
                  onClick={() => setShowAllLines((on) => !on)}
                />
              </ui.Tooltip>
            </span>
          </div>
        </span>
      </Show>
      <span class="wcp-spacer" />
      <Show when={fold() < 2}>
        <span class="wcp-view-group" ref={setViewEl}>
          <span
            class="wcp-icon-toggle"
            data-active={deps.prefs.layout() === "split" ? "" : undefined}
            data-paused={splitPaused() ? "" : undefined}
          >
            <ui.Tooltip value={splitTooltip()}>
              <ui.IconButton
                icon={deps.icons.split}
                size="small"
                variant="ghost-muted"
                pressed={deps.prefs.layout() === "split"}
                label={splitTooltip()}
                onClick={() => deps.prefs.setLayout(deps.prefs.layout() === "split" ? "unified" : "split")}
              />
            </ui.Tooltip>
          </span>
          <ui.Tooltip value={ctx.t(allCollapsed() ? "changes.expandAll" : "changes.collapseAll")}>
            <ui.IconButton
              icon={allCollapsed() ? "expand" : "collapse"}
              size="small"
              variant="ghost-muted"
              disabled={listed().length === 0}
              label={ctx.t(allCollapsed() ? "changes.expandAll" : "changes.collapseAll")}
              onClick={toggleAll}
            />
          </ui.Tooltip>
          <span class="wcp-bar-sep" />
        </span>
        <span class="wcp-view-group" ref={setExpandEl}>
          <Show when={!prKey && deps.openIn?.(props.directory)}>
            {(action) => (
              <ui.Tooltip value={action().label}>
                <ui.IconButton
                  icon={action().icon}
                  size="small"
                  variant="ghost-muted"
                  label={action().label}
                  onClick={() => action().run()}
                />
              </ui.Tooltip>
            )}
          </Show>
        </span>
      </Show>
      <MoreMenu />
      <FilesControl />
    </div>
  )
  return TopBar
}
