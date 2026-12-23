import { expect, test } from "bun:test"
import type { RemoveWorktreeDeps } from "../../src/gui/git/remove-worktree"
import { createRemoveWorktree } from "../../src/gui/git/remove-worktree"

const directory = "/work/app-topic"
type Client = Parameters<ReturnType<typeof createRemoveWorktree>>[0]

/** Deletes the worktree with session "one" on screen. `archive` stands in for the answer to archiving a session. */
async function remove({
  archive = async () => {},
  refused = false,
  shown = "one",
}: { archive?: (id: string, go: (to?: string) => void) => Promise<void>; refused?: boolean; shown?: string } = {}) {
  let active: string | undefined = shown
  const opened: string[] = []
  const deps = {
    archivingHere: new Set(),
    ctx: {
      sessions: {
        current: () =>
          active && { id: active, server: { data: { session: { root: (id: string) => id.replace("/child", "") } } } },
      },
      t: (key: string) => key,
      plural: (key: string) => key,
      dialogs: { confirm: async () => true },
      toast: { show: () => ({ dismiss() {} }) },
    },
    gitStates: () => ({}),
    newSession: async (folder: string) => void opened.push(folder),
    openSession: (id: string) => opened.push(id),
    running: () => false,
    scheduleLoad() {},
    sessions: () => [],
    setArchived: (id: string) => archive(id, (to) => (active = to)),
    visited: [],
    worktreeSessions: async () => [{ id: "one" }, { id: "two" }],
  } as unknown as RemoveWorktreeDeps
  const client = {
    rpc: () => ({ gitNested: async () => ({ worktrees: [], repositories: [], complete: true }) }),
    worktree: {
      remove: async () => {
        if (refused) throw new Error("locked")
      },
    },
  } as unknown as Client
  await createRemoveWorktree(deps)(client, "p", "/work/app", directory)
  return opened
}

test("deleting the worktree on screen leads to the main folder, also from a subagent", async () => {
  expect(await remove()).toEqual(["/work/app"])
  expect(await remove({ shown: "one/child" })).toEqual(["/work/app"])
  expect(await remove({ shown: "elsewhere/child" })).toEqual([])
})

test("someone who goes elsewhere while the sessions are archived stays there", async () => {
  for (const chosen of ["elsewhere", undefined])
    expect(await remove({ archive: async (_, go) => go(chosen) })).toEqual([])
})

test("a worktree that couldn't be deleted, or a session that couldn't be archived, moves nobody", async () => {
  expect(await remove({ refused: true })).toEqual([])
  for (const failing of ["one", "two"])
    expect(await remove({ archive: async (id) => (id === failing ? Promise.reject(new Error()) : undefined) })).toEqual(
      [],
    )
})
