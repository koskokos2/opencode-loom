import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { Show } from "solid-js"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import type { createChecks } from "./checks"
import type { createConversationRead } from "./conversation-read"
import type { createLoading } from "./loading"
import type { createThreadGroups } from "./thread-groups"

export type TabsDeps = {
  activeTab: Accessor<"conversation" | "threads" | "checks" | "description">
  checkItems: ReturnType<typeof createChecks>["checkItems"]
  conversation: ReturnType<typeof createConversationRead>["conversation"]
  ctx: Context
  deps: PrPanelDeps
  freshThreadCount: ReturnType<typeof createThreadGroups>["freshThreadCount"]
  hasNonPassingChecks: ReturnType<typeof createChecks>["hasNonPassingChecks"]
  narrow: Accessor<boolean>
  passingChecks: ReturnType<typeof createChecks>["passingChecks"]
  switchTab: ReturnType<typeof createLoading>["switchTab"]
  ui: Ui
  unreadComments: ReturnType<typeof createConversationRead>["unreadComments"]
  unreadWarning: ReturnType<typeof createConversationRead>["unreadWarning"]
  unresolvedThreads: ReturnType<typeof createThreadGroups>["unresolvedThreads"]
  unsuccessfulCount: ReturnType<typeof createChecks>["unsuccessfulCount"]
  yourTurnCount: ReturnType<typeof createThreadGroups>["yourTurnCount"]
}

export function createTabs(input: TabsDeps) {
  const {
    activeTab,
    checkItems,
    conversation,
    ctx,
    deps,
    freshThreadCount,
    hasNonPassingChecks,
    narrow,
    passingChecks,
    switchTab,
    ui,
    unreadComments,
    unreadWarning,
    unresolvedThreads,
    unsuccessfulCount,
    yourTurnCount,
  } = input

  const Tabs = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    // GitHub's overall result also covers the checks that weren't loaded.
    const unloaded = () => currentPr().missing?.checks ?? 0
    const failing = () => unsuccessfulCount() > 0 || (unloaded() > 0 && /^(FAILURE|ERROR)$/.test(currentPr().checks))
    const running = () => hasNonPassingChecks() || (unloaded() > 0 && /^(PENDING|EXPECTED)$/.test(currentPr().checks))
    return (
      <nav class="wpr-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab() === "threads"}
          class="wpr-tab"
          data-active={activeTab() === "threads" ? "" : undefined}
          title={narrow() ? ctx.t("pr.tab.threads") : undefined}
          onClick={() => switchTab("threads")}
        >
          <Show when={freshThreadCount() > 0 || yourTurnCount() > 0}>
            <span
              class="wpr-dot"
              data-state="new"
              title={
                yourTurnCount() > 0 ? ctx.plural("prs.waitingForYou", yourTurnCount()) : ctx.t("pr.newThreadComments")
              }
            />
          </Show>
          <ui.Icon name={deps.icons.threads} size="small" class="wpr-tab-icon" />
          <span class="wpr-tab-label">{ctx.t("pr.tab.threads")}</span>
          <span class="wpr-tab-count">
            {unresolvedThreads().length}
            {currentPr().missing?.threads ? "+" : ""}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab() === "conversation"}
          class="wpr-tab"
          data-active={activeTab() === "conversation" ? "" : undefined}
          title={
            [
              narrow() ? ctx.t("pr.tab.conversation") : "",
              unreadComments().length > 0
                ? ctx.t("pr.readProgress", {
                    read: conversation().length - unreadComments().length,
                    total: conversation().length,
                  })
                : "",
            ]
              .filter(Boolean)
              .join(" · ") || undefined
          }
          onClick={() => switchTab("conversation")}
        >
          <Show when={unreadComments().length > 0}>
            <Show when={unreadWarning()} fallback={<span class="wpr-dot" data-state="new" />}>
              <span class="wpr-dot" data-state="changes" title={ctx.t("pr.unreadWarning")} />
            </Show>
          </Show>
          <ui.Icon name="comment" size="small" class="wpr-tab-icon" />
          <span class="wpr-tab-label">{ctx.t("pr.tab.conversation")}</span>
          <Show when={conversation().length > 0}>
            <span class="wpr-tab-count">
              <Show when={unreadComments().length > 0} fallback={conversation().length}>
                {conversation().length - unreadComments().length}/{conversation().length}
              </Show>
            </span>
          </Show>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab() === "checks"}
          class="wpr-tab"
          data-active={activeTab() === "checks" ? "" : undefined}
          title={narrow() ? ctx.t("pr.tab.checks") : undefined}
          onClick={() => switchTab("checks")}
        >
          <Show when={failing() || running()}>
            <Show
              when={failing()}
              fallback={<span class="wts-spinner wpr-tab-spinner" title={ctx.t("prs.checksRunning")} />}
            >
              <span class="wpr-dot" data-state="changes" />
            </Show>
          </Show>
          <ui.Icon name="circle-check" size="small" class="wpr-tab-icon" />
          <span class="wpr-tab-label">{ctx.t("pr.tab.checks")}</span>
          <Show when={checkItems().length > 0}>
            <span class="wpr-tab-count">
              {passingChecks().length}/{checkItems().length + unloaded()}
            </span>
          </Show>
        </button>
        <Show when={currentPr().description.trim()}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab() === "description"}
            class="wpr-tab"
            data-active={activeTab() === "description" ? "" : undefined}
            title={narrow() ? ctx.t("pr.description") : undefined}
            onClick={() => switchTab("description")}
          >
            <ui.Icon name="file-document" size="small" class="wpr-tab-icon" />
            <span class="wpr-tab-label">{ctx.t("pr.description")}</span>
          </button>
        </Show>
      </nav>
    )
  }
  return Tabs
}
