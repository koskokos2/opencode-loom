import type { ServerRef, Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createMemo, For, Show } from "solid-js"
import type { SessionTextSearch } from "../../rpc/session-types"
import type { createContextMenu } from "../context-menu"
import type { createGitState } from "../git/git-state"
import { basename, FOLDER_NAMES } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { createReviewFlow } from "../review/review-flow"
import type { ProjectRow, SessionRow } from "../session-types"
import type { createMoves } from "../sessions/moves"
import type { createActivity } from "../sidebar/activity"
import type { createGrouping } from "../sidebar/grouping"
import type { createSidebarSearch } from "../sidebar/search"
import type { createSessionMarks } from "../sidebar/session-marks"
import type { createSessionMenu } from "../sidebar/session-menu"
import type { createSidebarItems } from "../sidebar/sidebar-items"
import { DIALOG_TABS } from "../stores"
import type { DialogTab } from "./dialog-types"
import { createMessageResults } from "./message-results"

export type MessageSearchDeps = {
  activeID: ReturnType<typeof createSessionMarks>["activeID"]
  activeQuery: Accessor<string>
  ClearSearch: ReturnType<typeof createReviewFlow>["ClearSearch"]
  ctx: GuiContext
  EmptyState: ReturnType<typeof createReviewFlow>["EmptyState"]
  folderMatches: ReturnType<typeof createGrouping>["folderMatches"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  isMac: boolean
  labelNow: ReturnType<typeof createActivity>["labelNow"]
  menu: ReturnType<typeof createContextMenu>["menu"]
  messageCache: Map<string, SessionTextSearch>
  messageScope: Accessor<string>
  messageSort: Accessor<"best" | "newest">
  messagesQuery: Accessor<string>
  needsAttention: ReturnType<typeof createActivity>["needsAttention"]
  newQuery: Accessor<string>
  openMenu: ReturnType<typeof createContextMenu>["openMenu"]
  openSession: (id: string) => void
  projects: Accessor<ProjectRow[]>
  running: ReturnType<typeof createActivity>["running"]
  server: () => ServerRef | undefined
  SessionItem: ReturnType<typeof createSidebarItems>["SessionItem"]
  sessionMatches: ReturnType<typeof createGrouping>["sessionMatches"]
  sessionMenu: ReturnType<typeof createSessionMenu>["sessionMenu"]
  sessions: Accessor<SessionRow[] | undefined>
  sessionsById: Accessor<Map<string, SessionRow>>
  setActiveQuery: Setter<string>
  setArchived: ReturnType<typeof createMoves>["setArchived"]
  setMessageScope: Setter<string>
  setMessageSort: Setter<"best" | "newest">
  setMessagesQuery: Setter<string>
  sidebarProjects: ReturnType<typeof createSidebarSearch>["sidebarProjects"]
  stores: GuiStores
  ui: Ui
  unread: ReturnType<typeof createSessionMarks>["unread"]
  whenRouted: ReturnType<typeof createMoves>["whenRouted"]
}

export function createMessageSearch(deps: MessageSearchDeps) {
  const {
    activeID,
    activeQuery,
    ClearSearch,
    ctx,
    EmptyState,
    folderMatches,
    gitDirectories,
    isMac,
    labelNow,
    menu,
    messageCache,
    messageScope,
    messageSort,
    messagesQuery,
    needsAttention,
    newQuery,
    openMenu,
    openSession,
    projects,
    running,
    server,
    SessionItem,
    sessionMatches,
    sessionMenu,
    sessions,
    sessionsById,
    setActiveQuery,
    setArchived,
    setMessageScope,
    setMessageSort,
    setMessagesQuery,
    sidebarProjects,
    stores,
    ui,
    unread,
    whenRouted,
  } = deps

  // The tree's pop-up, for drafts, Home and anywhere the left sidebar isn't showing it.
  // Sessions that want a look: waiting for you first, then running, then unread; newest first within each.
  const visibleTabs = createMemo(() => {
    const tabs = DIALOG_TABS.filter((tab) => !stores.popupTabVisibility.value.hidden.includes(tab))
    return tabs.length ? tabs : ["all" as const]
  })

  const allActiveSessions = createMemo(() => {
    const rank = (session: SessionRow) =>
      needsAttention(session.id) ? 0 : running(session.id) ? 1 : unread(session) ? 2 : 3
    return (sessions() ?? [])
      .filter((session) => rank(session) < 3)
      .sort((a, b) => rank(a) - rank(b) || b.updated - a.updated)
  })
  const activeSessionIds = createMemo(() => {
    const needle = activeQuery().trim().toLowerCase()
    return allActiveSessions()
      .filter((session) => sessionMatches(session, needle))
      .map((session) => session.id)
  })

  const ActiveList = (props: { onPick?: () => void; onTab: (tab: DialogTab) => void }) => (
    <div class="wts">
      <div class="wts-search">
        <ui.TextInput
          type="search"
          label={ctx.t("search")}
          placeholder={ctx.t("search")}
          value={activeQuery()}
          onInput={setActiveQuery}
        />
      </div>
      <Show
        when={activeSessionIds().length > 0}
        fallback={
          <Show
            when={activeQuery().trim()}
            fallback={
              <EmptyState
                actions={
                  <>
                    <Show when={visibleTabs().includes("all")}>
                      <ui.Button size="small" variant="ghost" onClick={() => props.onTab("all")}>
                        {ctx.t("dialog.showAll")}
                      </ui.Button>
                    </Show>
                    <Show when={visibleTabs().includes("new")}>
                      <ui.Button size="small" variant="ghost" onClick={() => props.onTab("new")}>
                        {ctx.t("dialog.newSession")}
                      </ui.Button>
                    </Show>
                  </>
                }
              >
                {ctx.t("dialog.noActive")}
              </EmptyState>
            }
          >
            <EmptyState actions={<ClearSearch set={setActiveQuery} />}>{ctx.t("empty")}</EmptyState>
          </Show>
        }
      >
        <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.active")}>
          <For each={activeSessionIds()}>
            {(id) => <SessionItem id={id} context hidePin option onPick={props.onPick} />}
          </For>
        </div>
      </Show>
    </div>
  )

  // Drops the common markdown markers from an excerpt, so agent replies read as text: fences, headings, bullets,
  // bold, inline code ticks and link targets.
  const plainText = (markdown: string) =>
    markdown
      .replace(/^\s*```[^\n]*$/gm, "")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
      .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
      .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "$1")
      .replace(/`([^`\n]+)`/g, "$1")
      // Excerpts are cut mid-text, so a marker can lose its partner at the edge.
      .replace(/\*\*|`/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim()

  // Marks the search's words in a snippet case-insensitively, at the start of a word: the index matches whole words,
  // their other forms ("deploy" finds "deployed") and the last word as a prefix.
  const markTerms = (snippet: string, query: string) => {
    const terms = [...new Set((query.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.toLowerCase()))].sort(
      (a, b) => b.length - a.length,
    )
    if (terms.length === 0) return snippet
    // A one-letter word isn't searched as a prefix, so it only marks a whole word.
    const alternatives = terms.map((term) => (term.length > 1 ? term : `${term}(?![\\p{L}\\p{N}])`))
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${alternatives.join("|")})`, "giu")
    return snippet.split(pattern).map((part, index) => (index % 2 ? <mark>{part}</mark> : part))
  }
  const MessageResults = createMessageResults({
    activeID,
    ClearSearch,
    ctx,
    EmptyState,
    isMac,
    labelNow,
    markTerms,
    menu,
    messageCache,
    messageScope,
    messageSort,
    openMenu,
    openSession,
    plainText,
    projects,
    server,
    sessionMenu,
    sessionsById,
    setArchived,
    setMessageScope,
    setMessageSort,
    sidebarProjects,
    ui,
  })

  const MessageSearch = (props: { onPick?: () => void }) => (
    <div class="wts">
      <div class="wts-search">
        <ui.TextInput
          type="search"
          label={ctx.t("messages.search")}
          placeholder={ctx.t("messages.search")}
          value={messagesQuery()}
          onInput={setMessagesQuery}
        />
      </div>
      <MessageResults query={messagesQuery} set={setMessagesQuery} onPick={props.onPick} />
    </div>
  )

  // Each folder's session count and latest session activity.
  const folderActivity = createMemo(() => {
    const map = new Map<string, { count: number; latest: number }>()
    for (const row of sessions() ?? []) {
      const entry = map.get(row.directory) ?? { count: 0, latest: 0 }
      entry.count++
      entry.latest = Math.max(entry.latest, row.updated)
      map.set(row.directory, entry)
    }
    return map
  })
  // Most recent session activity first; folders without sessions follow alphabetically.
  const newFolders = createMemo(() => {
    const needle = newQuery().trim().toLowerCase()
    const activity = folderActivity()
    const latest = new Map([...activity].map(([directory, entry]) => [directory, entry.latest]))
    return gitDirectories()
      .filter((directory) => !needle || folderMatches(directory, needle))
      .sort(
        (a, b) =>
          (latest.get(b) ?? 0) - (latest.get(a) ?? 0) ||
          FOLDER_NAMES.compare(basename(a), basename(b)) ||
          a.localeCompare(b),
      )
  })

  // Opens the session, then the app's own model picker on it, so the list, favorites and variants are the user's.
  // The picker's command id isn't a stable API; if it ever stops existing, the session just opens without it.
  const MODEL_PICKER_COMMAND = "model.choose"
  const openModelPicker = (id: string) =>
    whenRouted(id, () => {
      const started = Date.now()
      const timer = setInterval(() => {
        const left = ctx.sessions.current()?.id !== id
        if (left || ctx.commands.run(MODEL_PICKER_COMMAND) || Date.now() - started > 3000) clearInterval(timer)
      }, 100)
    })
  return {
    ActiveList,
    allActiveSessions,
    folderActivity,
    MessageResults,
    MessageSearch,
    newFolders,
    openModelPicker,
    visibleTabs,
  }
}
