import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { For, Show } from "solid-js"
import { focusLeft } from "../../focus"
import type { PrPanelDeps } from "../deps"
import type { Details, LoadError, PrTarget, UpdateMethod } from "../types"
import type { createAskAgent } from "./ask-agent"
import type { createBranchActions } from "./branch-actions"
import type { createBranchState } from "./branch-state"
import type { createChecks } from "./checks"
import type { createLoading } from "./loading"
import type { createPrState } from "./pr-state"
import type { createStatusLabels } from "./status-labels"

export type BlockersDeps = {
  behindBase: ReturnType<typeof createBranchState>["behindBase"]
  blockersOpen: Accessor<boolean>
  blockerSummary: ReturnType<typeof createBranchState>["blockerSummary"]
  canAsk: ReturnType<typeof createAskAgent>["canAsk"]
  cancelledChecks: ReturnType<typeof createChecks>["cancelledChecks"]
  checkItems: ReturnType<typeof createChecks>["checkItems"]
  closedOrMerged: ReturnType<typeof createLoading>["closedOrMerged"]
  ctx: Context
  deps: PrPanelDeps
  errorMessage: ReturnType<typeof createStatusLabels>["errorMessage"]
  failingChecks: ReturnType<typeof createChecks>["failingChecks"]
  fixCi: ReturnType<typeof createAskAgent>["fixCi"]
  fixConflicts: ReturnType<typeof createAskAgent>["fixConflicts"]
  load: ReturnType<typeof createLoading>["load"]
  loadError: Accessor<LoadError | undefined>
  loading: Accessor<boolean>
  markingReady: Accessor<boolean>
  markReady: ReturnType<typeof createPrState>["markReady"]
  mergeBase: ReturnType<typeof createAskAgent>["mergeBase"]
  otherRepo: ReturnType<typeof createBranchState>["otherRepo"]
  passingChecks: ReturnType<typeof createChecks>["passingChecks"]
  props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }
  setBlockersOpen: Setter<boolean>
  setUpdateCaret: (element: HTMLButtonElement) => HTMLButtonElement
  setUpdateMenuOpen: Setter<boolean>
  switchTab: ReturnType<typeof createLoading>["switchTab"]
  ui: Ui
  unpulled: ReturnType<typeof createBranchState>["unpulled"]
  unsuccessfulCount: ReturnType<typeof createChecks>["unsuccessfulCount"]
  updateBranch: ReturnType<typeof createBranchActions>["updateBranch"]
  updateCaretEl: () => HTMLButtonElement | undefined
  updateMenuOpen: Accessor<boolean>
  updateMethod: () => UpdateMethod
  updatingBranch: Accessor<boolean>
  wrongBranch: ReturnType<typeof createBranchState>["wrongBranch"]
}

export function createBlockers(input: BlockersDeps) {
  const {
    behindBase,
    blockersOpen,
    blockerSummary,
    canAsk,
    cancelledChecks,
    checkItems,
    closedOrMerged,
    ctx,
    deps,
    errorMessage,
    failingChecks,
    fixCi,
    fixConflicts,
    load,
    loadError,
    loading,
    markingReady,
    markReady,
    mergeBase,
    otherRepo,
    passingChecks,
    props,
    setBlockersOpen,
    setUpdateCaret,
    setUpdateMenuOpen,
    switchTab,
    ui,
    unpulled,
    unsuccessfulCount,
    updateBranch,
    updateCaretEl,
    updateMenuOpen,
    updateMethod,
    updatingBranch,
    wrongBranch,
  } = input

  const Blockers = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <Show when={blockerSummary().length > 0}>
        <div class="wpr-blockers">
          <Show when={blockerSummary().length > 1}>
            <button
              type="button"
              class="wpr-blocker-summary"
              aria-expanded={blockersOpen()}
              onClick={() => setBlockersOpen((open) => !open)}
            >
              <span class="wpr-dot" data-state={blockerSummary().some((item) => item.severe) ? "changes" : "pending"} />
              <span class="wpr-blocker-summary-text">
                <strong>{ctx.t("pr.blockersSummary", { count: blockerSummary().length })}</strong>
                <span class="wpr-meta-sep" aria-hidden="true">
                  {" "}
                  ·{" "}
                </span>
                <span>
                  {blockerSummary()
                    .map((item) => item.label)
                    .join(", ")}
                </span>
              </span>
              <ui.Icon name={blockersOpen() ? "chevron-down" : "chevron-right"} size="small" />
            </button>
          </Show>
          <Show when={blockerSummary().length === 1 || blockersOpen()}>
            <Show when={loadError()}>
              {(err) => (
                <div class="wpr-blocker-row">
                  <span class="wpr-dot" data-state="changes" />
                  <span class="wpr-blocker-text">{errorMessage(err())}</span>
                  <ui.Button
                    size="small"
                    variant="ghost"
                    icon="refresh"
                    disabled={loading()}
                    onClick={() => void load()}
                  >
                    {ctx.t("pr.retry")}
                  </ui.Button>
                </div>
              )}
            </Show>
            <Show when={wrongBranch()}>
              {(current) => (
                <div class="wpr-blocker-row">
                  <span class="wpr-dot" data-state="pending" />
                  <span class="wpr-blocker-text">
                    {ctx.t("pr.otherBranchShort", { current: current(), branch: currentPr().branch })}
                  </span>
                  <Show when={!otherRepo()}>
                    <ui.Button
                      size="small"
                      variant="ghost"
                      onClick={() =>
                        deps.checkoutBranch(props.directory, currentPr().localBranch || currentPr().branch)
                      }
                    >
                      {ctx.t("pr.checkout")}
                    </ui.Button>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={unpulled()}>
              {(state) => (
                <div class="wpr-blocker-row">
                  <span class="wpr-dot" data-state="pending" />
                  <span class="wpr-blocker-text">
                    {state().count > 0 ? ctx.plural("pr.unpulled", state().count) : ctx.t("pr.unpulledUnknown")}
                  </span>
                  <ui.Button size="small" variant="ghost" onClick={() => deps.pull(props.directory)}>
                    {ctx.t("git.pull")}
                  </ui.Button>
                </div>
              )}
            </Show>
            <Show when={behindBase()}>
              <div class="wpr-blocker-row">
                <span class="wpr-dot" data-state="pending" />
                <span class="wpr-blocker-text">{ctx.t("pr.behindNotice", { base: currentPr().base })}</span>
                <Show when={currentPr().canUpdateBranch && currentPr().id && currentPr().headSha}>
                  <div
                    class="wpr-update-split"
                    onFocusOut={(event) => {
                      if (focusLeft(event)) setUpdateMenuOpen(false)
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape" || !updateMenuOpen()) return
                      event.stopPropagation()
                      setUpdateMenuOpen(false)
                    }}
                  >
                    <ui.Tooltip
                      value={ctx.t(updateMethod() === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint", {
                        base: currentPr().base,
                      })}
                    >
                      <ui.Button
                        size="small"
                        variant="ghost"
                        icon="refresh"
                        class="wpr-update-main"
                        busy={updatingBranch()}
                        disabled={updatingBranch()}
                        onClick={() => void updateBranch(currentPr())}
                      >
                        {ctx.t(updateMethod() === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge")}
                      </ui.Button>
                    </ui.Tooltip>
                    <button
                      ref={setUpdateCaret}
                      type="button"
                      class="wpr-update-caret"
                      disabled={updatingBranch()}
                      aria-label={ctx.t("pr.updateMethod")}
                      aria-haspopup="menu"
                      aria-expanded={updateMenuOpen()}
                      onClick={() => setUpdateMenuOpen((open) => !open)}
                    >
                      <ui.Icon name="chevron-down" size="small" />
                    </button>
                    <Show when={updateMenuOpen()}>
                      <div class="wpr-menu wpr-update-menu" role="menu" aria-label={ctx.t("pr.updateMethod")}>
                        <For each={["merge", "rebase"] as const}>
                          {(value) => (
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={updateMethod() === value}
                              class="wpr-merge-option"
                              onClick={(event) => {
                                deps.setUpdateMethod(currentPr().repo, value)
                                setUpdateMenuOpen(false)
                                if (event.detail === 0) updateCaretEl()?.focus({ preventScroll: true })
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
                      </div>
                    </Show>
                  </div>
                </Show>
                <ui.Tooltip value={ctx.t("pr.askMergeBaseHint")}>
                  <ui.Button
                    size="small"
                    variant="ghost"
                    icon="edit"
                    disabled={!canAsk()}
                    onClick={() => mergeBase(currentPr())}
                  >
                    {ctx.t("pr.askMergeBase")}
                  </ui.Button>
                </ui.Tooltip>
              </div>
            </Show>
            <Show when={currentPr().mergeable === "CONFLICTING" && !closedOrMerged()}>
              <div class="wpr-blocker-row">
                <span class="wpr-dot" data-state="changes" />
                <span class="wpr-blocker-text">{ctx.t("pr.conflictNotice", { base: currentPr().base })}</span>
                <ui.Button
                  size="small"
                  variant="ghost"
                  icon="edit"
                  disabled={!canAsk()}
                  onClick={() => fixConflicts(currentPr())}
                >
                  {ctx.t("pr.fixConflicts")}
                </ui.Button>
              </div>
            </Show>
            <Show when={unsuccessfulCount() > 0 && !closedOrMerged()}>
              <div class="wpr-blocker-row">
                <span class="wpr-dot" data-state="changes" />
                <button type="button" class="wpr-blocker-link" onClick={() => switchTab("checks")}>
                  {failingChecks().length > 0
                    ? ctx.plural("pr.checksFailing", failingChecks().length, {
                        passed: passingChecks().length,
                        total: checkItems().length,
                      })
                    : ctx.plural("pr.checksCancelled", cancelledChecks().length, {
                        passed: passingChecks().length,
                        total: checkItems().length,
                      })}
                </button>
                <Show when={failingChecks().length > 0}>
                  <ui.Tooltip value={ctx.t("pr.fixCiHint")}>
                    <ui.Button
                      size="small"
                      variant="ghost"
                      icon="edit"
                      disabled={!canAsk()}
                      onClick={() => fixCi(currentPr(), failingChecks())}
                    >
                      {ctx.t("pr.fixCi")}
                    </ui.Button>
                  </ui.Tooltip>
                </Show>
              </div>
            </Show>
            <Show when={currentPr().draft && !closedOrMerged()}>
              <div class="wpr-blocker-row">
                <span class="wpr-dot" data-state="draft" />
                <span class="wpr-blocker-text">{ctx.t("pr.draftNotice")}</span>
                <ui.Button
                  size="small"
                  variant="ghost"
                  disabled={markingReady()}
                  onClick={() => void markReady(currentPr())}
                >
                  {ctx.t("pr.markReady")}
                </ui.Button>
              </div>
            </Show>
          </Show>
        </div>
      </Show>
    )
  }
  return Blockers
}
