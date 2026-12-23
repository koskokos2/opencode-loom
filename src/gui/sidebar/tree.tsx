import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createEffect, For, Match, onCleanup, Show, Switch, useContext } from "solid-js"
import { nextGroupColor } from "../../folder-groups"
import type { createMessageResults } from "../dialog/message-results"
import type { createGroupDialog } from "../groups/group-dialog"
import { GROUP_KEY_PREFIX } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { createBranchPrs } from "../prs/branch-prs"
import type { Narrow, ProjectGroup, SessionRow, ShowKind, StripKind, WorktreeGroup } from "../session-types"
import { createActivityStrip } from "./activity-strip"
import type { createFilterState } from "./filter-state"
import type { createFolderDrag } from "./folder-drag"
import type { createGrouping } from "./grouping"
import type { createSidebarSearch } from "./search"
import type { createSessionTabs } from "./session-tabs"
import { createSidebarFilter } from "./sidebar-filter"

export type TreeDeps = {
  isMac: boolean
  ALL_SHOWN: ReturnType<typeof createFilterState>["ALL_SHOWN"]
  BranchPrIcon: (props: {
    directory: string
    onPick?: () => void
    placement?: "top" | "bottom"
    showRepo?: boolean
  }) => JSX.Element
  ClearSearch: (props: { set: (value: string) => void }) => JSX.Element
  collapsed: ReturnType<typeof createGrouping>["collapsed"]
  ctx: GuiContext
  dismissGroupSuggestion: (branchName: string) => void
  EmptyState: (props: { children: JSX.Element; actions?: JSX.Element }) => JSX.Element
  error: Accessor<unknown>
  flatOf: ReturnType<typeof createSidebarSearch>["flatOf"]
  folderGroups: ReturnType<typeof createGrouping>["folderGroups"]
  GroupBlock: (props: { id: string; onPick?: () => void }) => JSX.Element
  groupsFor: ReturnType<typeof createGrouping>["groupsFor"]
  hideIdle: ReturnType<typeof createFilterState>["hideIdle"]
  hideIdleFolders: ReturnType<typeof createFilterState>["hideIdleFolders"]
  idleAfterDays: ReturnType<typeof createFilterState>["idleAfterDays"]
  idleFolder: ReturnType<typeof createFilterState>["idleFolder"]
  idleFoldersHint: ReturnType<typeof createFilterState>["idleFoldersHint"]
  idleSession: ReturnType<typeof createFilterState>["idleSession"]
  listDragHandlers: ReturnType<typeof createFolderDrag>["listDragHandlers"]
  load: (withProjects: boolean) => Promise<void>
  makeSearch: ReturnType<typeof createSidebarSearch>["makeSearch"]
  MessageResults: ReturnType<typeof createMessageResults>
  openedFromSidebarSearch: ReturnType<typeof createSidebarSearch>["openedFromSidebarSearch"]
  openGroupDialog: ReturnType<typeof createGroupDialog>
  openSession: (id: string) => void
  PinnedSection: (props: { onPick?: () => void }) => JSX.Element
  prReadiness: ReturnType<typeof createBranchPrs>["prReadiness"]
  query: Accessor<string>
  resetSidebarFilter: ReturnType<typeof createFilterState>["resetSidebarFilter"]
  SearchContext: ReturnType<typeof createFilterState>["SearchContext"]
  sessionFilterOn: ReturnType<typeof createFilterState>["sessionFilterOn"]
  SessionItem: (props: {
    id: string
    folder?: boolean
    context?: boolean
    hidePin?: boolean
    option?: boolean
    onPick?: () => void
  }) => JSX.Element
  sessions: Accessor<SessionRow[] | undefined>
  sessionShow: ReturnType<typeof createFilterState>["sessionShow"]
  setQuery: Setter<string>
  setSessionShow: ReturnType<typeof createFilterState>["setSessionShow"]
  setStripFilter: ReturnType<typeof createFilterState>["setStripFilter"]
  SHOW_KINDS: ReturnType<typeof createFilterState>["SHOW_KINDS"]
  showMessageSearch: (text?: string) => void
  sidebarFiltered: ReturnType<typeof createFilterState>["sidebarFiltered"]
  sidebarSearch: ReturnType<typeof createSidebarSearch>["sidebarSearch"]
  stores: GuiStores
  stripFilter: ReturnType<typeof createFilterState>["stripFilter"]
  stripKindOf: (session: SessionRow) => "waiting" | "running" | "unread" | undefined
  stripPrs: ReturnType<typeof createSessionTabs>["stripPrs"]
  stripSessions: ReturnType<typeof createSessionTabs>["stripSessions"]
  suggestedGroups: Accessor<{ branch: string; directories: string[] }[]>
  syncSpin: ReturnType<typeof createSessionTabs>["syncSpin"]
  toggleCollapsed: ReturnType<typeof createGrouping>["toggleCollapsed"]
  ui: Ui
  WorktreeNode: (props: {
    id: string
    item: () => { project: ProjectGroup; worktree: WorktreeGroup } | undefined
    flat?: boolean
    onPick?: () => void
  }) => JSX.Element
}

export function createTree(deps: TreeDeps) {
  const {
    isMac,
    ALL_SHOWN,
    BranchPrIcon,
    ClearSearch,
    collapsed,
    ctx,
    dismissGroupSuggestion,
    EmptyState,
    error,
    flatOf,
    folderGroups,
    GroupBlock,
    groupsFor,
    hideIdle,
    hideIdleFolders,
    idleAfterDays,
    idleFolder,
    idleFoldersHint,
    idleSession,
    listDragHandlers,
    load,
    makeSearch,
    MessageResults,
    openedFromSidebarSearch,
    openGroupDialog,
    openSession,
    PinnedSection,
    prReadiness,
    query,
    resetSidebarFilter,
    SearchContext,
    sessionFilterOn,
    SessionItem,
    sessions,
    sessionShow,
    setQuery,
    setSessionShow,
    setStripFilter,
    SHOW_KINDS,
    showMessageSearch,
    sidebarFiltered,
    sidebarSearch,
    stores,
    stripFilter,
    stripKindOf,
    stripPrs,
    stripSessions,
    suggestedGroups,
    syncSpin,
    toggleCollapsed,
    ui,
    WorktreeNode,
  } = deps
  // Groups this small show a mark per session, each opening it; larger groups fold into one mark and a count that
  // narrows the list.
  const STRIP_SEPARATE_MAX = 3
  const STRIP_LABELS = { waiting: "strip.waiting", running: "strip.running", unread: "strip.unread" } as const
  const StripMark = (props: { kind: StripKind }) => (
    <Switch>
      <Match when={props.kind === "waiting"}>
        <ui.Icon name="circle-exclamation" size="small" class="wts-strip-wait" />
      </Match>
      <Match when={props.kind === "running"}>
        <span class="wts-spinner" ref={syncSpin} />
      </Match>
      <Match when={props.kind === "unread"}>
        <span class="wts-dot wts-dot-unread" />
      </Match>
    </Switch>
  )
  // Estimated widths (px) for fitting the line: a mark plus its gap, and a group's padding.
  const STRIP_MARK = { waiting: 15, running: 13, unread: 10, pr: 16 } as const
  const stripGroupWidth = (kind: keyof typeof STRIP_MARK, count: number, folded: boolean) =>
    count === 0 ? 0 : (folded ? STRIP_MARK[kind] + 4 + String(count).length * 7 : count * STRIP_MARK[kind]) + 12
  const ActivityStrip = createActivityStrip({
    BranchPrIcon,
    ctx,
    openSession,
    prReadiness,
    setStripFilter,
    stores,
    STRIP_LABELS,
    STRIP_MARK,
    STRIP_SEPARATE_MAX,
    stripFilter,
    stripGroupWidth,
    StripMark,
    stripPrs,
    stripSessions,
    ui,
  })

  // The funnel at the right of the sidebar's search, styled like the Changes file filter.
  // Matches .wts-filter-menu's width in tree.css; used to keep the portaled menu inside the window.
  const FILTER_MENU_WIDTH = 224
  const SidebarFilter = createSidebarFilter({
    ctx,
    FILTER_MENU_WIDTH,
    flatOf,
    groupsFor,
    hideIdle,
    hideIdleFolders,
    idleAfterDays,
    idleFolder,
    idleFoldersHint,
    idleSession,
    resetSidebarFilter,
    sessions,
    sidebarFiltered,
    stores,
    ui,
  })

  // The sidebar's own search with the filter applied, so the list keeps its usual folders and rows. Typing a search
  // reaches idle sessions and folders too, so old work stays findable; the session state filter still applies.
  const stripSearch = makeSearch(query, setQuery, true, (): Narrow | undefined => {
    const searching = !!query().trim()
    const idleSessionsHidden = hideIdle() && !searching
    const idleFoldersHidden = hideIdleFolders() && !searching
    if (!sessionFilterOn() && !idleSessionsHidden && !idleFoldersHidden) return undefined
    const shown = sessionShow()
    return {
      ...(sessionFilterOn() || idleSessionsHidden
        ? {
            session: (session: SessionRow) =>
              shown[stripKindOf(session) ?? "other"] && (!idleSessionsHidden || !idleSession(session)),
            focus: sessionFilterOn(),
            all: sessionFilterOn(),
          }
        : {}),
      ...(idleFoldersHidden ? { folder: (directory: string) => !idleFolder(directory) } : {}),
    }
  })
  // One short line for the bar above a narrowed list: names whichever is fewer, the shown or the hidden states.
  const filterSummary = () => {
    const only = stripFilter()
    if (only) return ctx.plural(STRIP_LABELS[only], stripSessions(only).length)
    const label = (kinds: readonly ShowKind[]) => kinds.map((kind) => ctx.t(`filter.${kind}`)).join(", ")
    const shown = SHOW_KINDS.filter((kind) => sessionShow()[kind])
    const hidden = SHOW_KINDS.filter((kind) => !sessionShow()[kind])
    if (shown.length === 0) return ctx.t("filter.none")
    return hidden.length < shown.length
      ? ctx.t("filter.hiding", { states: label(hidden) })
      : ctx.t("filter.showing", { states: label(shown) })
  }
  // The search finds nothing even before the filter narrows it, so showing all states wouldn't help.
  const searchMissed = () =>
    !!query().trim() && (sidebarSearch.groups() ?? []).length === 0 && sidebarSearch.globalPinIds().length === 0
  const StripFilteredList = (props: { flat?: boolean; onPick?: () => void }) => (
    <>
      <Show when={sessionFilterOn()}>
        <div class="wts-strip-filter">
          <span class="wts-strip-filter-text">{filterSummary()}</span>
          <button type="button" class="wts-strip-filter-clear" onClick={() => setSessionShow(ALL_SHOWN)}>
            {ctx.t("strip.showAll")}
          </button>
        </div>
      </Show>
      <Show
        when={(stripSearch.groups() ?? []).length > 0 || stripSearch.globalPinIds().length > 0}
        fallback={
          <EmptyState
            actions={
              <Show when={searchMissed()}>
                <SearchHistory text={query().trim()} />
              </Show>
            }
          >
            {searchMissed() ? <span class="wts-empty-search">{ctx.t("empty.search")}</span> : ctx.t("filter.none")}
          </EmptyState>
        }
      >
        <SearchContext.Provider value={stripSearch}>
          <SidebarRows flat={props.flat} onPick={props.onPick} />
        </SearchContext.Provider>
      </Show>
    </>
  )
  const SearchHistory = (props: { text: string }) => (
    <ui.Button size="small" variant="neutral" onClick={() => showMessageSearch(props.text)}>
      {ctx.t("empty.searchHistory")}
    </ui.Button>
  )

  // The list under the search box, from whichever search the context provides (the strip narrows it with its own).
  const SidebarRows = (props: { flat?: boolean; onPick?: () => void }) => {
    const search = useContext(SearchContext)
    const projectFolded = (projectID: string) => collapsed(projectID) && !search.narrowed()
    return (
      <>
        <PinnedSection onPick={props.onPick} />
        <Show
          when={props.flat}
          fallback={
            <For each={search.projectIds()}>
              {(projectID) => (
                <Show when={search.projectById().get(projectID)}>
                  {(project) => (
                    <div class="wts-project">
                      <button
                        type="button"
                        class="wts-row wts-project-row"
                        data-wts-key={`project:${projectID}`}
                        onClick={() => toggleCollapsed(projectID)}
                      >
                        <ui.Icon name={projectFolded(projectID) ? "chevron-right" : "chevron-down"} size="small" />
                        <span class="wts-label">{project().name}</span>
                      </button>
                      <Show when={!projectFolded(projectID)}>
                        <For each={project().worktrees.map((worktree) => worktree.directory)}>
                          {(directory) => (
                            <WorktreeNode
                              id={`${projectID}\n${directory}`}
                              item={() => {
                                const current = project()
                                const worktree = current.worktrees.find((item) => item.directory === directory)
                                return worktree ? { project: current, worktree } : undefined
                              }}
                              onPick={props.onPick}
                            />
                          )}
                        </For>
                      </Show>
                    </div>
                  )}
                </Show>
              )}
            </For>
          }
        >
          <Show
            when={stores.layout.value.by === "sessions"}
            fallback={
              <For each={search.folderEntryKeys()}>
                {(key) =>
                  key.startsWith(GROUP_KEY_PREFIX) ? (
                    <GroupBlock id={key.slice(GROUP_KEY_PREFIX.length)} onPick={props.onPick} />
                  ) : (
                    <WorktreeNode
                      id={key}
                      item={() => search.flatWorktreeByKey().get(key)}
                      flat
                      onPick={props.onPick}
                    />
                  )
                }
              </For>
            }
          >
            <div class="wts-recent">
              <For each={search.recentSessionIds()}>
                {(id) => <SessionItem id={id} context onPick={props.onPick} />}
              </For>
            </div>
          </Show>
        </Show>
      </>
    )
  }

  const Tree = (props: { flat?: boolean; onPick?: () => void; Results?: () => JSX.Element }) => {
    const search = useContext(SearchContext)
    let scrollTimer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => clearTimeout(scrollTimer))
    // The sidebar hides the native scrollbar so row highlights can reach its right edge; this thumb floats over the
    // rows in its place. CSS shows it only in the sidebar.
    let thumb: HTMLDivElement | undefined
    const thumbGeometry = (element: HTMLElement) => {
      const overflow = element.scrollHeight - element.clientHeight
      const size = Math.max(24, (element.clientHeight * element.clientHeight) / element.scrollHeight)
      return { overflow, size, travel: element.clientHeight - size }
    }
    const syncFade = (element: HTMLElement) => {
      element.toggleAttribute("data-fade-top", element.scrollTop > 2)
      element.toggleAttribute("data-fade-bottom", element.scrollTop + element.clientHeight < element.scrollHeight - 2)
      if (!thumb) return
      const { overflow, size, travel } = thumbGeometry(element)
      thumb.toggleAttribute("data-idle", overflow <= 1)
      if (overflow <= 1) return
      thumb.style.height = `${size}px`
      thumb.style.transform = `translateY(${(element.scrollTop / overflow) * travel}px)`
    }
    let list: HTMLDivElement | undefined
    let drag: { pointer: number; y: number; scroll: number } | undefined
    const onThumbDown = (event: PointerEvent) => {
      if (!list || !thumb || event.button !== 0) return
      event.preventDefault()
      thumb.setPointerCapture(event.pointerId)
      thumb.dataset.dragging = ""
      drag = { pointer: event.pointerId, y: event.clientY, scroll: list.scrollTop }
    }
    const onThumbMove = (event: PointerEvent) => {
      if (!list || !drag || event.pointerId !== drag.pointer) return
      const { overflow, travel } = thumbGeometry(list)
      if (travel > 0) list.scrollTop = drag.scroll + ((event.clientY - drag.y) * overflow) / travel
    }
    const onThumbUp = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointer) return
      drag = undefined
      if (thumb) delete thumb.dataset.dragging
    }
    // While the sidebar is searched, its first match is highlighted, ↑ and ↓ in the search box move the highlight, and
    // Enter opens the highlighted row. With no search nothing is highlighted, so the row of the open session stays
    // the only marked one. The pop-up keeps its own highlight.
    let root: HTMLDivElement | undefined
    let match: HTMLElement | undefined
    // Set once the arrow keys move the highlight, so live list updates keep it there; a new search clears it.
    let picked = false
    let matchFrame = 0
    // Which saved search ↑ and ⌥↑/⌥↓ last put in the box; editing the text drops back to the newest.
    let historyAt = -1
    // ↵ opens a row by clicking it, which loses the modifier keys, so ⇧↵ passes "keep the search" along here.
    let keepSearch = false
    const matchRows = () =>
      search.query().trim()
        ? [...(root?.querySelectorAll<HTMLElement>(".wts-list .wts-row") ?? [])].filter(
            (row) => row.offsetParent !== null && !row.matches(":disabled"),
          )
        : []
    const setMatch = (next: HTMLElement | undefined) => {
      if (next === match) return
      match?.removeAttribute("data-wts-highlight")
      match = next
      match?.setAttribute("data-wts-highlight", "")
    }
    const markFirstMatch = () => {
      if (!search.sidebar) return
      cancelAnimationFrame(matchFrame)
      matchFrame = requestAnimationFrame(() => {
        const rows = matchRows()
        if (picked && match && rows.includes(match)) return
        picked = false
        setMatch(rows.find((row) => row.matches(".wts-session-row")) ?? rows[0])
      })
    }
    createEffect(() => {
      search.query()
      search.messages()
      picked = false
      markFirstMatch()
    })
    onCleanup(() => cancelAnimationFrame(matchFrame))
    // The sidebar is too narrow for excerpts, so its toggle hands the search to the pop-up's History tab; the pop-up
    // switches its own list in place.
    const toggleMessages = () => {
      if (search.sidebar) return showMessageSearch(search.query().trim())
      search.setMessages(!search.messages())
      root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
    }
    const toggleLabel = () =>
      search.sidebar
        ? ctx.t("messages.toggleOpen")
        : search.messages()
          ? ctx.t("messages.toggleOff")
          : ctx.t("messages.toggleOn")
    const searchKeys = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.altKey && !event.isComposing && event.target instanceof HTMLInputElement) {
        event.preventDefault()
        toggleMessages()
        return
      }
      if (!search.sidebar || event.isComposing || !(event.target instanceof HTMLInputElement)) return
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      const arrow = event.key === "ArrowDown" || event.key === "ArrowUp"
      const altOnly = event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
      if (arrow && (altOnly || (plain && event.key === "ArrowUp" && !search.query()))) {
        const queries = stores.sidebarSearchHistory.value.queries
        const at = queries[historyAt] === search.query() ? historyAt : -1
        const next = event.key === "ArrowUp" ? Math.min(at + 1, queries.length - 1) : at - 1
        if (next === at || (next < 0 && at < 0)) return
        event.preventDefault()
        historyAt = next
        search.set(next < 0 ? "" : queries[next])
        const input = event.target
        requestAnimationFrame(() => input.select())
        return
      }
      if (plain && arrow) {
        const rows = matchRows()
        if (!rows.length) return
        event.preventDefault()
        const index = match ? rows.indexOf(match) : -1
        const by = event.key === "ArrowDown" ? 1 : -1
        const next = rows[index === -1 ? 0 : Math.max(0, Math.min(rows.length - 1, index + by))]
        cancelAnimationFrame(matchFrame)
        picked = true
        setMatch(next)
        next.scrollIntoView({ block: "nearest" })
        return
      }
      if (event.key !== "Enter" || !match?.isConnected) return
      event.preventDefault()
      const target =
        match instanceof HTMLButtonElement ? match : match.querySelector<HTMLElement>(".wts-worktree-toggle")
      keepSearch = event.shiftKey
      target?.click()
      keepSearch = false
    }
    const bindList = (element: HTMLDivElement) => {
      list = element
      let frame = 0
      const schedule = () => {
        markFirstMatch()
        if (frame) return
        frame = requestAnimationFrame(() => {
          frame = 0
          syncFade(element)
        })
      }
      const resize = new ResizeObserver(schedule)
      resize.observe(element)
      const mutations = new MutationObserver(schedule)
      mutations.observe(element, { childList: true, subtree: true })
      schedule()
      onCleanup(() => {
        cancelAnimationFrame(frame)
        resize.disconnect()
        mutations.disconnect()
      })
    }
    const onScroll = (event: Event) => {
      const element = event.currentTarget
      if (!(element instanceof HTMLElement)) return
      syncFade(element)
      element.dataset.scrolling = ""
      clearTimeout(scrollTimer)
      scrollTimer = setTimeout(() => delete element.dataset.scrolling, 700)
    }
    return (
      <div
        class="wts"
        ref={root}
        onClick={(event) => {
          if (search.sidebar && event.target instanceof Element && event.target.closest(".wts-session-row"))
            openedFromSidebarSearch(keepSearch || event.shiftKey)
        }}
      >
        <div class="wts-search" data-wts-message-toggle onKeyDown={searchKeys}>
          <div class="wts-search-field">
            <ui.TextInput
              type="search"
              label={search.messages() ? ctx.t("messages.searchShort") : ctx.t("search.titles")}
              placeholder={
                search.messages()
                  ? ctx.t("messages.searchShort")
                  : ctx.t(props.Results ? "palette.hint" : "search.titles")
              }
              value={search.query()}
              onInput={search.set}
            />
            <span class="wts-search-end">
              <ui.Tooltip placement="bottom" value={toggleLabel()} keys={[isMac ? "⌥" : "Alt", "↵"]}>
                <ui.IconButton
                  icon={ctx.icons.textSearch}
                  size="small"
                  variant="ghost-muted"
                  label={toggleLabel()}
                  class="wts-search-mode"
                  pressed={search.sidebar ? undefined : search.messages()}
                  onClick={toggleMessages}
                />
              </ui.Tooltip>
              <Show when={search.query()}>
                <ui.IconButton
                  icon="close-small"
                  size="small"
                  variant="ghost-muted"
                  label={ctx.t("dialog.clearSearch")}
                  class="wts-search-clear"
                  onClick={(event) => {
                    search.set("")
                    if (event.currentTarget instanceof Element)
                      event.currentTarget.closest(".wts-search-field")?.querySelector("input")?.focus()
                  }}
                />
              </Show>
            </span>
          </div>
          <Show when={search.sidebar}>
            <SidebarFilter />
          </Show>
        </div>
        <Show
          when={
            search.sidebar &&
            stores.layout.value.by === "folders" &&
            stores.groupSuggestions.value.enabled &&
            suggestedGroups()[0]
          }
        >
          {(suggestion) => (
            <div class="wts-group-suggest" data-color={nextGroupColor(folderGroups())} role="status">
              <span class="wts-group-suggest-text">
                {ctx.t("group.suggest", { count: suggestion().directories.length, branch: suggestion().branch })}
              </span>
              <span class="wts-group-suggest-actions">
                <ui.Button
                  size="small"
                  variant="neutral"
                  onClick={() => openGroupDialog({ directories: suggestion().directories })}
                >
                  {ctx.t("group.suggestGroup")}
                </ui.Button>
                <ui.Button size="small" variant="ghost" onClick={() => dismissGroupSuggestion(suggestion().branch)}>
                  {ctx.t("group.suggestLater")}
                </ui.Button>
              </span>
            </div>
          )}
        </Show>
        <Show when={search.sidebar && stores.activityStrip.value.shown}>
          <ActivityStrip />
        </Show>
        <Show
          when={!search.messages()}
          fallback={
            <MessageResults
              query={search.query}
              set={search.set}
              onPick={props.onPick}
              listRef={bindList}
              onScroll={onScroll}
            />
          }
        >
          <Show when={!props.Results || !search.query().trim()} fallback={props.Results && <props.Results />}>
            <Show
              when={search.groups()}
              fallback={
                <Show
                  when={error()}
                  fallback={
                    <EmptyState>
                      <ui.Loader size="small" /> {ctx.t("loading")}
                    </EmptyState>
                  }
                >
                  <EmptyState
                    actions={
                      <ui.Button size="small" variant="ghost" onClick={() => void load(true)}>
                        {ctx.t("retry")}
                      </ui.Button>
                    }
                  >
                    {ctx.t("failed")}
                  </EmptyState>
                </Show>
              }
            >
              {(items) => (
                <Show
                  when={items().length > 0 || (search.sidebar && sessionFilterOn())}
                  fallback={
                    <EmptyState
                      actions={
                        <Show when={search.query().trim()}>
                          {search.sidebar ? (
                            <SearchHistory text={search.query().trim()} />
                          ) : (
                            <ClearSearch set={search.set} />
                          )}
                        </Show>
                      }
                    >
                      {search.sidebar && search.query().trim() ? (
                        <span class="wts-empty-search">{ctx.t("empty.search")}</span>
                      ) : (
                        ctx.t("empty")
                      )}
                    </EmptyState>
                  }
                >
                  <div class="wts-list-frame">
                    <div class="wts-list" ref={bindList} onScroll={onScroll} {...listDragHandlers}>
                      <Show
                        when={!(search.sidebar && sidebarFiltered())}
                        fallback={<StripFilteredList flat={props.flat} onPick={props.onPick} />}
                      >
                        <SidebarRows flat={props.flat} onPick={props.onPick} />
                      </Show>
                    </div>
                    <div
                      class="wts-scroll-thumb"
                      ref={thumb}
                      data-idle=""
                      aria-hidden="true"
                      onPointerDown={onThumbDown}
                      onPointerMove={onThumbMove}
                      onPointerUp={onThumbUp}
                      onPointerCancel={onThumbUp}
                    />
                  </div>
                </Show>
              )}
            </Show>
          </Show>
        </Show>
      </div>
    )
  }
  return Tree
}
