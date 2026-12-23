import { expect, test } from "bun:test"
import { afterChecks, midnight, notices, partition } from "../../gui/inbox-model"
import { decodeStore } from "../../gui/stores"

const pr = {
  repo: "sample/app",
  number: 7,
  url: "https://github.com/sample/app/pull/7",
  title: "Review checkout",
  checks: "PENDING",
  state: "open",
  branch: "review",
  updated: 77,
}
function fixture() {
  const folder = {
    name: "app",
    path: "/app",
    items: [
      { id: "parent", title: "Fix checkout", status: "waiting-permission", updated: 3 },
      { id: "active", title: "Working", busy: true, updated: 2 },
      { id: "failed", title: "Failed", status: "error", updated: 1 },
    ],
  }
  const hidden = { ...folder, path: "/hidden" }
  return {
    groups: () => ({
      groups: [folder, hidden],
      pinned: [{ group: folder, item: { id: "new", title: "Unread", updated: 9 } }],
    }),
    agents: {
      conflicts: () => [],
      children: new Map([["parent", [{ id: "child", status: "waiting-permission", updated: 8 }]]]),
    },
    prefs: { options: () => ({ hidden: new Set(["/hidden"]) }) },
    unread: () => new Set(["new", "failed"]),
    prs: new Map([["/app", pr]]),
    git: new Map([["/app", { head: "old", ahead: 2, branch: "review" }]]),
  }
}

test("only items needing attention count, including a child request and a deduplicated review", () => {
  const rows = notices(fixture(), { prs: [], requested: [pr] })
  const { needs, visible } = partition(rows, [], 0)
  expect(needs.map((r) => r.key)).toEqual(["session:parent", "session:failed", "pr:sample/app#7"])
  expect(needs[0].request).toBe("child")
  expect(visible.filter((r) => r.priority === "ready").map((r) => r.key)).toEqual(["session:new", "git:/app"])
  expect(visible.filter((r) => r.priority === "running").map((r) => r.key)).toEqual(["session:active"])
})

test("a failed session leaves the inbox once it has been read", () => {
  const data = fixture()
  data.unread = () => new Set(["new"])
  expect(notices(data).map((r) => r.key)).not.toContain("session:failed")
})

test("next update and completed checks wake once; a later identical version stays awake", () => {
  const data = fixture()
  const rows = notices(data)
  const rules = rows.map((r) => ({ key: r.key, version: r.version, until: r.checks === "running" ? -1 : 0 }))
  expect(partition(rows, rules, 1).visible).toHaveLength(0)
  data.git.set("/app", { head: "next", ahead: 2 })
  data.prs.set("/app", { ...pr, checks: "FAILURE" })
  const changed = partition(notices(data), rules, 2)
  expect(changed.visible.map((r) => r.key)).toEqual(["pr:sample/app#7", "git:/app"])
  expect(partition(rows, changed.keep, 3).visible).toHaveLength(2)
  expect(partition([], rules, 3).keep).toEqual(rules)
})

test("a time-based snooze lasts until local midnight even if the session changes", () => {
  const now = Date.UTC(2026, 9, 25, 0)
  const boundary = now + 25 * 3600 * 1000
  const end = midnight(now, (ms) => (ms < boundary ? "today" : "tomorrow"))
  expect(end).toBe(boundary)
  const rule = { key: "session:parent", version: "earlier", until: end }
  const rows = notices(fixture())
  expect(partition(rows, [rule], end - 1).snoozed).toHaveLength(1)
  expect(partition(rows, [rule], end).keep).toEqual([])
  expect(decodeStore("snoozed", { list: [] }, { list: [{}, null, rule, { ...rule, until: -2 }] })).toEqual({
    list: [rule],
  })
})

test("only a confirmed terminal check retires a hidden PR's check snooze", () => {
  const rule = { key: "pr:sample/app#7", version: "before", until: -1 }
  const fixed = { ...rule, until: 4500 }
  expect(afterChecks([rule], [pr, { ...pr, number: 8, checks: "FAILURE" }])).toEqual([rule])
  expect(afterChecks([rule], [{ ...pr, checks: "" }])).toEqual([rule])
  expect(afterChecks([rule, fixed], [{ ...pr, checks: "SUCCESS" }])).toEqual([fixed])
})

test("unread comments on your own PR put it in Needs you, and on someone else's don't", () => {
  const data = fixture()
  const mine = { ...pr, checks: "SUCCESS", review: "APPROVED", mergeState: "CLEAN", byOthers: false, waiting: 0 }
  const find = (item) => {
    data.prs.set("/app", item)
    return notices(data, undefined, [], [], () => "2 unread").find((row) => row.kind === "pr")
  }
  expect(find(mine)).toMatchObject({ priority: "needs", detail: expect.stringContaining("2 unread") })
  expect(find({ ...mine, waiting: 1 }).detail).toContain("Awaiting your reply")
  expect(find({ ...mine, byOthers: true })).toBeUndefined()
})

test("a merge that failed shows although its PR was snoozed until its checks finished", () => {
  const data = fixture()
  const row = notices(data).find((r) => r.kind === "pr")
  const rule = { key: row.key, version: row.version, until: -1 }
  const merge = { key: "sample/app#7", pr: { ...pr, headSha: "a" }, state: "failed", at: 1 }
  const { needs, keep } = partition(notices(data, undefined, [], [merge]), [rule], 1)
  expect(needs.map((r) => r.key)).toContain(row.key)
  expect(keep).toEqual([])
})
