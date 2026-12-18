import { expect, test } from "bun:test"
import { results } from "../../gui/palette-model"
import { groupSessions } from "../../gui/model"

const pr = {
  repo: "sample/tools",
  branch: "feature/retry",
  title: "Retry uploads",
  number: 17,
  url: "https://github.com/sample/tools/pull/17",
  state: "open",
  mergeState: "CLEAN",
  checks: "SUCCESS",
}
const model = groupSessions(
  [{ id: "one", directory: "/app", serverId: "local", title: "Retry uploads", updated: 42 }],
  [],
  [],
  { global: ["one"], local: [] },
)
const data = {
  groups: () => model,
  projects: () => [{ name: "app", directories: ["/app"] }],
  prefs: { options: () => ({ hidden: new Set() }) },
  unread: () => new Set(["one"]),
  git: new Map([["/app", { branch: pr.branch, changes: 2, ahead: 1 }]]),
  prs: new Map([["/app", pr]]),
}
const lists = { prs: [{ ...pr, reviewers: ["reviewer"] }], folders: { "sample/tools": ["/app"] } }
const keys = (query) => results(query, data, lists, undefined, []).map((r) => r.key)

test("typed search combines Git, project and activity filters across pinned sessions and folders", () => {
  expect(keys("is:unread repo:tools branch:retry")).toEqual(["session-one"])
  expect(keys("is:running repo:app")).toEqual([])
  expect(keys("has:changes has:unpushed branch:retry")).toEqual(["folder-/app"])
  expect(keys("> new repo:tools branch:retry")).toEqual(["folder-/app"])
  expect(keys("> inbox")).toEqual(["tab-active"])
})
test("a PR shared by a branch and the dashboard retains reviewers without duplicating results", () => {
  expect(keys("repo:tools pr:ready #17 @review")).toEqual(["pr-sample/tools#17"])
  expect(keys("pr:failed #17")).toEqual([])
  const failed = { ...pr, checks: "ERROR" }
  const remote = (query, row) => results(query, { ...data, prs: new Map() }, { prs: [row] }, undefined, [])
  expect(remote("pr:failed #17", failed)).toHaveLength(1)
  expect(remote("pr:ready #17", failed)).toHaveLength(0)
  expect(remote("#17", { ...pr, url: "https://github.com/other/tools/pull/17" })).toHaveLength(0)
})
