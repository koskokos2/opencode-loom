import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { For, Show } from "solid-js"
import type { PrPanelDeps } from "../deps"
import { QUIET_MENU_WIDTH } from "../layout"
import type { Details, PrTarget, UpdateMethod } from "../types"
import type { createAskAgent } from "./ask-agent"
import type { createBranchActions } from "./branch-actions"
import type { createBranchState } from "./branch-state"

export type MetaRowDeps = {
  behindLabel: ReturnType<typeof createBranchState>["behindLabel"]
  behindQuietly: ReturnType<typeof createBranchState>["behindQuietly"]
  canAsk: ReturnType<typeof createAskAgent>["canAsk"]
  copiedBranch: Accessor<boolean>
  copyBranch: ReturnType<typeof createAskAgent>["copyBranch"]
  ctx: Context
  deps: PrPanelDeps
  mergeBase: ReturnType<typeof createAskAgent>["mergeBase"]
  props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }
  quietMenuBox: Accessor<{ left: number; width: number }>
  quietUpdateButtonEl: () => HTMLButtonElement | undefined
  quietUpdateOpen: Accessor<boolean>
  setQuietMenuBox: Setter<{ left: number; width: number }>
  setQuietUpdateButton: (element: HTMLButtonElement) => HTMLButtonElement
  setQuietUpdateOpen: Setter<boolean>
  snapshotOf: ReturnType<typeof createBranchState>["snapshotOf"]
  ui: Ui
  updateBranch: ReturnType<typeof createBranchActions>["updateBranch"]
  updateMethod: () => UpdateMethod
  updatingBranch: Accessor<boolean>
}

export function createMetaRow(input: MetaRowDeps) {
  const {
    behindLabel,
    behindQuietly,
    canAsk,
    copiedBranch,
    copyBranch,
    ctx,
    deps,
    mergeBase,
    props,
    quietMenuBox,
    quietUpdateButtonEl,
    quietUpdateOpen,
    setQuietMenuBox,
    setQuietUpdateButton,
    setQuietUpdateOpen,
    snapshotOf,
    ui,
    updateBranch,
    updateMethod,
    updatingBranch,
  } = input

  const MetaRow = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <div class="wpr-meta-row">
        <ui.Tooltip value={ctx.t(copiedBranch() ? "pr.copiedBranch" : "pr.copyBranch")}>
          <button
            type="button"
            class="wpr-branch-inline"
            data-copied={copiedBranch() ? "" : undefined}
            onClick={() => void copyBranch(currentPr().branch)}
          >
            {currentPr().branch} → {currentPr().base}
          </button>
        </ui.Tooltip>
        <ui.Tooltip value={ctx.t("pr.openDiff")}>
          <button
            type="button"
            class="wpr-meta-stats"
            aria-label={ctx.t("pr.openDiff")}
            onClick={() => deps.openChanges(props.sessionID, snapshotOf(currentPr()))}
          >
            <span class="wpr-added">+{currentPr().additions}</span>{" "}
            <span class="wpr-deleted">−{currentPr().deletions}</span>
          </button>
        </ui.Tooltip>
        <Show when={behindQuietly()}>
          <div
            class="wpr-behind"
            onFocusOut={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setQuietUpdateOpen(false)
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !quietUpdateOpen()) return
              event.stopPropagation()
              setQuietUpdateOpen(false)
              quietUpdateButtonEl()?.focus({ preventScroll: true })
            }}
          >
            <ui.Tooltip value={behindLabel(currentPr())}>
              <button
                ref={setQuietUpdateButton}
                type="button"
                class="wpr-behind-button"
                disabled={updatingBranch()}
                aria-busy={updatingBranch()}
                aria-haspopup="menu"
                aria-expanded={quietUpdateOpen()}
                onClick={(event) => {
                  // The control's position depends on the branch name's length, so the menu shifts left
                  // as far as it must to stay inside the header.
                  const head = event.currentTarget.closest(".wpr-head")?.getBoundingClientRect()
                  const button = event.currentTarget.getBoundingClientRect()
                  if (head) {
                    const width = Math.min(QUIET_MENU_WIDTH, head.width - 16)
                    const overflow = button.left + width - (head.right - 8)
                    const left = -Math.max(0, Math.min(overflow, button.left - head.left - 8))
                    setQuietMenuBox({ left, width })
                  }
                  setQuietUpdateOpen((open) => !open)
                }}
              >
                <ui.Icon name="refresh" size="small" />
                {ctx.t("pr.behindUpdate")}
              </button>
            </ui.Tooltip>
            <Show when={quietUpdateOpen()}>
              <div
                class="wpr-menu wpr-behind-menu"
                style={{ left: `${quietMenuBox().left}px`, width: `${quietMenuBox().width}px` }}
                role="menu"
                aria-label={ctx.t("pr.behindUpdate")}
              >
                <div class="wpr-behind-menu-head">{behindLabel(currentPr())}</div>
                <Show when={currentPr().canUpdateBranch && currentPr().id && currentPr().headSha}>
                  <For each={["merge", "rebase"] as const}>
                    {(value) => (
                      <button
                        type="button"
                        role="menuitem"
                        class="wpr-merge-option"
                        onClick={() => {
                          deps.setUpdateMethod(currentPr().repo, value)
                          void updateBranch(currentPr(), value)
                        }}
                      >
                        <span class="wpr-merge-option-check">
                          <Show when={updateMethod() === value}>
                            <ui.Icon name="check-small" size="small" />
                          </Show>
                        </span>
                        <span class="wpr-merge-option-text">
                          <span class="wpr-merge-option-label">
                            {ctx.t(value === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge")}
                          </span>
                          <span class="wpr-merge-option-hint">
                            {ctx.t(value === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint", {
                              base: currentPr().base,
                            })}
                          </span>
                        </span>
                      </button>
                    )}
                  </For>
                  <div class="wpr-menu-sep" />
                </Show>
                <button
                  type="button"
                  role="menuitem"
                  class="wpr-merge-option"
                  disabled={!canAsk()}
                  onClick={() => {
                    setQuietUpdateOpen(false)
                    mergeBase(currentPr())
                  }}
                >
                  <span class="wpr-merge-option-check" />
                  <span class="wpr-merge-option-text">
                    <span class="wpr-merge-option-label">
                      {ctx.t("pr.askMergeBaseMenu", { base: currentPr().base })}
                    </span>
                    <span class="wpr-merge-option-hint">{ctx.t("pr.askMergeBaseHint")}</span>
                  </span>
                </button>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    )
  }
  return MetaRow
}
