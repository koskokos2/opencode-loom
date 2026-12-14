import type { ServerRef, SessionRef } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import type { BranchPullRequest } from "../../rpc/github-types"
import type { createChangesWiring } from "../changes/changes-wiring"
import { DAY_MS } from "../format"
import type { createGitState } from "../git/git-state"
import type { GuiContext, GuiStores } from "../plugin-context"
import { SERVER } from "../plugin-context"
import type { createBranchPrs } from "../prs/branch-prs"
import { MAX_SESSIONS } from "../session-types"
import type { SessionRow, SidePanels, StripKind } from "../session-types"
import type { createPromptSettings } from "../settings/prompt-settings"
import type { createActivity } from "./activity"
import type { createFilterState } from "./filter-state"
import type { createSessionMarks } from "./session-marks"

// A pinned session used within this many days stays loaded ahead of the rest; after that it ranks like any other.
const PINNED_PRIORITY_DAYS = 5

// OpenCode loads every open session's tab at startup; past about 50 the app is noticeably slower to start and switch.
// It also keeps side tabs and other per-session state for 50 sessions, open tabs first, so staying under 50 leaves
// room for the sessions closed most recently.
const OPEN_SESSION_LIMIT = 45

export type SessionTabsDeps = {
  activeID: ReturnType<typeof createSessionMarks>["activeID"]
  allActiveSessions: Accessor<SessionRow[]>
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  ctx: GuiContext
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  isDisposed: () => boolean
  needsAttention: ReturnType<typeof createActivity>["needsAttention"]
  pinnedSession: ReturnType<typeof createFilterState>["pinnedSession"]
  prViews: ReturnType<typeof createChangesWiring>["prViews"]
  queueViews: ReturnType<typeof createChangesWiring>["queueViews"]
  running: ReturnType<typeof createActivity>["running"]
  savedMemory: ReturnType<typeof createPromptSettings>["savedMemory"]
  scrollEntries: ReturnType<typeof createChangesWiring>["scrollEntries"]
  server: () => ServerRef | undefined
  sessionsById: Accessor<Map<string, SessionRow>>
  sessionsLive: Accessor<boolean>
  setStripFilter: ReturnType<typeof createFilterState>["setStripFilter"]
  stores: GuiStores
  stripFilter: ReturnType<typeof createFilterState>["stripFilter"]
  stripKindOf: (session: SessionRow) => "waiting" | "running" | "unread" | undefined
}

export function createSessionTabs(deps: SessionTabsDeps) {
  const {
    activeID,
    allActiveSessions,
    branchPr,
    ctx,
    gitDirectories,
    isDisposed,
    needsAttention,
    pinnedSession,
    prViews,
    queueViews,
    running,
    savedMemory,
    scrollEntries,
    server,
    sessionsById,
    sessionsLive,
    setStripFilter,
    stores,
    stripFilter,
    stripKindOf,
  } = deps
  // Empty text also means "not loaded". Only a nonempty → empty transition on the same mounted
  // screen proves a draft was cleared. Never infer that a background tab is safe on startup.
  const [cleared, setCleared] = createSignal<ReadonlySet<string>>(new Set())
  const drafts = new Set<string>()
  const mounted = createMemo(
    () => {
      const screen = ctx.screen.current()
      const session = ctx.sessions.current()
      const tab = ctx.tabs.list().find((item) => item.active)
      // The routed composer and active tab can change on different ticks.
      if (screen && session?.server.id === SERVER && tab?.key === session.tab && tab.session?.id === session.id)
        return { screen, key: session.id, visit: session.visit }
    },
    undefined,
    { equals: (a, b) => a?.screen === b?.screen && a?.visit === b?.visit && a?.key === b?.key },
  )
  createKeyed(mounted, (current) => {
    const { key, screen } = current
    let typed = false
    createEffect(() => {
      if (mounted() !== current) return
      const empty = !screen.composer.text()
      if (!empty) typed = true
      if (!typed) return
      if (empty) drafts.delete(key)
      else drafts.add(key)
      setCleared((before) => {
        if (before.has(key) === empty) return before
        const next = new Set(before)
        if (empty) next.add(key)
        else next.delete(key)
        return next
      })
    })
  })
  const [archivedIds, setArchivedIds] = createSignal<ReadonlySet<string>>(new Set())
  const markArchived = (id: string, archived: boolean) =>
    setArchivedIds((ids) => {
      if (ids.has(id) === archived) return ids
      const next = new Set(ids)
      if (archived) next.add(id)
      else next.delete(id)
      return next
    })
  createKeyed(
    () => server()?.data,
    (data) => {
      onCleanup(data.on("session.archived", (event) => markArchived(event.data.sessionID, true)))
      onCleanup(data.on("session.unarchived", (event) => markArchived(event.data.sessionID, false)))
    },
  )
  const sessionTabs = createMemo(() =>
    ctx.tabs
      .list()
      .flatMap((tab) =>
        tab.session?.server.id === SERVER && !tab.session.pending
          ? [{ key: tab.key, id: tab.session.id, active: tab.active, ref: tab.session }]
          : [],
      ),
  )
  createEffect(() => {
    const open = new Set(sessionTabs().map((tab) => tab.id))
    for (const key of drafts) if (!open.has(key)) drafts.delete(key)
    setCleared((before) =>
      [...before].every((key) => open.has(key)) ? before : new Set([...before].filter((key) => open.has(key))),
    )
  })
  // A tab whose session isn't listed (another folder, or older than the list reaches) is asked about once, to learn
  // whether it was archived and, if not, how recent it is. A failed lookup is asked again after UNLISTED_RETRY_MS.
  const UNLISTED_RETRY_MS = 60_000
  const tabsAsked = new Set<string>()
  const [unlistedUpdated, setUnlistedUpdated] = createSignal<ReadonlyMap<string, number>>(new Map())
  let askingTabs = false
  const askUnlistedTabs = async () => {
    if (askingTabs) return
    askingTabs = true
    try {
      while (!isDisposed()) {
        const ref = server()
        const listed = sessionsById()
        const tab = sessionTabs().find((item) => !listed.has(item.id) && !tabsAsked.has(item.id))
        if (!ref || !tab) return
        tabsAsked.add(tab.id)
        const info = await ref.client.session.get({ sessionID: tab.id }).catch(() => undefined)
        if (!info) {
          setTimeout(() => {
            tabsAsked.delete(tab.id)
            void askUnlistedTabs()
          }, UNLISTED_RETRY_MS)
          continue
        }
        if (info.time.archived) markArchived(tab.id, true)
        else setUnlistedUpdated((map) => new Map(map).set(tab.id, info.time.updated))
      }
    } finally {
      askingTabs = false
    }
  }
  // When each session was last on screen, so one just read ranks as recent without new activity.
  const viewedAt = savedMemory<{ at: number }>(stores.viewedAt)
  let onScreen: string | undefined
  createEffect(() => {
    const id = activeID()
    const now = Date.now()
    if (onScreen) viewedAt.set(onScreen, { at: now })
    if (id) viewedAt.set(id, { at: now })
    onScreen = id
  })
  // Hiding the window saves at once, with the session on screen counted as viewed until then. Closing it can't: the
  // app closes storage before a plugin's page-hide listener runs.
  const onHidden = () => {
    if (document.visibilityState !== "hidden") return
    if (onScreen) viewedAt.set(onScreen, { at: Date.now() })
    for (const memory of [viewedAt, prViews, queueViews, scrollEntries]) memory.flush()
  }
  document.addEventListener("visibilitychange", onHidden)
  onCleanup(() => document.removeEventListener("visibilitychange", onHidden))
  // A tab opened after startup counts as just viewed, so one opened in the background isn't closed at once for its old
  // activity. Declared before the limit below so the mark is there when it runs.
  let knownTabs: ReadonlySet<string> | undefined
  createEffect(() => {
    const ids = sessionTabs().map((tab) => tab.id)
    const now = Date.now()
    if (knownTabs) for (const id of ids) if (!knownTabs.has(id)) viewedAt.set(id, { at: now })
    if (knownTabs || ids.length > 0) knownTabs = new Set(ids)
  })
  // OpenCode finds a closed tab's place in the strip at once but removes it a moment later, so a second close before
  // the first lands removes the wrong tab. Tabs close one at a time, each after the previous one has left the list.
  let closingKey: string | undefined
  createEffect(() => {
    // Until the route settles no tab is on screen, and the one about to be restored must stay.
    if (!sessionsLive()) return
    const active = ctx.tabs.list().find((tab) => tab.active)
    const routed = ctx.sessions.current()
    if (!active || (routed && routed.tab !== active.key)) return
    if (closingKey && sessionTabs().some((tab) => tab.key === closingKey)) return
    const archived = archivedIds()
    const rows = sessionsById()
    const unlisted = unlistedUpdated()
    // An unlisted tab counts once its session has been asked about; until then it is neither kept nor closed.
    const open = sessionTabs().flatMap((tab) => {
      if (archived.has(tab.id)) return []
      const row = rows.get(tab.id)
      // Unread sessions aren't kept: closing a tab leaves the session unread, and one that just finished ranks as recent.
      const kept = tab.active || !cleared().has(tab.id) || needsAttention(tab.id) || running(tab.id)
      if (row) return [{ tab, updated: row.updated, kept, pinned: pinnedSession(row) }]
      const updated = unlisted.get(tab.id)
      return updated === undefined ? [] : [{ tab, updated, kept, pinned: false }]
    })
    const kept = open.filter((item) => item.kept).length
    const recent = (item: (typeof open)[number]) => Math.max(item.updated, viewedAt.get(item.tab.id)?.at ?? 0)
    const pinnedSince = Date.now() - PINNED_PRIORITY_DAYS * DAY_MS
    // Only the user's own visits keep a pinned session's priority, not an agent's activity in it.
    const rank = (item: (typeof open)[number]) =>
      item.pinned && (viewedAt.get(item.tab.id)?.at ?? 0) >= pinnedSince ? 1 : 0
    const overflow = open
      .filter((item) => !item.kept)
      .sort((a, b) => rank(b) - rank(a) || recent(b) - recent(a))
      .slice(Math.max(0, OPEN_SESSION_LIMIT - kept))
      .map(({ tab }) => tab)
    const next = [
      ...sessionTabs().filter((tab) => !tab.active && archived.has(tab.id) && cleared().has(tab.id)),
      ...overflow,
    ].at(0)
    closingKey = next?.key
    untrack(() => {
      if (next) ctx.tabs.close(next.key)
      void askUnlistedTabs()
    })
  })

  // OpenCode forgets a session's side tabs soon after its tab closes, however it closes, so loom keeps a copy of its
  // own for each open session and saves it when the tab goes, to put them back when the session's tab opens again.
  const sidePanelsOf = (session: SessionRef): SidePanels => {
    const ids = ctx.layout.stored(session)
    const selected = ids.find((id) => ctx.layout.state(`${ctx.id}:${id}`, session) === "visible")
    return selected ? { ids, selected } : { ids }
  }
  const sidePanels = new Map<string, SidePanels>()
  // A closing tab loses its side region a moment before it leaves the list, which reads as nothing on screen; that
  // change waits to see whether the tab is still open.
  const SIDE_CLOSE_SETTLE_MS = 500
  createEffect(() => {
    const current = new Map(sessionTabs().map((tab) => [tab.id, { ref: tab.ref, panels: sidePanelsOf(tab.ref) }]))
    untrack(() => {
      for (const [id, { ref, panels }] of current) {
        const before = sidePanels.get(id)
        if (!before?.selected || panels.selected || !panels.ids.includes(before.selected)) {
          sidePanels.set(id, panels)
          continue
        }
        setTimeout(() => {
          if (sessionTabs().some((tab) => tab.id === id)) sidePanels.set(id, sidePanelsOf(ref))
        }, SIDE_CLOSE_SETTLE_MS)
      }
      const gone = [...sidePanels].filter(([id]) => !current.has(id))
      if (gone.length === 0) return
      for (const [id] of gone) sidePanels.delete(id)
      const saved = gone.filter(([, panels]) => panels.ids.length > 0)
      if (saved.length === 0) return
      stores.closedPanels.update((draft) => {
        const ids = new Set(saved.map(([id]) => id))
        draft.list = draft.list.filter((item) => !ids.has(item.session))
        for (const [session, panels] of saved) draft.list.push({ session, ...panels, ids: [...panels.ids] })
        if (draft.list.length > MAX_SESSIONS) draft.list.splice(0, draft.list.length - MAX_SESSIONS)
        return undefined
      })
    })
  })
  createEffect(() => {
    if (!ctx.layout.ready()) return
    const open = new Map(sessionTabs().map((tab) => [tab.id, tab.ref]))
    const due = stores.closedPanels.value.list.filter((item) => open.has(item.session))
    if (due.length === 0) return
    untrack(() => {
      for (const item of due) {
        const session = open.get(item.session)
        if (!session) continue
        for (const id of item.ids) ctx.layout.open(`${ctx.id}:${id}`, session, { tab: "append" })
        if (item.selected) ctx.layout.open(`${ctx.id}:${item.selected}`, session, { tab: "select", background: true })
      }
      stores.closedPanels.update((draft) => {
        draft.list = draft.list.filter((item) => !open.has(item.session))
        return undefined
      })
    })
  })

  const stripSessions = (kind: StripKind) => allActiveSessions().filter((session) => stripKindOf(session) === kind)
  // One entry per open or draft PR, at the first folder that has its branch checked out.
  const stripPrs = createMemo(() => {
    const seen = new Set<string>()
    const list: { directory: string; pr: BranchPullRequest }[] = []
    for (const directory of gitDirectories()) {
      const pr = branchPr(directory)
      if (!pr || pr.state === "merged" || seen.has(`${pr.repo}#${pr.number}`)) continue
      seen.add(`${pr.repo}#${pr.number}`)
      list.push({ directory, pr })
    }
    return list
  })
  createEffect(() => {
    const kind = stripFilter()
    if (kind && stripSessions(kind).length === 0) setStripFilter(undefined)
  })

  // Spinners start at different moments; anchoring each animation to the timeline origin keeps them turning in step
  // at any duration, including the reduced-motion one. The animation only exists once the element is attached.
  const syncSpin = (element: HTMLElement) => {
    requestAnimationFrame(() => {
      for (const animation of element.getAnimations()) animation.startTime = 0
    })
  }
  const tabStats = () => ({
    loaded: sessionTabs().length,
    limit: OPEN_SESSION_LIMIT,
    drafts: drafts.size,
    unknown: sessionTabs().filter((tab) => !cleared().has(tab.id) && !drafts.has(tab.id)).length,
  })
  return { markArchived, stripPrs, stripSessions, syncSpin, tabStats }
}
