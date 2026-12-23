import { afterEach, beforeEach, expect, test } from "bun:test"
import { branchPrs } from "../../gui/branch-prs"
import { asDesktop, tasks } from "../support/tasks"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())
const tick = async () => {
  timers.step()
  await new Promise((done) => setTimeout(done))
}

test("branch PRs come back by themselves after signing in to gh, asking at most once a minute", async () => {
  const git = new Map([["/work", { directory: "/work", branch: "a" }]])
  let now = 100000
  let reply = { status: "logged-out", prs: {} }
  let reads = 0
  const prs = branchPrs(
    asDesktop(async () => (reads++, reply)),
    git,
    [],
    () => {},
    () => now,
  )
  prs.refresh()
  await tick()
  reply = { status: "ok", prs: { "/work": { repo: "example/demo", branch: "a", number: 7 } } }
  prs.refresh()
  await tick()
  expect(reads).toBe(1)
  now += 60000
  prs.refresh()
  await tick()
  expect(reads).toBe(2)
  expect(prs.byPath.get("/work").number).toBe(7)
  prs.dispose()
})

test("the sidebar shows what the PR panel read, over a refresh that started before it", async () => {
  const git = new Map([["/work", { directory: "/work", branch: "a" }]])
  const saved = { directory: "/work", repo: "example/demo", branch: "a", number: 7, checks: "PENDING", state: "open" }
  const early = Promise.withResolvers()
  let updates = 0
  const prs = branchPrs(
    asDesktop(() => early.promise),
    git,
    [saved],
    () => updates++,
    () => 1000,
  )
  const read = { repo: "Example/demo", number: 7, state: "OPEN", checks: "SUCCESS", title: "New", reviewers: [] }
  prs.refresh(true)
  await tick()
  prs.apply(read, 1)
  expect(prs.byPath.get("/work")).toMatchObject({ checks: "SUCCESS", waiting: 1, title: "New", state: "open" })
  prs.apply(read, 1)
  expect(updates).toBe(1)
  early.resolve({ status: "ok", prs: { "/work": saved } })
  await tick()
  expect(prs.byPath.get("/work").checks).toBe("SUCCESS")
  prs.apply({ ...read, missing: { threads: 5 } }, 0)
  expect(prs.byPath.get("/work").moreThreads).toBe(true)
  prs.apply(read, 0)
  expect(prs.byPath.get("/work").moreThreads).toBeUndefined()
  prs.apply({ ...read, state: "CLOSED" }, 0)
  expect(prs.byPath.size).toBe(0)
  prs.dispose()
})
