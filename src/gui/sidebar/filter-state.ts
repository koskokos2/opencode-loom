import type { Accessor, Setter } from "solid-js"
import { createContext, createMemo, createSignal } from "solid-js"
import type { GitState } from "../../rpc/git-types"
import type { BranchPullRequest } from "../../rpc/github-types"
import { DAY_MS } from "../format"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { ProjectGroup, SessionRow, ShowKind, StripKind, WorktreeGroup } from "../session-types"

export type FilterStateDeps = {
  activeID: () => string | undefined
  branchPr: (directory: string) => BranchPullRequest | undefined
  ctx: GuiContext
  gitStates: Accessor<Partial<Record<string, GitState>>>
  pinnedGlobally: (id: string) => boolean
  pinnedLocally: (id: string) => boolean
  sessions: Accessor<SessionRow[] | undefined>
  sidebarSearch: {
    sidebar: boolean
    query: () => string
    set: (value: string) => void
    messages: Accessor<boolean>
    setMessages: Setter<boolean>
    narrowed: () => boolean
    filtering: () => boolean
    groups: Accessor<ProjectGroup[] | undefined>
    projectIds: Accessor<string[]>
    projectById: Accessor<Map<string, ProjectGroup>>
    flatWorktreeKeys: Accessor<string[]>
    flatWorktreeByKey: Accessor<Map<string, { key: string; project: ProjectGroup; worktree: WorktreeGroup }>>
    folderEntryKeys: Accessor<string[]>
    groupMemberKeys: (id: string) => string[]
    recentSessionIds: Accessor<string[]>
    globalPinIds: Accessor<string[]>
  }
  stores: GuiStores
  stripKindOf: (session: SessionRow) => "waiting" | "running" | "unread" | undefined
}

export function createFilterState(deps: FilterStateDeps) {
  const {
    activeID,
    branchPr,
    ctx,
    gitStates,
    pinnedGlobally,
    pinnedLocally,
    sessions,
    sidebarSearch,
    stores,
    stripKindOf,
  } = deps
  const SearchContext = createContext(sidebarSearch)
  // The sidebar's activity strip: what the pop-up's Active tab knows, in one line under the search box, plus the
  // folders' open PRs. Clicking a group shows just those sessions until it's clicked again.
  // The sidebar filter. Which session states show is reset each run (states change constantly); the folder options
  // are saved. Clicking a strip group shows just that state.
  const SHOW_KINDS = ["waiting", "running", "unread", "other"] as const
  const ALL_SHOWN: Record<ShowKind, boolean> = { waiting: true, running: true, unread: true, other: true }
  const [sessionShow, setSessionShow] = createSignal<Record<ShowKind, boolean>>(ALL_SHOWN)
  const sessionFilterOn = () => SHOW_KINDS.some((kind) => !sessionShow()[kind])
  const hideIdle = () => stores.idleSessions.value.hide
  const pinnedSession = (session: SessionRow) => pinnedLocally(session.id) || pinnedGlobally(session.id)
  const idleAfterDays = () => stores.idleAfter.value.days
  // Idle: not open, nothing waiting, running or unread, not pinned, and inactive for at least the chosen time.
  const idleSession = (session: SessionRow) =>
    session.id !== activeID() &&
    !stripKindOf(session) &&
    !pinnedSession(session) &&
    (idleAfterDays() === 0 || session.updated < Date.now() - idleAfterDays() * DAY_MS)
  // Folders with a session listed under them. Globally pinned sessions sit in the Pinned section instead, and
  // while idle sessions are hidden, those don't count either.
  const foldersWithSessions = createMemo(
    () =>
      new Set(
        (sessions() ?? [])
          .filter((row) => !pinnedGlobally(row.id) && (!hideIdle() || !idleSession(row)))
          .map((row) => row.directory),
      ),
  )
  const grouped = (directory: string) =>
    stores.folderGroups.value.list.some((group) => group.members.includes(directory))
  // Idle: outside any group, with no shown sessions, uncommitted changes, commits to push or open/draft PR. Grouped
  // folders were placed on purpose, so they always stay. Merged PRs and commits to pull don't count as activity, and
  // changes or commits to push stop counting when the filter is told to ignore them.
  const idleFolder = (directory: string) => {
    if (grouped(directory) || foldersWithSessions().has(directory)) return false
    const git = gitStates()[directory]
    const ignore = stores.idleFolderIgnore.value
    if ((git?.changes && !ignore.changes) || (git?.ahead && !ignore.ahead)) return false
    const pr = branchPr(directory)
    return !pr || pr.state === "merged"
  }
  const hideIdleFolders = () => stores.idleFolders.value.hide
  const idleFoldersHint = () => {
    const { changes, ahead } = stores.idleFolderIgnore.value
    if (changes && ahead) return ctx.t("filter.idleFoldersHint.ignoreBoth")
    if (changes) return ctx.t("filter.idleFoldersHint.ignoreChanges")
    if (ahead) return ctx.t("filter.idleFoldersHint.ignoreAhead")
    return ctx.t("filter.idleFoldersHint")
  }
  const sidebarFiltered = () => sessionFilterOn() || hideIdle() || hideIdleFolders()
  // The strip group the filter currently equals, when it shows exactly one of its states.
  const stripFilter = (): StripKind | undefined => {
    const shown = SHOW_KINDS.filter((kind) => sessionShow()[kind])
    return shown.length === 1 && shown[0] !== "other" ? shown[0] : undefined
  }
  const setStripFilter = (kind?: StripKind) =>
    setSessionShow(kind ? { waiting: false, running: false, unread: false, other: false, [kind]: true } : ALL_SHOWN)
  const resetSidebarFilter = () => {
    setSessionShow(ALL_SHOWN)
    stores.idleSessions.set({ hide: false })
    stores.idleFolders.set({ hide: false })
    stores.idleFolderIgnore.set({ changes: false, ahead: false })
  }
  return {
    ALL_SHOWN,
    hideIdle,
    hideIdleFolders,
    idleAfterDays,
    idleFolder,
    idleFoldersHint,
    idleSession,
    pinnedSession,
    resetSidebarFilter,
    SearchContext,
    sessionFilterOn,
    sessionShow,
    setSessionShow,
    setStripFilter,
    SHOW_KINDS,
    sidebarFiltered,
    stripFilter,
  }
}
