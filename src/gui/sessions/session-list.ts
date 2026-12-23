import type { OpenCodeClient } from "@opencode/client"
import type { ServerRef } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import type { Setter } from "solid-js"
import { createMemo, createSignal, onCleanup } from "solid-js"
import { createScheduler } from "../../requests"
import type { createGitState } from "../git/git-state"
import { basename } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { createBranchPrs } from "../prs/branch-prs"
import {
  MAX_SESSIONS,
  PAGE_SIZE,
  type ProjectInfo,
  type ProjectRow,
  type SessionInfo,
  type SessionRow,
} from "../session-types"
import type { createGrouping } from "../sidebar/grouping"

const SNAPSHOT_SESSIONS = 200

const SNAPSHOT_DELAY_MS = 5_000

const REFRESH_DEBOUNCE_MS = 300

// Events that add, remove or move sessions in the list.
const SESSION_LIST_EVENTS = [
  "session.created",
  "session.deleted",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "session.forked",
] as const

const PROJECT_EVENTS = ["project.updated", "worktree.updated"] as const

// Events that change one listed session in place.
const SESSION_ROW_EVENTS = [
  "session.renamed",
  "session.execution.started",
  "session.idle",
  "session.viewed",
  "session.execution.succeeded",
] as const

export type SessionListDeps = {
  branchPrs: ReturnType<typeof createBranchPrs>["branchPrs"]
  ctx: GuiContext
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  pruneFolderGroups: ReturnType<typeof createGrouping>["pruneFolderGroups"]
  server: () => ServerRef | undefined
  setError: Setter<unknown>
  stores: GuiStores
}

export function createSessionList(deps: SessionListDeps) {
  const { branchPrs, ctx, gitStates, pruneFolderGroups, server, setError, stores } = deps
  // Until the server's list arrives, the sidebar draws the one saved at the end of the last load.
  const snapshot = stores.snapshot.value
  const [sessions, setSessions] = createSignal<SessionRow[] | undefined>(
    snapshot.sessions.length > 0
      ? snapshot.sessions.map((row) => ({
          id: row.id,
          title: row.title,
          projectID: row.projectID,
          directory: row.directory,
          updated: row.updated,
          idle: row.idle,
          viewed: row.viewed,
          busy: row.busy,
          empty: row.empty,
          model: row.providerID && row.modelID ? { providerID: row.providerID, modelID: row.modelID } : undefined,
        }))
      : undefined,
  )
  // False while the rows are the saved ones, which may be out of date.
  const [sessionsLive, setSessionsLive] = createSignal(false)
  const sessionsById = createMemo(() => new Map((sessions() ?? []).map((row) => [row.id, row])))
  const [projects, setProjects] = createSignal<ProjectRow[]>(
    snapshot.projects.map((project) => ({ ...project, directories: [...project.directories] })),
  )
  let savedSnapshot = JSON.stringify(snapshot)
  let snapshotTimer: ReturnType<typeof setTimeout> | undefined
  // Requests still in flight at cleanup must not start timers that nothing clears any more.
  let disposed = false
  const isDisposed = () => disposed
  onCleanup(() => {
    disposed = true
    clearTimeout(snapshotTimer)
  })
  // Loom's automatic reads share these slots, so the window's connections to the server always have room for the
  // app's own requests and your actions, which bypass it.
  const requests = createScheduler()
  onCleanup(() => requests.dispose())
  // Saved rows stay as they are until the live list has replaced them. Saves at most once per SNAPSHOT_DELAY_MS
  // with whatever is current then, so steady refreshes during a long run can't keep postponing it.
  const saveSnapshot = () => {
    if (isDisposed() || !sessionsLive() || snapshotTimer) return
    snapshotTimer = setTimeout(() => {
      snapshotTimer = undefined
      const next = {
        sessions: (sessions() ?? []).slice(0, SNAPSHOT_SESSIONS).map((row) => ({
          id: row.id,
          title: row.title,
          projectID: row.projectID,
          directory: row.directory,
          updated: row.updated,
          empty: row.empty,
          ...(row.idle !== undefined ? { idle: row.idle } : {}),
          ...(row.viewed !== undefined ? { viewed: row.viewed } : {}),
          ...(row.busy !== undefined ? { busy: row.busy } : {}),
          ...(row.model ? { providerID: row.model.providerID, modelID: row.model.modelID } : {}),
        })),
        projects: projects(),
        git: Object.values(gitStates()).filter((state) => state !== undefined),
        prs: Object.entries(branchPrs()).flatMap(([directory, pr]) => (pr ? [{ directory, ...pr }] : [])),
      }
      const text = JSON.stringify(next)
      if (text === savedSnapshot) return
      savedSnapshot = text
      stores.snapshot.set(next)
    }, SNAPSHOT_DELAY_MS)
  }

  // Every project the server knows, including the ones the sidebar leaves out, so their sessions don't look new.
  let knownProjectIds: Set<string> | undefined
  const listProjects = async (client: OpenCodeClient) => {
    const list = await client.project.list()
    knownProjectIds = new Set(list.map((project) => project.id))
    return list.filter((project) => project.id !== "global" && !project.time.archived)
  }
  const projectRow = (project: ProjectInfo, directories: string[] = []): ProjectRow => ({
    id: project.id,
    name: project.name || basename(project.canonical),
    canonical: project.canonical,
    active: project.time.active,
    // The worktree list can include the main checkout, which is the project's own folder.
    directories: [...new Set([project.canonical, ...directories])],
  })
  // Only worktrees with a strategy can be removed; the others in the list are folders OpenCode searches for checkouts.
  const withWorktrees = async (client: OpenCodeClient, list: ProjectInfo[]) => {
    const removable: string[] = []
    // False when a project's worktrees couldn't be listed, so its row may be missing folders that still exist.
    let complete = true
    const rows = await Promise.all(
      list.map(async (project) => {
        const worktrees = await client.worktree.list({ projectID: project.id }).catch(() => {
          complete = false
          return []
        })
        for (const worktree of worktrees) {
          if (worktree.strategy && worktree.directory !== project.canonical) removable.push(worktree.directory)
        }
        return projectRow(
          project,
          worktrees.map((worktree) => worktree.directory),
        )
      }),
    )
    return { rows, removable, complete }
  }
  const [removableWorktrees, setRemovableWorktrees] = createSignal<ReadonlySet<string>>(new Set())
  // The worktree list only holds what OpenCode created or last discovered, so worktrees added with git elsewhere
  // stay hidden until a refresh; one that finds changes sends `worktree.updated`, which reloads the projects.
  let worktreesRefreshing = false
  const refreshWorktrees = () => {
    const ref = server()
    if (!ref || worktreesRefreshing) return
    worktreesRefreshing = true
    void Promise.all(
      projects().map((project) =>
        requests
          .schedule("maintenance", () => ref.client.worktree.refresh({ projectID: project.id }), {
            label: "worktree.refresh",
          })
          .catch(() => {}),
      ),
    ).finally(() => (worktreesRefreshing = false))
  }

  const sessionRow = (info: SessionInfo): SessionRow => ({
    id: info.id,
    title: info.title || ctx.t("untitled"),
    projectID: info.projectID,
    directory: info.location.directory,
    // time.updated also moves on renames, reads and moves, so it doesn't say when the session last worked.
    updated: Math.max(info.time.busy ?? 0, info.time.idle ?? 0) || info.time.created,
    idle: info.time.idle,
    viewed: info.time.viewed,
    busy: info.time.busy,
    empty: !info.title && info.time.idle === undefined && info.time.busy === undefined,
    model: info.model ? { providerID: info.model.providerID, modelID: info.model.id } : undefined,
  })

  // Full loads and single-row reloads overlap, so each row keeps whichever read started last; a full load that
  // started before a row's reload would otherwise bring back the row from before the change.
  let rowSeq = 0
  const rowShownSeq = new Map<string, number>()
  let generation = 0
  /** Reloads the session list; `withProjects` also reloads projects and each one's worktree list. */
  const load = async (withProjects: boolean) => {
    const ref = server()
    if (!ref) return
    const current = ++generation
    const seq = ++rowSeq
    try {
      const projectList = withProjects ? listProjects(ref.client) : undefined
      const projectRows = projectList?.then((list) => withWorktrees(ref.client, list))
      projectRows?.catch(() => undefined)
      // With nothing drawn yet, the first page shows at once, with folders from the project list; worktrees and
      // older pages follow.
      let drawFirstPage = sessions() === undefined
      const rows: SessionRow[] = []
      let cursor: string | undefined
      do {
        const page = await ref.client.session.list(
          cursor
            ? { cursor, limit: PAGE_SIZE }
            : {
                limit: PAGE_SIZE,
                order: "desc",
                parentID: null,
                archived: false,
              },
        )
        for (const info of page.data) {
          if (info.parentID || info.time.archived) continue
          rows.push(sessionRow(info))
        }
        cursor = page.cursor.next ?? undefined
        if (drawFirstPage) {
          drawFirstPage = false
          const list = await projectList
          if (current !== generation) return
          if (list) setProjects(list.map((project) => projectRow(project)))
          setSessions([...rows])
          setError(undefined)
        }
      } while (cursor && rows.length < MAX_SESSIONS)
      const loadedProjects = await projectRows
      if (current !== generation) return
      if (loadedProjects) {
        setProjects(loadedProjects.rows)
        setRemovableWorktrees(new Set(loadedProjects.removable))
      }
      const shown = sessionsById()
      setSessions(
        rows.map((row) => {
          if ((rowShownSeq.get(row.id) ?? 0) > seq) return shown.get(row.id) ?? row
          rowShownSeq.set(row.id, seq)
          return row
        }),
      )
      setSessionsLive(true)
      setError(undefined)
      // Only a complete list of projects can tell that a folder is gone.
      if (!loadedProjects?.complete) void pruneFolderGroups(async () => true)
      else {
        const hasOlder = (directory: string) =>
          requests
            .schedule(
              "maintenance",
              () => ref.client.session.list({ directory, parentID: null, archived: false, limit: 1 }),
              { label: "session.list" },
            )
            .then(
              (page) => page.data.length > 0,
              () => true,
            )
        void pruneFolderGroups(cursor ? hasOlder : undefined)
      }
      saveSnapshot()
      // A session in a project not listed yet means the projects changed without word of it.
      const known = knownProjectIds
      if (!withProjects && known && rows.some((row) => !known.has(row.projectID))) scheduleLoad(true)
    } catch (cause) {
      if (current === generation) setError(cause)
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingProjects = false
  const scheduleLoad = (withProjects: boolean) => {
    pendingProjects ||= withProjects
    clearTimeout(timer)
    timer = setTimeout(() => {
      const reloadProjects = pendingProjects
      pendingProjects = false
      void load(reloadProjects)
    }, REFRESH_DEBOUNCE_MS)
  }
  onCleanup(() => clearTimeout(timer))

  // Runs starting and ending, reads and renames change one listed row, so only that row is read again.
  const pendingRows = new Set<string>()
  let rowTimer: ReturnType<typeof setTimeout> | undefined
  const reloadRows = async () => {
    const ref = server()
    const ids = [...pendingRows]
    pendingRows.clear()
    if (!ref) return
    await Promise.all(
      ids.map(async (id) => {
        const seq = ++rowSeq
        const info = await ref.client.session.get({ sessionID: id }).catch(() => undefined)
        if (!info || isDisposed() || (rowShownSeq.get(id) ?? 0) > seq) return
        if (info.parentID || info.time.archived) return scheduleLoad(false)
        rowShownSeq.set(id, seq)
        const row = sessionRow(info)
        setSessions((rows) => rows?.map((item) => (item.id === id ? row : item)))
      }),
    )
    saveSnapshot()
  }
  const scheduleRow = (id: string) => {
    // Sessions not listed are subagents, archived or not loaded yet; the events that list them reload the list.
    if (!sessionsById().has(id)) return
    pendingRows.add(id)
    clearTimeout(rowTimer)
    rowTimer = setTimeout(() => void reloadRows(), REFRESH_DEBOUNCE_MS)
  }
  onCleanup(() => clearTimeout(rowTimer))

  createKeyed(
    () => server()?.data,
    (data) => {
      void load(true)
      void data.project.sync()
      for (const type of SESSION_LIST_EVENTS) onCleanup(data.on(type, () => scheduleLoad(false)))
      for (const type of PROJECT_EVENTS) onCleanup(data.on(type, () => scheduleLoad(true)))
      for (const type of SESSION_ROW_EVENTS)
        onCleanup(data.on(type, (event: { data: { sessionID: string } }) => scheduleRow(event.data.sessionID)))
    },
  )
  return {
    isDisposed,
    load,
    projects,
    refreshWorktrees,
    removableWorktrees,
    requests,
    saveSnapshot,
    scheduleLoad,
    scheduleRow,
    sessionRow,
    sessions,
    sessionsById,
    sessionsLive,
    snapshot,
  }
}
