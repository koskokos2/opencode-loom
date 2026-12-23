import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { Show } from "solid-js"
import type { ChangesPanelDeps } from "../deps"
import { CONTEXT_STEPS } from "../layout"
import type { PrRef } from "../pr-ref"
import type { createFileActions } from "./actions"
import type { createExplainAndPatch } from "./explain"
import type { createFileList } from "./files"
import { listedLabels } from "./listed-labels"
import type { createToolbar } from "./toolbar"

export type MoreMenuDeps = {
  allCollapsed: ReturnType<typeof createFileList>["allCollapsed"]
  canRevert: ReturnType<typeof createFileActions>["canRevert"]
  contextLines: ReturnType<typeof createFileList>["contextLines"]
  contextStep: ReturnType<typeof createFileList>["contextStep"]
  copyFileList: ReturnType<typeof createExplainAndPatch>["copyFileList"]
  ctx: Context
  deps: ChangesPanelDeps
  fold: ReturnType<typeof createToolbar>["fold"]
  lessContext: ReturnType<typeof createFileList>["lessContext"]
  listed: ReturnType<typeof createFileList>["listed"]
  moreContext: ReturnType<typeof createFileList>["moreContext"]
  moreOpen: ReturnType<typeof createToolbar>["moreOpen"]
  prKey: string | undefined
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  readOnly: () => boolean
  refreshAll: ReturnType<typeof createExplainAndPatch>["refreshAll"]
  remote: () => boolean
  revert: ReturnType<typeof createFileActions>["revert"]
  setMoreOpen: ReturnType<typeof createToolbar>["setMoreOpen"]
  setShowAllLines: ReturnType<typeof createFileList>["setShowAllLines"]
  showAllLines: ReturnType<typeof createFileList>["showAllLines"]
  splitPaused: ReturnType<typeof createFileList>["splitPaused"]
  toggleAll: ReturnType<typeof createFileList>["toggleAll"]
  ui: Ui
  unlisted: ReturnType<typeof createFileList>["unlisted"]
  workMode: Accessor<"unstaged" | "staged" | "all">
}

export function createMoreMenu(input: MoreMenuDeps) {
  const {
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
    unlisted,
    workMode,
  } = input
  const labels = listedLabels(ctx, unlisted)

  const MoreMenu = () => (
    <div class="wcp-more">
      <ui.Tooltip value={ctx.t("changes.more")}>
        <ui.IconButton
          icon="outline-dots"
          size="small"
          variant="ghost-muted"
          pressed={moreOpen()}
          label={ctx.t("changes.more")}
          onClick={() => setMoreOpen((open) => !open)}
        />
      </ui.Tooltip>
      <Show when={moreOpen()}>
        <div class="wcp-more-menu" role="menu" aria-label={ctx.t("changes.more")}>
          <div class="wcp-menu-head">{ctx.t("changes.section.diff")}</div>
          <Show when={fold() >= 2}>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={deps.prefs.layout() === "split"}
              class="wcp-more-row"
              title={splitPaused() ? ctx.t("changes.splitPaused") : undefined}
              onClick={() => deps.prefs.setLayout(deps.prefs.layout() === "split" ? "unified" : "split")}
            >
              <ui.Icon name={deps.icons.split} size="small" class="wcp-more-icon" />
              <span class="wcp-more-label">{ctx.t("changes.split")}</span>
              <span
                class="wcp-toggle"
                data-on={deps.prefs.layout() === "split" ? "" : undefined}
                data-paused={splitPaused() ? "" : undefined}
                aria-hidden="true"
              />
            </button>
          </Show>
          <Show when={fold() >= 1}>
            <button
              type="button"
              role="menuitem"
              class="wcp-more-row"
              disabled={!showAllLines() && contextStep() === 0}
              onClick={lessContext}
            >
              <ui.Icon name={deps.icons.contextLess} size="small" class="wcp-more-icon" />
              <span class="wcp-more-label">
                {ctx.t(showAllLines() ? "changes.restoreContext" : "changes.lessContext", {
                  count: contextLines(),
                })}
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="wcp-more-row"
              disabled={showAllLines() || contextStep() === CONTEXT_STEPS.length - 1}
              onClick={moreContext}
            >
              <ui.Icon name={deps.icons.contextMore} size="small" class="wcp-more-icon" />
              <span class="wcp-more-label">{ctx.t("changes.moreContext", { count: contextLines() })}</span>
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={showAllLines()}
              class="wcp-more-row"
              onClick={() => setShowAllLines((on) => !on)}
            >
              <ui.Icon name={deps.icons.contextAll} size="small" class="wcp-more-icon" />
              <span class="wcp-more-label">{ctx.t("changes.showAllLines")}</span>
              <span class="wcp-toggle" data-on={showAllLines() ? "" : undefined} aria-hidden="true" />
            </button>
          </Show>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={deps.prefs.wrap()}
            class="wcp-more-row"
            onClick={() => deps.prefs.setWrap(!deps.prefs.wrap())}
          >
            <svg class="wcp-more-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M2.5 4.5h11M2.5 8h8a2 2 0 1 1 0 4H8.5M10 10.5L8.5 12L10 13.5M2.5 11.5h3.5"
                stroke="currentColor"
                stroke-width="1.25"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span class="wcp-more-label">{ctx.t("changes.wordWrap")}</span>
            <span class="wcp-toggle" data-on={deps.prefs.wrap() ? "" : undefined} aria-hidden="true" />
          </button>
          <Show when={!remote()}>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={deps.prefs.ignoreWhitespace()}
              class="wcp-more-row"
              onClick={() => deps.prefs.setIgnoreWhitespace(!deps.prefs.ignoreWhitespace())}
            >
              <svg class="wcp-more-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M3 10.5v2h10v-2M5.5 6.5h5"
                  stroke="currentColor"
                  stroke-width="1.25"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
                <circle cx="4" cy="6.5" r=".9" fill="currentColor" />
                <circle cx="12" cy="6.5" r=".9" fill="currentColor" />
              </svg>
              <span class="wcp-more-label">{ctx.t("changes.ignoreWhitespace")}</span>
              <span class="wcp-toggle" data-on={deps.prefs.ignoreWhitespace() ? "" : undefined} aria-hidden="true" />
            </button>
          </Show>
          <div class="wcp-more-sep" role="separator" />
          <div class="wcp-menu-head">{ctx.t("changes.section.actions")}</div>
          <Show when={fold() >= 2}>
            <button
              type="button"
              role="menuitem"
              class="wcp-more-row"
              disabled={listed().length === 0}
              onClick={() => {
                toggleAll()
                setMoreOpen(false)
              }}
            >
              <ui.Icon name={allCollapsed() ? "expand" : "collapse"} size="small" class="wcp-more-icon" />
              <span class="wcp-more-label">{ctx.t(allCollapsed() ? "changes.expandAll" : "changes.collapseAll")}</span>
            </button>
            <Show when={!prKey && deps.openIn?.(props.directory)}>
              {(action) => (
                <button
                  type="button"
                  role="menuitem"
                  class="wcp-more-row"
                  onClick={() => {
                    setMoreOpen(false)
                    action().run()
                  }}
                >
                  <ui.Icon name={action().icon} size="small" class="wcp-more-icon" />
                  <span class="wcp-more-label">{action().label}</span>
                </button>
              )}
            </Show>
          </Show>
          <button
            type="button"
            role="menuitem"
            class="wcp-more-row"
            onClick={() => {
              refreshAll()
              setMoreOpen(false)
            }}
          >
            <ui.Icon name="outline-rotate-clockwise" size="small" class="wcp-more-icon" />
            <span class="wcp-more-label">{ctx.t("changes.refresh")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            class="wcp-more-row"
            disabled={listed().length === 0}
            onClick={() => {
              void copyFileList()
              setMoreOpen(false)
            }}
          >
            <ui.Icon name="copy" size="small" class="wcp-more-icon" />
            <span class="wcp-more-label">{ctx.t("changes.copyFiles")}</span>
          </button>
          <Show when={!readOnly() && workMode() !== "staged"}>
            <div class="wcp-more-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="wcp-more-row wcp-more-danger"
              disabled={!canRevert(listed())}
              onClick={() => {
                setMoreOpen(false)
                void revert(listed())
              }}
            >
              <ui.Icon name="arrow-undo-down" size="small" class="wcp-more-icon" />
              <span class="wcp-more-label">{labels.revertAll()}</span>
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
  return MoreMenu
}
