import { expect, test } from "bun:test"
import { changes, previous, remember, snapshot } from "../../gui/checkpoint-model"
import { decodeStore } from "../../gui/stores"

const visit = { directory: "/work", id: "a" }
const state = { directory: visit.directory, head: "a".repeat(40), branch: "main", changes: 2 }
const pr = { repo: "sample/app", number: 2, branch: "main", headSha: state.head, checks: "PENDING", waiting: 1 }
const first = snapshot(visit, 100, state, pr)

test("checkpoints keep the latest 100, isolating sessions, moved folders and PRs", () => {
  let list = []
  for (let i = 0; i < 105; i++) list = remember(list, { ...first, id: `item-${i}`, at: i })
  expect(list).toHaveLength(100)
  expect(list.at(-1).id).toBe("item-5")
  list = remember(list, first)
  list = remember(list, { ...first, id: "b", at: 120 })
  list = remember(list, { ...first, directory: "/alternate", at: 130 })
  list = remember(list, { ...first, id: "pr:sample/app#2", at: 140 })
  expect(previous(list, visit)).toEqual(first)
  expect(previous(list, { ...visit, id: "" }).id).toBe("b")
  expect(previous(list, { ...visit, directory: "/alternate" }).at).toBe(130)
  expect(previous(list, { ...visit, id: "pr:sample/app#3" })).toBeUndefined()
  list = remember(list, { ...first, id: "pr:sample/app#2", directory: "/alternate", at: 150 })
  expect(list.filter((p) => p.id.startsWith("pr:"))).toHaveLength(1)
  expect(previous(list, { ...visit, id: "pr:sample/app#2" }).at).toBe(150)
})

test("only observed edits and tests in the interval are summarized; checks stay branch-specific", () => {
  const next = snapshot(visit, 200, state, { ...pr, checks: "SUCCESS", waiting: 0, othersCommentedAt: 155 })
  const run = {
    files: [
      { path: "prior", at: 100 },
      { path: "current", at: 101 },
    ],
    tests: [
      { ok: false, at: 200 },
      { ok: true, at: 201 },
    ],
  }
  expect(changes(first, next, run)).toEqual([
    "Files reported by this agent · current",
    "Test commands · 1 total · 1 failed",
    "Checks · PENDING → SUCCESS",
    "Threads awaiting you · 1 → 0",
    "New feedback",
  ])
  expect(snapshot(visit, 210, { ...state, branch: "other" }, pr).pr).toBe("")
  const review = { ...visit, id: "pr:sample/app#2" }
  const a = snapshot(review, 1, undefined, undefined, { pr, count: 0 })
  const b = snapshot(review, 2, undefined, undefined, { pr, count: 3 })
  expect(changes(a, b)).toEqual(["New comments · 3"])
})

test("malformed stored comparisons cannot supply Git arguments", () => {
  const list = [null, { ...first, head: "--stat" }, { ...first, at: Infinity }, first]
  expect(decodeStore("checkpoints", { list: [] }, { list })).toEqual({ list: [first] })
})
