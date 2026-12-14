import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { For, Show } from "solid-js"
import { formatDuration } from "../format"
import type { Details } from "../types"
import type { createAskAgent } from "./ask-agent"
import type { createBranchActions } from "./branch-actions"
import type { createChecks } from "./checks"
import type { createLoading } from "./loading"

export type ChecksTabDeps = {
  activeTab: Accessor<"threads" | "conversation" | "checks" | "description">
  canAsk: ReturnType<typeof createAskAgent>["canAsk"]
  canRerun: ReturnType<typeof createChecks>["canRerun"]
  canRerunJob: ReturnType<typeof createChecks>["canRerunJob"]
  checkItems: ReturnType<typeof createChecks>["checkItems"]
  closedOrMerged: ReturnType<typeof createLoading>["closedOrMerged"]
  ctx: Context
  failingChecks: ReturnType<typeof createChecks>["failingChecks"]
  fixCi: ReturnType<typeof createAskAgent>["fixCi"]
  hasNonPassingChecks: ReturnType<typeof createChecks>["hasNonPassingChecks"]
  passingChecks: ReturnType<typeof createChecks>["passingChecks"]
  rerun: ReturnType<typeof createBranchActions>["rerun"]
  rerunnableRuns: ReturnType<typeof createChecks>["rerunnableRuns"]
  rerunning: Accessor<number | "failed" | "all" | undefined>
  setShowPassedChecks: Setter<boolean>
  showPassedChecks: Accessor<boolean>
  ui: Ui
  visibleChecks: ReturnType<typeof createChecks>["visibleChecks"]
}

export function createChecksTab(deps: ChecksTabDeps) {
  const {
    activeTab,
    canAsk,
    canRerun,
    canRerunJob,
    checkItems,
    closedOrMerged,
    ctx,
    failingChecks,
    fixCi,
    hasNonPassingChecks,
    passingChecks,
    rerun,
    rerunnableRuns,
    rerunning,
    setShowPassedChecks,
    showPassedChecks,
    ui,
    visibleChecks,
  } = deps

  const ChecksTab = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <Show when={activeTab() === "checks"}>
        <Show when={checkItems().length > 0} fallback={<p class="wpr-muted wpr-empty-tab">{ctx.t("pr.noChecks")}</p>}>
          <Show
            when={!closedOrMerged() && (failingChecks().length > 0 || (canRerun() && rerunnableRuns(false).length > 0))}
          >
            <div class="wpr-tab-head">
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
              <Show when={canRerun() && rerunnableRuns(true).length > 0}>
                <ui.Tooltip value={ctx.t("pr.rerunFailedHint")}>
                  <ui.Button
                    size="small"
                    variant="ghost"
                    icon="refresh"
                    busy={rerunning() === "failed"}
                    disabled={rerunning() !== undefined}
                    onClick={() => void rerun(currentPr(), "failed")}
                  >
                    {ctx.t("pr.rerunFailedChecks")}
                  </ui.Button>
                </ui.Tooltip>
              </Show>
              <Show when={canRerun() && rerunnableRuns(false).length > 0}>
                <ui.Tooltip value={ctx.t("pr.rerunAllHint")}>
                  <ui.Button
                    size="small"
                    variant="ghost"
                    icon="refresh"
                    busy={rerunning() === "all"}
                    disabled={rerunning() !== undefined}
                    onClick={() => void rerun(currentPr(), "all")}
                  >
                    {ctx.t("pr.rerunAll")}
                  </ui.Button>
                </ui.Tooltip>
              </Show>
            </div>
          </Show>
          <div class="wpr-checks-list">
            <For each={visibleChecks()}>
              {(check) => (
                <div class="wpr-check-row">
                  <span class="wpr-check-status" data-status={check.status}>
                    <Show
                      when={check.status !== "pending"}
                      fallback={<span class="wts-spinner" title={ctx.t("prs.checksRunning")} />}
                    >
                      <ui.Icon
                        name={
                          check.status === "fail"
                            ? "circle-x"
                            : check.status === "cancelled"
                              ? "circle-ban-sign"
                              : "circle-check"
                        }
                        size="small"
                      />
                    </Show>
                  </span>
                  <span class="wpr-check-name" title={check.name}>
                    {check.name}
                  </span>
                  <Show when={check.duration !== undefined}>
                    <span class="wpr-check-dur">{formatDuration(check.duration)}</span>
                  </Show>
                  <Show when={canRerunJob(check)}>
                    <ui.Tooltip value={ctx.t("pr.rerunJob")}>
                      <ui.IconButton
                        icon="refresh"
                        size="small"
                        variant="ghost-muted"
                        busy={rerunning() === check.jobId}
                        disabled={rerunning() !== undefined}
                        label={ctx.t("pr.rerunJob")}
                        onClick={() => void rerun(currentPr(), check)}
                      />
                    </ui.Tooltip>
                  </Show>
                  <Show when={check.url}>
                    {(url) => (
                      <a
                        href={url()}
                        class="wpr-link-muted"
                        onClick={(event) => {
                          event.preventDefault()
                          ctx.system.openExternal(url())
                        }}
                      >
                        {ctx.t("pr.logs")} ↗
                      </a>
                    )}
                  </Show>
                </div>
              )}
            </For>
            <Show when={hasNonPassingChecks() && passingChecks().length > 0}>
              <button type="button" class="wpr-passed-toggle" onClick={() => setShowPassedChecks((on) => !on)}>
                <ui.Icon name={showPassedChecks() ? "chevron-down" : "chevron-right"} size="small" />
                <span>
                  {ctx.plural(
                    showPassedChecks() ? "pr.hidePassedChecks" : "pr.showPassedChecks",
                    passingChecks().length,
                  )}
                </span>
              </button>
            </Show>
          </div>
        </Show>
      </Show>
    )
  }
  return ChecksTab
}
