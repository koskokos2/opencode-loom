import { expect, test } from "bun:test"
import { results } from "../../gui/palette-model"
import { groupSessions } from "../../gui/model"
import { fullMatches, historyProjects } from "../../gui/history-projects"
import { excerpt } from "../../gui/history-preview"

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

test("preview centers a distant match and preserves emoji on both edges", () => {
  const long = "🚢".repeat(400) + "Quartz" + "🚢".repeat(400)
  const sample = excerpt(long, "missing quartz", 161)
  expect(sample).toContain("Quartz")
  expect(sample.length).toBeLessThan(166)
  expect(sample.isWellFormed()).toBe(true)
  expect(excerpt("short", "", 12)).toBe("short")
  expect(excerpt("🚢".repeat(800) + "cinnabar", "Cinnabar", 160)).toEndWith("cinnabar")
})

test("the history shortcut keeps whole-word intent and never includes hidden sessions", () => {
  const hit = {
    sessionID: "outside",
    directory: "/hidden",
    title: "Outside",
    matches: [{ kind: "user", text: "deploy now" }],
  }
  const filtered = { ...data, prefs: { options: () => ({ hidden: new Set(["/hidden"]) }) } }
  const rows = results("deploy ", filtered, lists, undefined, [hit])
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ kind: "tab", tab: "messages", query: "deploy " })
  expect(fullMatches({ results: [hit, { ...hit, partial: true }] })).toBe(1)
})

test("history starts with the deepest project containing the session, including linked worktrees", () => {
  const outer = { id: "outer", directories: ["/app"] }
  const nested = { id: "nested", directories: ["/app/tools", "C:\\trees\\tools"] }
  const projects = [outer, nested]
  expect(historyProjects(projects, "/app/tools/src")).toEqual([nested, outer])
  expect(historyProjects(projects, "C:\\trees\\tools\\src")).toEqual([nested, outer])
  expect(historyProjects(projects, "/app/tools-old")).toEqual([outer, nested])
  expect(projects[0]).toBe(outer)
})

test("typed search combines Git, project and activity filters across pinned sessions and folders", () => {
  expect(keys("is:unread repo:tools branch:retry")).toEqual(["session-one"])
  expect(keys("is:running repo:app")).toEqual([])
  expect(keys("has:changes has:unpushed branch:retry")).toEqual(["folder-/app"])
  expect(keys("> new repo:tools branch:retry")).toEqual(["folder-/app", "worktree-create-/app"])
  expect(keys("> copy branch branch:retry")).toEqual(["copy-branch-/app"])
  expect(keys("> git status and setup branch:retry")).toEqual(["watcher-/app"])
  expect(keys("> pull repo:tools branch:retry")).toEqual(["pull-/app"])
  expect(keys("> push has:unpushed")).toEqual(["push-/app"])
  expect(keys("> switch branch:missing")).toEqual([])
  expect(keys("> inbox")).toEqual(["tab-active"])
})
test("ticket menus include only GitHub links for the listed repository and PR number", () => {
  const ticket = {
    id: "DEMO-1",
    title: "Fix retries",
    url: "https://linear.app/demo/issue/DEMO-1",
    prs: [pr, { ...pr, number: 18 }, { ...pr, url: "https://example.org/other" }],
  }
  const [hit] = results("DEMO-1", data, lists, { tickets: [ticket] }, [])
  expect(hit.linked).toEqual([pr])
})
test("a PR shared by a branch and the dashboard retains reviewers without duplicating results", () => {
  expect(keys("repo:tools pr:ready #17 @review")).toEqual(["pr-sample/tools#17"])
  expect(keys("pr:failed #17")).toEqual([])
  const failed = { ...pr, checks: "ERROR" }
  const remote = (query, row) =>
    results(query, { ...data, prs: new Map() }, { prs: [row], folders: lists.folders }, undefined, [])
  expect(remote("pr:failed #17", failed)[0].directory).toBe("/app")
  expect(remote("pr:failed #17", failed)).toHaveLength(1)
  expect(remote("pr:ready #17", failed)).toHaveLength(0)
  expect(remote("#17", { ...pr, url: "https://github.com/other/tools/pull/17" })).toHaveLength(0)
})
