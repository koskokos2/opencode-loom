import type { ServerRef } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import type { Lane, Scheduler } from "../../requests"
import { loomRpc } from "../../rpc-client"
import { GIT_STATE_BATCH_SIZE, GIT_STATUS_PRIORITY, type GitCheck, type GitState } from "../../rpc/git-types"
import { GIT_DEBOUNCE_MS, GIT_FETCH_TICK_MS, GIT_FOLDER_PRIORITY, type GitFolderActivity } from "../git-activity"
import { retryDelay, SERVER } from "../plugin-context"
import type { GuiContext, GuiStores } from "../plugin-context"
import { loadedSession } from "../session-info"
import type { ProjectRow, SessionRow } from "../session-types"
import type { createActivity } from "../sidebar/activity"
import type { createBaseState } from "./base-state"
import { folderBatches } from "./folder-batches"

const GIT_RECENT_ACTIVITY_MS = 24 * 60 * 60_000

const GIT_RECENT_FOLDER_LIMIT = 10

const GIT_FULL_REFRESH_MS = 60_000

const GIT_REFRESH_MS = 10_000

const GIT_ACTIVE_REFRESH_MS = 20_000

const GIT_TICK_MS = 1_000

export type GitStateDeps = {
  baseHints: ReturnType<typeof createBaseState>["baseHints"]
  busyRoots: ReturnType<typeof createActivity>["busyRoots"]
  ctx: GuiContext
  isDisposed: () => boolean
  projects: Accessor<ProjectRow[]>
  requests: Scheduler
  saveSnapshot: () => void
  server: () => ServerRef | undefined
  sessions: Accessor<SessionRow[] | undefined>
  sessionsById: Accessor<Map<string, SessionRow>>
  snapshot: GuiStores["snapshot"]["value"]
  stores: GuiStores
}

export function createGitState(deps: GitStateDeps) {
  const {
    baseHints,
    busyRoots,
    ctx,
    isDisposed,
    projects,
    requests,
    saveSnapshot,
    server,
    sessions,
    sessionsById,
    snapshot,
    stores,
  } = deps

  const [gitStates, setGitStates] = createSignal<Partial<Record<string, GitState>>>(
    Object.fromEntries(snapshot.git.map((state) => [state.directory, { ...state }])),
  )
  const [gitChecks, setGitChecks] = createStore<Record<string, GitCheck | undefined>>({})
  const gitDirectories = createMemo(() => {
    const hidden = new Set(stores.folders.value.hidden)
    return [
      ...new Set([
        ...projects().flatMap((project) => project.directories),
        ...(sessions() ?? []).map((session) => session.directory),
      ]),
    ]
      .filter((directory) => !hidden.has(directory))
      .sort()
  })
  const visibleGitDirectories = createMemo(() => new Set(gitDirectories()))
  const currentGitDirectory = () => {
    const current = ctx.sessions.current()
    if (current?.server.id === SERVER && visibleGitDirectories().has(current.directory)) return current.directory
  }
  const gitActivity = () => {
    const visible = visibleGitDirectories()
    const current = currentGitDirectory()
    const activity = new Map<string, GitFolderActivity>()
    if (current) activity.set(current, "current")
    const recent = new Map<string, number>()
    const since = Date.now() - GIT_RECENT_ACTIVITY_MS
    const data = server()?.data
    for (const id of busyRoots()) {
      const directory = sessionsById().get(id)?.directory ?? loadedSession(data, id)?.location.directory
      if (directory && directory !== current && visible.has(directory)) {
        activity.set(directory, "running")
      }
    }
    for (const row of sessions() ?? []) {
      if (activity.has(row.directory) || !visible.has(row.directory)) continue
      const at = Math.max(row.busy ?? 0, row.idle ?? 0)
      if (at >= since) recent.set(row.directory, Math.max(at, recent.get(row.directory) ?? 0))
    }
    const lastWorked = [...recent].sort((a, b) => b[1] - a[1]).slice(0, GIT_RECENT_FOLDER_LIMIT)
    for (const [directory] of lastWorked) activity.set(directory, "recent")
    return activity
  }
  const gitCheckFailed = (directory: string) => !!gitChecks[directory] && !gitStates()[directory]
  const gitRefreshInterval = (directory: string, activity: GitFolderActivity) => {
    if (activity === "idle" || gitCheckFailed(directory)) return GIT_FULL_REFRESH_MS
    return activity === "current" ? GIT_REFRESH_MS : GIT_ACTIVE_REFRESH_MS
  }
  const gitChecked = new Map<string, number>()
  const gitPollAfter = new Map<string, number>()
  // Without saved states the first full check runs at once; with them it waits like any other, leaving the window's
  // few connections to the server to OpenCode's own startup requests. Until one succeeds, a failed check retries
  // with backoff.
  const gitCached = snapshot.git.length > 0
  let gitLoaded = false
  let gitFullRunning = false
  let gitSweepAgain = false
  let lastFullGit = 0
  let gitRetry = 0
  let gitTimer: ReturnType<typeof setTimeout> | undefined
  // Checks overlap (a single folder's after a git action, a slow full one), so each folder keeps the result of the
  // check that started last; one that started earlier would bring back the state from before the action.
  let gitSeq = 0
  const nextGitSeq = () => ++gitSeq
  const gitShownSeq = new Map<string, number>()
  const applyGit = (seq: number, directories: string[], states: GitState[], checks: GitCheck[] = []) => {
    const visible = visibleGitDirectories()
    const pending = directories.filter((directory) => visible.has(directory) && (gitShownSeq.get(directory) ?? 0) < seq)
    if (pending.length === 0) return
    const next = { ...gitStates() }
    const fresh = new Map(states.map((state) => [state.directory, state]))
    const reports = new Map(checks.map((check) => [check.directory, check]))
    const checked = Date.now()
    for (const directory of pending) {
      gitChecked.set(directory, checked)
      gitPollAfter.delete(directory)
      gitShownSeq.set(directory, seq)
      const state = fresh.get(directory)
      if (state) next[directory] = state
      else delete next[directory]
    }
    setGitStates(next)
    setGitChecks((previous) => {
      const updated: Record<string, GitCheck> = {}
      for (const directory of pending) {
        const report = reports.get(directory)
        if (report && (previous[directory]?.checkedAt ?? 0) <= report.checkedAt) updated[directory] = report
      }
      return updated
    })
    saveSnapshot()
  }
  const readGitBatches = async (
    ref: NonNullable<ReturnType<typeof server>>,
    directories: string[],
    options: {
      fresh?: boolean
      urgent?: boolean
      refreshWatcher?: boolean
      onChecked?: (directory: string) => void
    } = {},
  ) => {
    const active = () => !isDisposed() && server()?.client === ref.client
    const activity = gitActivity()
    const priority = (directory: string) => GIT_FOLDER_PRIORITY[activity.get(directory) ?? "idle"]
    const ordered = [...new Set(directories)].sort((a, b) => priority(b) - priority(a))
    let succeeded = false
    for (let offset = 0; offset < ordered.length && active(); offset += GIT_STATE_BATCH_SIZE) {
      const batch = ordered
        .slice(offset, offset + GIT_STATE_BATCH_SIZE)
        .filter((directory) => visibleGitDirectories().has(directory))
      if (batch.length === 0) continue
      const seq = nextGitSeq()
      const requestID = crypto.randomUUID()
      const rpc = loomRpc(ref.client)
      const unsubscribe = rpc.events.on("gitStateChecked", (event) => {
        const result = event.data
        if (result.requestID === requestID && active()) {
          applyGit(seq, [result.directory], result.state ? [result.state] : [], result.check ? [result.check] : [])
          options.onChecked?.(result.directory)
        }
      })
      try {
        const lane: Lane = options.urgent || options.fresh ? "interactive" : "background"
        const { states, checks } = (await requests.schedule(
          lane,
          () =>
            rpc.gitState(
              {
                directories: batch,
                bases: baseHints(batch),
                priorities: Object.fromEntries(
                  batch.map((directory) => {
                    const own = priority(directory)
                    const floor = options.urgent ? GIT_STATUS_PRIORITY.refresh : GIT_STATUS_PRIORITY.idle
                    return [directory, own > floor ? own : floor] as const
                  }),
                ),
                requestID,
                ...(options.fresh ? { fresh: true } : {}),
                ...(options.refreshWatcher ? { refreshWatcher: true } : {}),
              },
              { signal: ctx.signal },
            ),
          { label: "gitState", signal: ctx.signal },
        )) as { states: GitState[]; checks?: GitCheck[] }
        if (active()) applyGit(seq, batch, states, checks)
        succeeded = true
      } catch {
        // A failed batch must not prevent checking the rest of the folders.
      } finally {
        unsubscribe()
        for (const directory of batch) options.onChecked?.(directory)
      }
    }
    return succeeded
  }
  const loadGit = async (sweep = false) => {
    const ref = server()
    if (!ref || isDisposed() || document.hidden) return
    if (gitFullRunning) {
      gitSweepAgain = true
      return
    }
    const activity = gitActivity()
    const directories = gitDirectories().filter(
      (directory) => !gitChecked.has(directory) || (sweep && !activity.has(directory)),
    )
    if (sweep || lastFullGit === 0) lastFullGit = Date.now()
    if (directories.length === 0) return
    gitFullRunning = true
    try {
      const succeeded = await readGitBatches(ref, directories)
      if (isDisposed() || server()?.client !== ref.client) return
      if (succeeded) {
        gitLoaded = true
      } else if (!gitLoaded && !gitSweepAgain) {
        clearTimeout(gitTimer)
        gitTimer = setTimeout(() => void loadGit(), retryDelay(gitRetry++))
      }
    } finally {
      gitFullRunning = false
      if (gitSweepAgain && !isDisposed()) {
        gitSweepAgain = false
        scheduleGit()
      }
    }
  }
  const scheduleGit = () => {
    clearTimeout(gitTimer)
    gitTimer = setTimeout(() => void loadGit(), gitLoaded || gitFullRunning || gitCached ? GIT_DEBOUNCE_MS : 0)
  }
  // A folder's status can take seconds in a large repo, so a burst of actions on it runs one check at a time plus a
  // single follow-up that starts after the last of them.
  const gitRefreshing = new Set<string>()
  const gitRefreshAgain = new Set<string>()
  /** Rechecks just these folders, right away, after a git action changed them. */
  const refreshGitFor = async (directories: string[]) => {
    const ref = server()
    if (!ref || isDisposed()) return
    const visible = visibleGitDirectories()
    const wanted: string[] = []
    for (const directory of new Set(directories)) {
      if (!visible.has(directory)) continue
      if (gitRefreshing.has(directory)) gitRefreshAgain.add(directory)
      else wanted.push(directory)
    }
    if (wanted.length === 0) return
    for (const directory of wanted) gitRefreshing.add(directory)
    try {
      await readGitBatches(ref, wanted, { fresh: true })
    } finally {
      for (const directory of wanted) gitRefreshing.delete(directory)
      const again = wanted.filter((directory) => gitRefreshAgain.delete(directory))
      if (again.length > 0) void refreshGitFor(again)
    }
  }
  // Remote refs are shared by a repository's worktrees, so a pull or fetch can move all of their counts.
  const withSiblingWorktrees = (directories: string[]) =>
    directories.flatMap(
      (directory) => projects().find((project) => project.directories.includes(directory))?.directories ?? [directory],
    )
  const gitPolling = new Set<string>()
  const pollActiveGit = (ref: NonNullable<ReturnType<typeof server>>, now: number) => {
    const due = new Set<string>()
    for (const [directory, activity] of gitActivity()) {
      const checked = gitChecked.get(directory)
      const interval = gitRefreshInterval(directory, activity)
      const nextCheck = Math.max((checked ?? 0) + interval, gitPollAfter.get(directory) ?? 0)
      if (gitPolling.has(directory) || now < nextCheck) continue
      gitPolling.add(directory)
      gitPollAfter.set(directory, now + interval)
      due.add(directory)
    }
    if (due.size === 0) return
    const release = (directory: string) => {
      if (due.delete(directory)) gitPolling.delete(directory)
    }
    void readGitBatches(ref, [...due], { onChecked: release }).finally(() => due.forEach(release))
  }
  const gitInterval = setInterval(() => {
    const ref = server()
    if (document.hidden || !ref) return
    const now = Date.now()
    pollActiveGit(ref, now)
    if (!gitFullRunning && now - lastFullGit >= GIT_FULL_REFRESH_MS) {
      clearTimeout(gitTimer)
      void loadGit(true)
    }
  }, GIT_TICK_MS)
  const refreshCurrentGit = () => {
    const ref = server()
    const directory = currentGitDirectory()
    if (ref && directory && !document.hidden) void readGitBatches(ref, [directory], { urgent: true })
  }

  // Asks the server to fetch, while this window is focused; the server decides which repos are due, so frequent
  // asks from several windows still fetch each repo at most once per period. It answers at once and reports each
  // repository that fetched with a `fetched` event (see below).
  const fetchRemotes = async () => {
    const ref = server()
    const directories = gitDirectories()
    const minutes = stores.fetch.value.minutes
    if (!ref || minutes <= 0 || directories.length === 0 || document.hidden || !document.hasFocus()) return
    try {
      const rpc = loomRpc(ref.client)
      for (const batch of folderBatches(directories)) {
        const { fetched } = (await requests.schedule(
          "maintenance",
          () => rpc.gitFetch({ directories: batch, periodMs: minutes * 60_000 }),
          { label: "gitFetch" },
        )) as { fetched: string[] }
        if (fetched.length > 0) void refreshGitFor(withSiblingWorktrees(fetched))
      }
    } catch {
      // The server part may still be loading; the next tick retries.
    }
  }
  const fetchInterval = setInterval(() => void fetchRemotes(), GIT_FETCH_TICK_MS)
  const onFocus = () => {
    refreshCurrentGit()
    void fetchRemotes()
  }
  window.addEventListener("focus", onFocus)
  onCleanup(() => {
    clearInterval(fetchInterval)
    window.removeEventListener("focus", onFocus)
  })
  const onVisible = () => {
    if (document.hidden) return
    refreshCurrentGit()
    if (!gitLoaded) scheduleGit()
  }
  document.addEventListener("visibilitychange", onVisible)
  onCleanup(() => {
    clearTimeout(gitTimer)
    clearInterval(gitInterval)
    document.removeEventListener("visibilitychange", onVisible)
  })
  createEffect(on(currentGitDirectory, refreshCurrentGit))
  createKeyed(
    () => gitDirectories().join("\n"),
    () => {
      const visible = visibleGitDirectories()
      const states = gitStates()
      const retained = Object.entries(states).filter(([directory]) => visible.has(directory))
      if (retained.length < Object.keys(states).length) {
        setGitStates(Object.fromEntries(retained))
        saveSnapshot()
      }
      for (const directory of gitChecked.keys()) {
        if (visible.has(directory)) continue
        gitChecked.delete(directory)
        gitShownSeq.delete(directory)
        setGitChecks(directory, undefined)
      }
      for (const directory of gitPollAfter.keys()) {
        if (!visible.has(directory)) gitPollAfter.delete(directory)
      }
      scheduleGit()
    },
  )
  createKeyed(
    () => server()?.data,
    (data) => {
      scheduleGit()
      // Session activity rechecks just the session's folder; a folder not listed yet waits for the full check.
      const sessionChanged = (sessionID: string) => {
        const directory = sessionsById().get(sessionID)?.directory ?? loadedSession(data, sessionID)?.location.directory
        if (directory) void refreshGitFor([directory])
        else scheduleGit()
      }
      onCleanup(
        data.on("session.step.ended", (event) => {
          // A step that reports its touched files and touched none (a plain reply) can't have moved the counts.
          if (event.data.files?.length === 0) return
          sessionChanged(event.data.sessionID)
        }),
      )
      onCleanup(data.on("session.shell.ended", (event) => sessionChanged(event.data.sessionID)))
      // The end of a run catches anything a step didn't report.
      onCleanup(data.on("session.idle", (event) => sessionChanged(event.data.sessionID)))
      onCleanup(
        data.on("vcs.branch.updated", (event) => {
          const directory = event.location?.directory
          if (directory) void refreshGitFor([directory])
          else scheduleGit()
        }),
      )
    },
  )
  let fetchedAt = 0
  // Git actions from any window report their folder.
  createEffect(() => {
    const ref = server()
    if (!ref) return
    const rpc = loomRpc(ref.client)
    onCleanup(rpc.events.on("changed", (event) => void refreshGitFor([event.data.directory])))
    // A fetch moves remote refs, which every worktree of the repository shares.
    onCleanup(
      rpc.events.on("fetched", (event) => {
        fetchedAt = Date.now()
        void refreshGitFor(withSiblingWorktrees(event.data.directories))
      }),
    )
  })
  return {
    applyGit,
    lastFetch: () => fetchedAt,
    gitActivity,
    gitCheckFailed,
    gitChecks,
    gitDirectories,
    gitRefreshInterval,
    gitStates,
    nextGitSeq,
    readGitBatches,
    refreshGitFor,
    withSiblingWorktrees,
  }
}
