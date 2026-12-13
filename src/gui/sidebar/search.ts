import type { Accessor, Setter } from "solid-js"
import { createMemo, createSignal } from "solid-js"
import { basename, FOLDER_NAMES, GROUP_KEY_PREFIX } from "../paths"
import type { GuiStores } from "../plugin-context"
import type { Narrow, ProjectGroup, ProjectRow } from "../session-types"
import { SEARCH_CLEAR_CHOICES } from "../stores"
import type { createGrouping } from "./grouping"
import type { createSessionMenu } from "./session-menu"

export type SidebarSearchDeps = {
  folderGroups: ReturnType<typeof createGrouping>["folderGroups"]
  groupFor: ReturnType<typeof createGrouping>["groupFor"]
  groupsFor: ReturnType<typeof createGrouping>["groupsFor"]
  pinnedGlobally: ReturnType<typeof createSessionMenu>["pinnedGlobally"]
  pinsFor: ReturnType<typeof createSessionMenu>["pinsFor"]
  projects: Accessor<ProjectRow[]>
  query: Accessor<string>
  setQuery: Setter<string>
  stores: GuiStores
}

export function createSidebarSearch(deps: SidebarSearchDeps) {
  const { folderGroups, groupFor, groupsFor, pinnedGlobally, pinsFor, projects, query, setQuery, stores } = deps

  // Alphabetical by folder name, or most recent session activity first (folders without sessions last, alphabetical).
  const flatOf = (list: ProjectGroup[] | undefined) => {
    const recent = stores.folderOrder.value.by === "recent"
    return (list ?? [])
      .flatMap((project) =>
        project.worktrees.map((worktree) => ({ key: `${project.id}\n${worktree.directory}`, project, worktree })),
      )
      .sort(
        (a, b) =>
          (recent ? b.worktree.updated - a.worktree.updated : 0) ||
          FOLDER_NAMES.compare(basename(a.worktree.directory), basename(b.worktree.directory)) ||
          a.worktree.directory.localeCompare(b.worktree.directory),
      )
  }

  // Folder groups first, newest group on top, each with its listed members in folder order; then the other folders.
  // Entries are worktree keys, or GROUP_KEY_PREFIX and a group id.
  const folderEntriesOf = (items: ReturnType<typeof flatOf>) => {
    const byGroup = new Map<string, string[]>()
    const loose: string[] = []
    for (const item of items) {
      const group = groupFor(item.worktree.directory)
      if (!group) loose.push(item.key)
      else byGroup.set(group.id, [...(byGroup.get(group.id) ?? []), item.key])
    }
    const shown = [...folderGroups()].filter((group) => byGroup.has(group.id)).sort((a, b) => b.created - a.created)
    return {
      keys: [...shown.map((group) => GROUP_KEY_PREFIX + group.id), ...loose],
      members: byGroup,
    }
  }

  // Projects in the order the sidebar first lists one of their folders.
  const sidebarProjects = () => {
    const { keys, members } = folderEntriesOf(flatOf(groupsFor("")))
    const byId = new Map(projects().map((project) => [project.id, project]))
    const ids = keys
      .flatMap((key) =>
        key.startsWith(GROUP_KEY_PREFIX) ? (members.get(key.slice(GROUP_KEY_PREFIX.length)) ?? []) : [key],
      )
      .map((key) => key.slice(0, key.indexOf("\n")))
    return [...new Set(ids)].flatMap((id) => byId.get(id) ?? [])
  }

  // The left sidebar and the pop-up each keep their own search; components read theirs from SearchContext.
  // Lists expose stable string keys alongside lookup maps so reloads update rows in place without remounting DOM.
  // `narrow` is the sidebar filter: which sessions and folders to keep (see Narrow).
  const makeSearch = (
    queryText: () => string,
    set: (value: string) => void,
    sidebar: boolean,
    narrow?: () => Narrow | undefined,
  ) => {
    const needle = createMemo(() => queryText().trim().toLowerCase())
    const [messages, setMessages] = createSignal(false)
    const groups = createMemo(() => groupsFor(needle(), narrow?.()))
    const keep = () => narrow?.()?.session
    const flatWorktrees = createMemo(() => flatOf(groups()))
    const folderEntries = createMemo(() => folderEntriesOf(flatWorktrees()))
    const recentSessions = createMemo(() =>
      (groups() ?? [])
        .flatMap((project) => project.worktrees.flatMap((worktree) => worktree.sessions))
        .filter((session) => !pinnedGlobally(session.id))
        .sort((a, b) => b.updated - a.updated),
    )
    const globalPins = createMemo(() => {
      const only = keep()
      return only ? pinsFor(needle()).filter(only) : pinsFor(needle())
    })
    return {
      sidebar,
      query: queryText,
      set,
      /** The search box looks through what was said in sessions instead of their titles. */
      messages,
      setMessages,
      /** A strip group narrows the sessions, so collapsed folders open to show its matches. */
      narrowed: () => !!narrow?.()?.focus,
      /** A search or a session state filter narrows the list, so folders list every match instead of a first few. */
      filtering: () => !!needle() || !!narrow?.()?.all,
      groups,
      projectIds: createMemo(() => (groups() ?? []).map((project) => project.id)),
      projectById: createMemo(() => new Map((groups() ?? []).map((project) => [project.id, project]))),
      flatWorktreeKeys: createMemo(() => flatWorktrees().map((item) => item.key)),
      flatWorktreeByKey: createMemo(() => new Map(flatWorktrees().map((item) => [item.key, item]))),
      folderEntryKeys: createMemo(() => folderEntries().keys),
      groupMemberKeys: (id: string) => folderEntries().members.get(id) ?? [],
      recentSessionIds: createMemo(() => recentSessions().map((session) => session.id)),
      globalPinIds: createMemo(() => globalPins().map((session) => session.id)),
    }
  }
  const sidebarSearch = makeSearch(query, setQuery, true)
  // Opening a session from the sidebar's search clears it, at once or after a delay, as Settings › Loom chooses.
  let searchClearTimer: ReturnType<typeof setTimeout> | undefined
  const cancelSearchClear = () => {
    clearTimeout(searchClearTimer)
    searchClearTimer = undefined
  }
  const sidebarSearchFocused = () => !!document.activeElement?.closest(".wts-left .wts-search")
  const scheduleSearchClear = (delay: number) => {
    cancelSearchClear()
    searchClearTimer = setTimeout(() => {
      // Still working in the search box: wait another round.
      if (sidebarSearchFocused()) return scheduleSearchClear(delay)
      searchClearTimer = undefined
      sidebarSearch.set("")
    }, delay)
  }
  const rememberSidebarSearch = (text: string) => {
    const queries = stores.sidebarSearchHistory.value.queries
    if (queries[0] === text) return
    stores.sidebarSearchHistory.set({
      queries: [text, ...queries.filter((item) => item !== text)].slice(0, SEARCH_HISTORY_LIMIT),
    })
  }
  // `keep` (⇧ held) leaves the search in place whatever Clear sidebar search says, including a clear already pending.
  const openedFromSidebarSearch = (keep: boolean) => {
    const text = query().trim()
    if (!text) return
    rememberSidebarSearch(text)
    if (keep) return cancelSearchClear()
    const after = stores.sidebarSearchClear.value.after
    const delay = SEARCH_CLEAR_DELAY_MS[after]
    if (after === "open") sidebarSearch.set("")
    else if (delay) scheduleSearchClear(delay)
  }
  return { cancelSearchClear, flatOf, makeSearch, openedFromSidebarSearch, sidebarProjects, sidebarSearch }
}

const SEARCH_HISTORY_LIMIT = 100

const SEARCH_CLEAR_DELAY_MS: Partial<Record<(typeof SEARCH_CLEAR_CHOICES)[number], number>> = {
  "10s": 10_000,
  "30s": 30_000,
  "1m": 60_000,
}
