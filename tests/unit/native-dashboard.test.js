import { expect, test } from "bun:test"
import { queue, dot, matchingQueue, instance, lane, organize, pasted, valid } from "../../gui/pr-dashboard-model"
import { readQueues, sprintStatuses } from "../../gui/pr-lists"

const own = {
  repo: "example/demo",
  number: 17,
  branch: "topic",
  review: "APPROVED",
  checks: "SUCCESS",
  state: "open",
  mergeState: "CLEAN",
  updated: 30,
  id: "a",
}
const requested = { ...own, repo: "another/demo", checks: "FAILURE", updated: 50, id: "b" }
const linked = { ...own, number: 29, id: "c", updated: 10 }
const ticket = { id: "DEMO-7", title: "Cache limits", prs: [own, linked] }
function rows() {
  const data = {
    groups: () => ({}),
    prefs: { options: () => ({ hidden: new Set(["hidden"]) }) },
    prs: new Map([
      ["visible", own],
      ["hidden", requested],
    ]),
  }
  return queue(
    data,
    { prs: [own, { ...own, number: 9, draft: true, updated: 20 }], requested: [requested] },
    { tickets: [ticket] },
  )
}
test("queue combines overlapping lists without confusing repositories or exposing a hidden checkout", () => {
  const combined = rows()
  expect(combined).toHaveLength(4)
  expect(matchingQueue(combined, ["activity"], "").rows.map((r) => r.key)).toEqual(["example/demo#17"])
  const matches = matchingQueue(combined, ["sprint"], "cache")
  expect(matches.rows.map((r) => r.key)).toEqual(["example/demo#17", "example/demo#29"])
  expect(Object.fromEntries(matches.counts)).toEqual({ sprint: 2, mine: 1, activity: 1 })
  expect(combined.map((r) => lane(r))).toEqual(["needs", "ready", "draft", "waiting"])
  expect(lane(combined[1], "1 unread")).toBe("needs")
  expect(organize(combined, "priority", ["needs", "waiting"]).map((e) => e.key)).toEqual([
    "needs",
    "ready",
    "example/demo#17",
    "waiting",
    "draft",
    "example/demo#9",
  ])
  expect(organize(combined, "latest", []).map((e) => e.key)).toEqual([
    "another/demo#17",
    "example/demo#17",
    "example/demo#29",
    "example/demo#9",
  ])
  expect(organize(combined, "oldest", []).map((e) => e.key)).toEqual([
    "example/demo#29",
    "example/demo#17",
    "example/demo#9",
    "another/demo#17",
  ])
  expect(dot(combined[0].pr, "")).toBe("status-success")
  expect(dot({ ...own, checks: "FAILURE" }, "")).toBe("status-danger")
  expect(dot(own, "1 unread")).toBe("status-info")
})

test("a pasted link identifies one review independently of chips and normalizes case for tabs", () => {
  const link = "https://github.com/Another/Demo/pull/17/files#diff-17"
  expect(instance(pasted(link))).toBe("pr/another/demo/17")
  const matches = matchingQueue(rows(), ["mine"], link)
  expect(matches.rows.map((r) => r.key)).toEqual(["another/demo#17"])
  expect(Object.fromEntries(matches.counts)).toEqual({ requested: 1 })
  expect(Object.fromEntries(matchingQueue(rows(), ["mine"], link, true).counts)).toEqual({
    mine: 2,
    requested: 1,
    sprint: 2,
    activity: 1,
  })
  for (const invalid of [
    "https://github.com.example.com/a/b/pull/1",
    "https://github.com/a/../pull/1",
    "https://github.com/a/b/pull/17x",
    "https://github.com/a/b/pull/9007199254740993",
  ])
    expect(pasted(invalid)).toBeUndefined()
  expect(valid({ ...own, repo: "../demo" })).toBe(false)
  expect(valid({ ...own, number: 0 })).toBe(false)
})

test("a new head drops old checks before status reads finish, and repeated links need only one lookup", async () => {
  let partial
  const rpc = async (method, input) => {
    if (method === "githubPullRequestList")
      return input.only === "mine"
        ? { status: "ok", prs: [{ ...own, headSha: "next", checks: "" }] }
        : { status: "ok", requested: [] }
    return { status: "ok", statuses: { a: { checks: "PENDING" } } }
  }
  const result = await readQueues(
    rpc,
    [],
    { prs: [own] },
    () => false,
    (snapshot) => {
      partial = snapshot
    },
  )
  expect(partial.prs[0].checks).toBe("")
  expect(result.prs[0].checks).toBe("PENDING")
  const sprint = await sprintStatuses(
    async (_, input) => {
      expect(input.ids).toEqual(["c"])
      return { status: "ok", statuses: { c: { checks: "FAILURE" } } }
    },
    { tickets: [ticket, ticket] },
    { prs: [own] },
    () => false,
  )
  expect(sprint.tickets.map((t) => t.prs[1].checks)).toEqual(["FAILURE", "FAILURE"])
})

test("disconnecting during status reads stops the remaining GitHub batches", async () => {
  let disconnected = false
  const batches = []
  const prs = Array.from({ length: 101 }, (_, i) => ({ ...own, number: i + 1, id: String(i) }))
  const result = await readQueues(
    async (method, input) => {
      if (method === "githubPullRequestList") return { status: "ok", prs, requested: [] }
      batches.push(input.ids.length)
      disconnected = true
      return { status: "ok", statuses: {} }
    },
    [],
    undefined,
    () => disconnected,
    () => {},
  )
  expect(batches).toEqual([100])
  expect(result).toBeUndefined()
})

test("missing and signed-out gh override a warm list and never start a status lookup", async () => {
  for (const status of ["missing", "logged-out"]) {
    const result = await readQueues(
      async (method, input) => {
        expect(method).toBe("githubPullRequestList")
        return { status: input.only === "mine" ? "error" : status, prs: [] }
      },
      [],
      { prs: [own] },
      () => false,
      () => {
        throw new Error("unexpected publish")
      },
    )
    expect(result).toEqual({ status, prs: [] })
  }
})
