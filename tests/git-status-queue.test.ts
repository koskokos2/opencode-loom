import { expect, test } from "bun:test"
import { createGitStatusQueue } from "../src/git-status-queue"

type Status = { directory: string; changes: number; watched: boolean }

test("shares four slots, promotes a queued check, and reports it before the other folders finish", async () => {
  const queue = createGitStatusQueue<Status>()
  const signal = new AbortController().signal
  const started: string[] = []
  const running = new Map<string, () => void>()
  const request = (directory: string, priority = 0) =>
    queue(directory, directory, priority, false, signal, () => {
      started.push(directory)
      return new Promise<Status>((resolve) =>
        running.set(directory, () => resolve({ directory, changes: 0, watched: false })),
      )
    })

  const jobs = ["one", "two", "three", "four", "idle", "recent"].map((directory) => request(directory))
  const current = request("recent", 2)
  expect(started).toEqual(["one", "two", "three", "four"])
  running.get("one")!()
  await jobs[0]
  expect(started).toEqual(["one", "two", "three", "four", "recent"])
  running.get("recent")!()
  expect(await current).toEqual(await jobs[5])
  expect(started).toEqual(["one", "two", "three", "four", "recent", "idle"])
  for (const directory of ["two", "three", "four", "idle"]) running.get(directory)!()
  await Promise.all(jobs)
})

test("an action waits for a fresh result and canceling one caller preserves the shared check", async () => {
  const queue = createGitStatusQueue<Status>()
  const directory = "worktree"
  const canceled = new AbortController()
  const signal = new AbortController().signal
  const runs: { signal: AbortSignal; finish: () => void }[] = []
  const run = (signal: AbortSignal) =>
    new Promise<Status>((resolve) => {
      const changes = runs.length
      runs.push({ signal, finish: () => resolve({ directory, changes, watched: false }) })
    })

  const first = queue(directory, directory, 0, false, canceled.signal, run)
  const shared = queue(directory, directory, 0, false, signal, run)
  const fresh = queue(directory, directory, 2, true, signal, run)
  canceled.abort()
  expect(await first).toBeUndefined()
  expect(runs).toHaveLength(1)
  expect(runs[0].signal.aborted).toBe(false)
  runs[0].finish()
  expect((await shared)!.changes).toBe(0)
  expect(runs).toHaveLength(2)
  runs[1].finish()
  expect((await fresh)!.changes).toBe(1)
})
