// The OpenCode server as the plugin's window code sees it (`ServerRef`: its client and its live data), answering from
// the fixture's projects and sessions. Only the calls the plugin makes are implemented; anything else it reaches for
// is reported in the console as missing, so a gap shows up while writing a test instead of failing silently.
import { createSignal } from "solid-js"
import type { Fixture, FixtureSession } from "../server/fixture"
import { createRpc } from "./rpc"

export const SERVER_ID = "sidecar"

export type SessionInfo = {
  id: string
  title: string
  projectID: string
  parentID?: string
  location: { directory: string }
  time: { created: number; updated: number; idle?: number; busy?: number; viewed?: number; archived?: number }
}

/** Wraps a stand-in so reading a member it lacks logs the path, instead of failing later with a vague error. */
export function reported<T extends object>(target: T, path: string): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      const value = Reflect.get(object, key, receiver) as unknown
      if (value === undefined && typeof key === "string" && !(key in object) && key !== "then" && key !== "toJSON")
        console.warn(`[host] missing ${path}.${key}`)
      return value
    },
  })
}

type Handler = (event: { type: string; created: number; data: Record<string, unknown> }) => void

export function createServer(fixture: Fixture) {
  const info = (session: FixtureSession): SessionInfo => {
    const at = fixture.builtAt - session.minutesAgo * 60_000
    return {
      id: session.id,
      title: session.title,
      projectID: session.projectID,
      location: { directory: session.directory },
      time: { created: at - 60 * 60_000, updated: at, idle: at, viewed: at },
    }
  }
  const [sessions, setSessions] = createSignal(fixture.sessions.map(info))
  const [active, setActive] = createSignal<string[]>([])
  const moves: string[] = []
  const find = (id: string) => sessions().find((session) => session.id === id)
  const handlers = new Map<string, Set<Handler>>()
  const emit = (type: string, data: Record<string, unknown>) => {
    for (const handler of handlers.get(type) ?? []) handler({ type, data, created: Date.now() })
  }
  const unsupported = (name: string) => async () => Promise.reject(new Error(`${name} isn't part of the stand-in host`))
  const done = async () => {}

  const client = reported(
    {
      project: reported(
        {
          list: async () =>
            fixture.projects.map((project) => ({
              id: project.id,
              name: project.name,
              canonical: project.canonical,
              time: { created: fixture.builtAt - 86_400_000, updated: fixture.builtAt },
            })),
        },
        "client.project",
      ),
      worktree: reported(
        {
          list: async ({ projectID }: { projectID: string }) => {
            const project = fixture.projects.find((item) => item.id === projectID)
            if (!project) return []
            return [
              { directory: project.canonical },
              ...project.worktrees.map((directory) => ({ directory, strategy: "git" })),
            ]
          },
          refresh: done,
          create: async ({ projectID, from, branch }: { projectID: string; from: string; branch: string }) => {
            const project = fixture.projects.find((p) => p.id === projectID)
            if (!project || branch !== "HEAD" || !project.worktrees.includes(from)) throw new Error("Unexpected source")
            moves.push(`create:${from}:${branch}`)
            return { directory: `${from}-new` }
          },
          remove: unsupported("worktree.remove"),
        },
        "client.worktree",
      ),
      session: reported(
        {
          list: async () => ({
            data: [...sessions()]
              .filter((session) => !session.time.archived)
              .sort((a, b) => b.time.updated - a.time.updated),
            cursor: { next: null },
          }),
          get: async ({ sessionID }: { sessionID: string }) => {
            const found = find(sessionID)
            if (!found) throw new Error(`No session ${sessionID}`)
            return found
          },
          view: done,
          update: async ({ sessionID, ...patch }: { sessionID: string; title?: string }) => {
            setSessions((list) => list.map((item) => (item.id === sessionID ? { ...item, ...patch } : item)))
            emit("session.updated", { sessionID })
            return find(sessionID)
          },
          create: async ({ location }: { location?: { directory?: string } } = {}) => {
            const directory = location?.directory ?? fixture.folders.web
            const project = fixture.projects.find(
              (item) => item.canonical === directory || item.worktrees.includes(directory),
            )
            const now = Date.now()
            const created: SessionInfo = {
              id: `ses_new_${now}`,
              title: "",
              projectID: project?.id ?? "global",
              location: { directory },
              time: { created: now, updated: now },
            }
            setSessions((list) => [created, ...list])
            emit("session.created", { sessionID: created.id, location: created.location })
            return created
          },
          move: async ({ sessionID, directory }: { sessionID: string; directory: string }) => {
            moves.push(`move:${sessionID}:${directory}`)
            setSessions((list) => list.map((s) => (s.id === sessionID ? { ...s, location: { directory } } : s)))
            emit("session.updated", { sessionID })
          },
          fork: unsupported("session.fork"),
          diff: async () => [],
        },
        "client.session",
      ),
      rpc: (definition: { id: string }) => createRpc(definition),
    },
    "client",
  )

  const none = () => []
  const data = reported(
    {
      on: (type: string, handler: Handler) => {
        let set = handlers.get(type)
        if (!set) handlers.set(type, (set = new Set()))
        set.add(handler)
        return () => void set.delete(handler)
      },
      project: reported({ sync: done }, "data.project"),
      session: reported(
        {
          get: (id: string) => find(id),
          root: (id: string) => id,
          active,
          form: reported({ sessions: none, sync: done }, "data.session.form"),
          permission: reported({ sessions: none, list: none, sync: done }, "data.session.permission"),
          pending: reported({ list: none }, "data.session.pending"),
          message: reported({ sync: done, list: none }, "data.session.message"),
        },
        "data.session",
      ),
      location: reported(
        {
          default: () => ({ directory: fixture.folders.web }),
          directory: () => fixture.folders.web,
          vcs: reported({ sync: done, info: () => undefined }, "data.location.vcs"),
          provider: reported({ sync: done, list: none }, "data.location.provider"),
          model: reported({ sync: done, list: none }, "data.location.model"),
          integration: reported({ sync: done, list: none }, "data.location.integration"),
        },
        "data.location",
      ),
    },
    "data",
  )

  const ref = {
    id: SERVER_ID,
    name: "Local",
    url: location.origin,
    client,
    data,
    local: true,
    builtin: true,
    compatible: true,
    connected: true,
  }
  return { ref, sessions, find, emit, setActive, moves }
}

export type StandInServer = ReturnType<typeof createServer>
