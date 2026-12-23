import { expect, test } from "bun:test"
import type { SessionListDeps } from "../../src/gui/sessions/session-list"
import { createSessionList } from "../../src/gui/sessions/session-list"
import { createGrouping, type GroupingDeps } from "../support/seams"

type Query = { cursor?: string; directory?: string }

/** Loads the list of a server with this many sessions in the project's folder, and says which grouped folders remain.
 * `older` are the folders with sessions beyond those. */
async function grouped({ count = 1, older = [] as string[], offline = false, worktrees = true }) {
  const asked: string[] = []
  const store = { list: [{ id: "g", name: "g", color: "pink", created: 1, members: ["/app", "/old", "/gone"] }] }
  const row = (index: number) => ({
    id: `s${index}`,
    projectID: "p",
    location: { directory: "/app" },
    time: { created: 1 },
  })
  const client = {
    project: { list: async () => [{ id: "p", canonical: "/app", time: {} }] },
    worktree: { list: async () => (worktrees ? [] : Promise.reject(new Error("Offline"))) },
    session: {
      list: async ({ cursor, directory }: Query) => {
        if (directory) {
          asked.push(directory)
          if (offline) throw new Error("Offline")
          return { data: older.includes(directory) ? [row(0)] : [], cursor: {} }
        }
        const from = Number(cursor ?? 0)
        const data = Array.from({ length: Math.min(100, count - from) }, (_, index) => row(from + index))
        const next = from + 100 < count ? String(from + 100) : undefined
        return { data, cursor: { next } }
      },
    },
  }
  const stores = {
    snapshot: { value: { sessions: [], projects: [], git: [], prs: [] }, set() {} },
    folderGroups: { value: store, ready: () => true, set: (next: typeof store) => Object.assign(store, next) },
  }
  const list = createSessionList({
    branchPrs: () => ({}),
    ctx: { t: (key: string) => key },
    gitStates: () => ({}),
    pruneFolderGroups: (hasOlder: Parameters<typeof prune>[0]) => prune(hasOlder),
    server: () => ({ client }),
    setError() {},
    stores,
  } as unknown as SessionListDeps)
  const { pruneFolderGroups: prune } = createGrouping({
    projects: list.projects,
    sessions: list.sessions,
    stores,
  } as unknown as GroupingDeps)
  await list.load(true)
  await Bun.sleep(5)
  return { members: store.list.flatMap((group) => group.members), asked }
}

/** A window whose server lists these folders' sessions, with a group of `members`. */
function regrouping(members: string[]) {
  const group = { id: "g", name: "Tools", icon: "wrench", showName: true, color: "pink", created: 1, members }
  const store = { list: [group] }
  let folders: string[] = []
  const client = {
    project: { list: async () => [{ id: "p", canonical: "/app", time: {} }] },
    worktree: { list: async () => [] },
    session: {
      list: async () => ({
        data: folders.map((directory) => ({ id: directory, projectID: "p", location: { directory }, time: {} })),
        cursor: {},
      }),
    },
  }
  const stores = {
    snapshot: { value: { sessions: [], projects: [], git: [], prs: [] }, set() {} },
    folderGroups: { value: store, ready: () => true, set: (next: typeof store) => Object.assign(store, next) },
  }
  const list = createSessionList({
    branchPrs: () => ({}),
    ctx: { t: (key: string) => key },
    gitStates: () => ({}),
    pruneFolderGroups: (hasOlder: Parameters<typeof prune>[0]) => prune(hasOlder),
    server: () => ({ client }),
    setError() {},
    stores,
  } as unknown as SessionListDeps)
  const { pruneFolderGroups: prune } = createGrouping({
    projects: list.projects,
    sessions: list.sessions,
    stores,
  } as unknown as GroupingDeps)
  return {
    group,
    store,
    /** Reads the list again, with the projects when `all`. */
    load: async (listed: string[], all = false) => {
      folders = listed
      await list.load(all)
      await Bun.sleep(1)
    },
  }
}

test("a folder that's listed again goes back to its group, also when the group went with it", async () => {
  const alone = regrouping(["/one"])
  await alone.load(["/one"], true)
  await alone.load([], true)
  expect(alone.store.list).toEqual([])
  await alone.load(["/one"])
  expect(alone.store.list).toEqual([alone.group])

  const pair = regrouping(["/one", "/two"])
  for (const listed of [["/one", "/two"], ["/two"], []]) await pair.load(listed, true)
  expect(pair.store.list).toEqual([])
  await pair.load(["/one"])
  await pair.load(["/one", "/two"])
  expect(pair.store.list).toEqual([pair.group])
})

test("a folder that's listed again doesn't bring back a group that was ungrouped", async () => {
  const { store, load } = regrouping(["/app", "/one"])
  await load(["/one"], true)
  await load([], true)
  expect(store.list[0].members).toEqual(["/app"])
  store.list = []
  await load(["/one"])
  expect(store.list).toEqual([])
})

test("a folder that's gone leaves its group", async () => {
  expect(await grouped({})).toEqual({ members: ["/app"], asked: [] })
})

test("with more sessions than are loaded, a grouped folder stays while the server has a session in it", async () => {
  expect(await grouped({ count: 500, older: ["/old"] })).toEqual({
    members: ["/app", "/old"],
    asked: ["/old", "/gone"],
  })
  expect((await grouped({ count: 500, offline: true })).members).toEqual(["/app", "/old", "/gone"])
})

test("groups stay as they are when a project's worktrees couldn't be listed", async () => {
  expect(await grouped({ worktrees: false })).toEqual({ members: ["/app", "/old", "/gone"], asked: [] })
})
