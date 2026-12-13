import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { For, Show } from "solid-js"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import type { createAskAgent } from "./ask-agent"
import type { createBranchState } from "./branch-state"
import type { createLoading } from "./loading"
import type { createThreadGroups } from "./thread-groups"

export type ThreadBarDeps = {
  activeTab: Accessor<"threads" | "conversation" | "checks" | "description">
  allOpenShown: ReturnType<typeof createThreadGroups>["allOpenShown"]
  ask: ReturnType<typeof createAskAgent>["ask"]
  canAsk: ReturnType<typeof createAskAgent>["canAsk"]
  closedOrMerged: ReturnType<typeof createLoading>["closedOrMerged"]
  ctx: Context
  deps: PrPanelDeps
  foldedChips: Accessor<number>
  fresh: ReturnType<typeof createLoading>["fresh"]
  groupCount: ReturnType<typeof createThreadGroups>["groupCount"]
  groupsShown: ReturnType<typeof createThreadGroups>["groupsShown"]
  markSeen: ReturnType<typeof createLoading>["markSeen"]
  observeThreadBar: ReturnType<typeof createThreadGroups>["observeThreadBar"]
  railAvailable: ReturnType<typeof createThreadGroups>["railAvailable"]
  shownChips: ReturnType<typeof createThreadGroups>["shownChips"]
  showThreadBar: ReturnType<typeof createBranchState>["showThreadBar"]
  toggleGroup: ReturnType<typeof createThreadGroups>["toggleGroup"]
  ui: Ui
  visibleOpenThreads: ReturnType<typeof createThreadGroups>["visibleOpenThreads"]
}

export function createThreadBar(input: ThreadBarDeps) {
  const {
    activeTab,
    allOpenShown,
    ask,
    canAsk,
    closedOrMerged,
    ctx,
    deps,
    foldedChips,
    fresh,
    groupCount,
    groupsShown,
    markSeen,
    observeThreadBar,
    railAvailable,
    shownChips,
    showThreadBar,
    toggleGroup,
    ui,
    visibleOpenThreads,
  } = input

  const ThreadBar = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <Show when={activeTab() === "threads" && (showThreadBar() || fresh().size > 0 || railAvailable())}>
        <div class="wpr-thread-bar" ref={observeThreadBar}>
          <Show when={shownChips().length > 0}>
            <span class="wpr-thread-chips" role="group" aria-label={ctx.t("pr.filter.label")}>
              <For each={shownChips()}>
                {(group, index) => (
                  <ui.Tooltip
                    value={
                      index() < shownChips().length - foldedChips()
                        ? ctx.t(`pr.filter.${group}Hint`)
                        : `${ctx.t(`pr.filter.${group}`)}: ${ctx.t(`pr.filter.${group}Hint`)}`
                    }
                  >
                    <button
                      type="button"
                      class="wpr-chip"
                      data-group={group}
                      data-empty={groupCount()[group] === 0 ? "" : undefined}
                      aria-pressed={groupsShown().has(group)}
                      aria-label={`${ctx.t(`pr.filter.${group}`)}, ${groupCount()[group]}`}
                      onClick={() => toggleGroup(group)}
                    >
                      <span class="wpr-chip-mark" aria-hidden="true">
                        {group === "resolved" ? "✓" : ""}
                      </span>
                      <Show when={index() < shownChips().length - foldedChips()}>
                        <span class="wpr-chip-label">{ctx.t(`pr.filter.${group}`)}</span>
                      </Show>
                      <span class="wpr-chip-count">{groupCount()[group]}</span>
                    </button>
                  </ui.Tooltip>
                )}
              </For>
            </span>
          </Show>
          <Show when={visibleOpenThreads().length > 1}>
            <Show when={!closedOrMerged()}>
              <ui.Tooltip value={ctx.t(allOpenShown() ? "pr.fixAllHint" : "pr.fixShownHint")}>
                <ui.Button
                  size="small"
                  variant="ghost"
                  icon="edit"
                  disabled={!canAsk()}
                  onClick={() => ask(currentPr(), visibleOpenThreads(), "fix")}
                >
                  {allOpenShown() ? ctx.t("pr.fixAll") : ctx.t("pr.fixShown", { count: visibleOpenThreads().length })}
                </ui.Button>
              </ui.Tooltip>
            </Show>
            <ui.Tooltip value={ctx.t(allOpenShown() ? "pr.askAllHint" : "pr.askShownHint")}>
              <ui.Button
                size="small"
                variant="ghost"
                icon="comment"
                disabled={!canAsk()}
                onClick={() => ask(currentPr(), visibleOpenThreads())}
              >
                {allOpenShown() ? ctx.t("pr.askAll") : ctx.t("pr.askShown", { count: visibleOpenThreads().length })}
              </ui.Button>
            </ui.Tooltip>
          </Show>
          <Show when={fresh().size > 0}>
            <ui.Button size="small" variant="ghost" icon="check" onClick={markSeen}>
              {ctx.t("pr.markSeen")}
            </ui.Button>
          </Show>
          <Show when={railAvailable()}>
            <span class="wpr-rail-toggle">
              <ui.Tooltip value={ctx.t(deps.filesRail.shown() ? "pr.hideFilesRail" : "pr.showFilesRail")}>
                <ui.IconButton
                  icon={deps.filesRail.shown() ? "file-tree-active" : "file-tree"}
                  size="small"
                  variant="ghost-muted"
                  pressed={deps.filesRail.shown()}
                  label={ctx.t(deps.filesRail.shown() ? "pr.hideFilesRail" : "pr.showFilesRail")}
                  onClick={() => deps.filesRail.set(!deps.filesRail.shown())}
                />
              </ui.Tooltip>
            </span>
          </Show>
        </div>
      </Show>
    )
  }
  return ThreadBar
}
