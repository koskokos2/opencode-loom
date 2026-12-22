import { expect, test } from "bun:test"
import { branchPrs } from "../../gui/branch-prs"

test("the sidebar shows what the PR panel read, over a refresh that started before it", async () => {
  const jobs = []
  globalThis.task = { delay: (_, run) => (jobs.push(run), { cancel() {} }) }
  const tick = async () => {
    jobs.shift()?.()
    await new Promise((done) => setTimeout(done))
  }
  const git = new Map([["/work", { directory: "/work", branch: "a" }]])
  const saved = { directory: "/work", repo: "example/demo", branch: "a", number: 7, checks: "PENDING", state: "open" }
  const early = Promise.withResolvers()
  let updates = 0
  const prs = branchPrs(
    () => early.promise,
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
  prs.apply({ ...read, state: "CLOSED" }, 0)
  expect(prs.byPath.size).toBe(0)
  prs.dispose()
})
