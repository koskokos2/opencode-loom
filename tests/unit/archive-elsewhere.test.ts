import { afterAll, expect, mock, test } from "bun:test"
import type { MovesDeps } from "../../src/gui/sessions/moves"

const cleanups: (() => void)[] = []
const gui = { ...(await import("@opencode/plugin/gui")) }
const solid = { ...(await import("solid-js")) }
await mock.module("@opencode/plugin/gui", () => ({
  ...gui,
  createKeyed: (key: () => unknown, run: (value: unknown) => void) => run(key()),
}))
await mock.module("solid-js", () => ({
  ...solid,
  createEffect: (run: () => void) => run(),
  createSignal: (value: unknown) => [() => value, () => {}],
  onCleanup: (run: () => void) => cleanups.push(run),
}))
// Module mocks last for every test file that runs after this one.
afterAll(async () => {
  await mock.module("@opencode/plugin/gui", () => gui)
  await mock.module("solid-js", () => solid)
})
const { createMoves } = await import("../../src/gui/sessions/moves")

/** A window on session "a" of a worktree, whose project another window changes. */
function setup(go: string, { folders = ["/main"], states = [] as object[] } = {}) {
  const events = new Map<string, (event: { data: object }) => void>()
  const opened: string[] = []
  const state = { active: "a" }
  const row = (id: string, updated: number) => ({ id, updated, projectID: "p", directory: "/app" })
  const server = {
    client: {
      worktree: { list: async () => folders.map((directory) => ({ directory })) },
      project: { list: async () => [{ id: "p", canonical: "/main" }] },
      rpc: () => ({ gitState: async () => ({ states }) }),
    },
    data: {
      on: (type: string, run: (event: { data: object }) => void) => {
        events.set(type, run)
        return () => {}
      },
    },
  }
  createMoves({
    activeID: () => state.active,
    ctx: {},
    newSession: async (directory: string) => void opened.push(directory),
    openSession: (id: string) => opened.push(id),
    pinnedGlobally: () => false,
    pinnedLocally: () => false,
    server: () => server,
    sessionOrder: (a: { updated: number }, b: { updated: number }) => b.updated - a.updated,
    sessions: () => [row("a", 2), row("b", 1)],
    stores: { afterArchive: { value: { go } } },
  } as unknown as MovesDeps)
  return {
    opened,
    state,
    changed: () => events.get("worktree.updated")?.({ data: { projectID: "p" } }),
    archived: (sessionID: string) => events.get("session.archived")?.({ data: { sessionID } }),
  }
}

test("a session archived with its deleted worktree leads to the main folder", async () => {
  for (const [go, opened] of [
    ["next", ["/main"]],
    ["previous", ["/main"]],
    ["stay", []],
  ] as const) {
    const w = setup(go)
    w.changed()
    w.archived("a")
    await Bun.sleep(0)
    expect(w.opened).toEqual([...opened])
  }
})

test("a folder that's still there is followed as the setting says", async () => {
  const plain = setup("next")
  plain.archived("a")
  expect(plain.opened).toEqual(["b"])
  for (const answers of [{ folders: ["/main", "/app"] }, { states: [{ directory: "/app" }] }]) {
    const w = setup("next", answers)
    w.changed()
    w.archived("a")
    await Bun.sleep(0)
    expect(w.opened).toEqual(["b"])
  }
})

test("a session opened while the folder is checked stays open", async () => {
  const w = setup("next")
  w.changed()
  w.archived("a")
  w.state.active = "z"
  await Bun.sleep(0)
  expect(w.opened).toEqual([])
})
