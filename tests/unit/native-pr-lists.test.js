import { expect, test } from "bun:test"
import { keepStatuses, patchRows, readQueues } from "../../gui/pr-lists"
import { createPrData } from "../../gui/pr-data"

const row = (number, changes) => ({
  repo: "example/demo",
  number,
  id: `pr${number}`,
  headSha: "a",
  state: "open",
  title: `Change ${number}`,
  ...changes,
})
const signal = () => {
  const listeners = []
  return { Connect: (fn) => listeners.push(fn), Fire: (...args) => listeners.forEach((fn) => fn(...args)) }
}
const settle = () => new Promise((done) => setTimeout(done))

function records(rpc) {
  globalThis.task = { delay: () => ({ cancel() {} }) }
  const env = { now: 100000, branches: 0 }
  const ctx = {
    CreateSignal: () => ({ ...signal(), Version: () => 0 }),
    Disposing: signal(),
    FocusChanged: signal(),
    services: {
      Server: { Connected: signal(), IsLive: () => true, OnEvent: signal },
      System: { Now: () => env.now },
      Store: { Value: (_, value) => ({ Version: () => 0, Get: () => value, Set() {}, Changed: signal() }) },
    },
  }
  const data = { rpc, groups: () => ({ groups: [] }), refreshBranches: () => env.branches++ }
  return { env, data: createPrData(ctx, data, () => true) }
}

test("a failing list keeps its previous rows, says so, and leaves the other list up to date", async () => {
  const previous = { status: "ok", prs: [row(1)], requested: [row(2)] }
  const read = (failing, fail) =>
    readQueues(
      async (method, input) => {
        if (method === "githubPullRequestStatuses") return { status: "ok", statuses: {} }
        if (input.only === failing) return fail()
        return { status: "ok", prs: [row(3)], requested: [row(4)] }
      },
      [],
      previous,
      () => false,
      () => {},
    )
  const numbers = ({ prs, requested }) => [prs.map((pr) => pr.number), requested.map((pr) => pr.number)]
  const mine = await read("mine", () => ({ status: "error", prs: [], message: "Rate limited\ndetails" }))
  expect(mine).toMatchObject({ status: "ok", message: "Could not refresh your pull requests. Rate limited" })
  expect(numbers(mine)).toEqual([[1], [4]])
  const requested = await read("requested", () => Promise.reject(new Error("lost")))
  expect(requested).toMatchObject({ status: "ok", message: "Could not refresh review requests." })
  expect(numbers(requested)).toEqual([[3], [2]])
})

test("a list that failed is read again next time instead of counting as fresh", async () => {
  let failing = true
  let reads = 0
  const { data } = records(async (method, input) => {
    if (method === "githubPullRequestStatuses") return { status: "ok", statuses: {} }
    reads++
    if (failing && input.only === "requested") return { status: "error", prs: [], message: "Rate limited" }
    return { status: "ok", prs: [row(3)], requested: [row(4)] }
  })
  await data.readLists()
  expect(data.snapshot().listError).toContain("review requests. Rate limited")
  expect(data.snapshot().lists.prs).toHaveLength(1)
  failing = false
  await data.readLists()
  expect(data.snapshot()).toMatchObject({ listError: "", lists: { requested: [{ number: 4 }] } })
  await data.readLists()
  expect(reads).toBe(4)
})

test("lists that load after signing in bring the sidebar's PRs back too", async () => {
  let status = "ok"
  const { data, env } = records(async (method) =>
    method === "githubPullRequestList" ? { status, prs: [], requested: [] } : { status: "ok", statuses: {} },
  )
  await data.readLists(true)
  expect(env.branches).toBe(0)
  status = "logged-out"
  await data.readLists(true)
  status = "ok"
  await data.readLists(true)
  expect(env.branches).toBe(1)
})

test("a Sprint refresh keeps reviews and checks on screen while new ones load, and after they fail", async () => {
  const sprint = () => ({ status: "ok", tickets: [{ id: "one", prs: [row(1)] }] })
  const waiting = [Promise.resolve({ status: "ok", statuses: { pr1: { review: "APPROVED", checks: "SUCCESS" } } })]
  const { data } = records((method) => (method === "linearSprintPrs" ? Promise.resolve(sprint()) : waiting.shift()))
  const shown = () => data.snapshot().sprint.tickets[0].prs[0]
  await data.readSprint(true)
  expect(shown()).toMatchObject({ review: "APPROVED", checks: "SUCCESS" })
  const late = Promise.withResolvers()
  waiting.push(late.promise)
  const refresh = data.readSprint(true)
  await settle()
  expect(shown()).toMatchObject({ review: "APPROVED", checks: "SUCCESS" })
  late.reject(new Error("lost"))
  await refresh
  expect(shown()).toMatchObject({ review: "APPROVED", checks: "SUCCESS" })
})

test("statuses of another commit, or of a PR that has closed, aren't kept", () => {
  const old = {
    status: "ok",
    tickets: [{ id: "one", prs: [row(1, { checks: "SUCCESS" }), row(2, { checks: "FAILURE" })] }],
  }
  const fresh = {
    status: "ok",
    tickets: [{ id: "one", prs: [row(1, { headSha: "b" }), row(2, { state: "merged" }), row(3)] }],
  }
  expect(keepStatuses(fresh, old, undefined)).toEqual(fresh)
})

const panelRead = {
  repo: "Example/demo",
  number: 1,
  state: "OPEN",
  checks: "SUCCESS",
  review: "APPROVED",
  title: "New",
}

test("what the PR panel read while the lists load stays on top of them", async () => {
  const statuses = [Promise.withResolvers(), Promise.withResolvers()]
  const waiting = [...statuses]
  const { data } = records((method) =>
    method === "githubPullRequestStatuses"
      ? waiting.shift().promise
      : Promise.resolve({ status: "ok", prs: [row(1), row(2)], requested: [row(3)] }),
  )
  const old = { status: "ok", statuses: { pr1: { checks: "PENDING", review: "" }, pr2: { checks: "FAILURE" } } }
  const results = []
  data.onLists((rows) => results.push(rows))
  const reading = data.readLists(true)
  await settle()
  data.apply(panelRead, 2)
  data.apply({ ...panelRead, number: 3, state: "MERGED" }, 0)
  for (const reply of statuses) reply.resolve(old)
  await reading
  const { lists } = data.snapshot()
  expect(lists.prs[0]).toMatchObject({ checks: "SUCCESS", review: "APPROVED", title: "New", waiting: 2 })
  expect(lists.prs[1]).toMatchObject({ checks: "FAILURE" })
  expect(lists.requested).toEqual([])
  expect(results.at(-1).map((pr) => [pr.number, pr.checks])).toEqual([
    [1, "SUCCESS"],
    [2, "FAILURE"],
  ])
})

test("a panel read from before the lists were asked for doesn't replace newer ones", async () => {
  let checks = "PENDING"
  const { data } = records(async (method) =>
    method === "githubPullRequestStatuses"
      ? { status: "ok", statuses: { pr1: { checks } } }
      : { status: "ok", prs: [row(1)], requested: [] },
  )
  const reading = data.readLists(true)
  data.apply(panelRead, 0)
  await reading
  expect(data.snapshot().lists.prs[0].checks).toBe("SUCCESS")
  checks = "FAILURE"
  await data.readLists(true)
  expect(data.snapshot().lists.prs[0].checks).toBe("FAILURE")
})

test("what the PR panel read while Sprint loads stays on top of it", async () => {
  const sprint = Promise.withResolvers()
  const statuses = Promise.withResolvers()
  const { data } = records((method) => (method === "linearSprintPrs" ? sprint.promise : statuses.promise))
  const shown = () => data.snapshot().sprint.tickets[0].prs[0]
  const reading = data.readSprint(true)
  data.apply(panelRead, 0)
  sprint.resolve({ status: "ok", tickets: [{ id: "one", prs: [row(1), row(2)] }] })
  await settle()
  expect(shown()).toMatchObject({ checks: "SUCCESS", title: "New" })
  statuses.resolve({ status: "ok", statuses: { pr1: { checks: "PENDING" }, pr2: { checks: "FAILURE" } } })
  await reading
  expect(shown()).toMatchObject({ checks: "SUCCESS", title: "New" })
  expect(data.snapshot().sprint.tickets[0].prs[1].checks).toBe("FAILURE")
})

test("a row says threads are uncounted only until the PR panel has loaded them all", () => {
  const open = (missing) => ({ ...panelRead, mergeState: "CLEAN", missing })
  const partial = patchRows([row(1)], open({ threads: 5 }), 0)
  expect(partial[0]).toMatchObject({ waiting: 0, moreThreads: true })
  expect(patchRows(partial, open(undefined), 0)[0].moreThreads).toBeUndefined()
  expect(patchRows(partial, open({ checks: 5 }), 0)[0].moreThreads).toBeUndefined()
})
