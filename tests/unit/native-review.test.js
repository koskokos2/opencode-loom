import { expect, test } from "bun:test"
import { reviewCheckout } from "../../gui/review-checkout"

const pr = {
  repo: "example/demo",
  number: 17,
  id: "id",
  state: "OPEN",
  localBranch: "contributor/topic",
  base: "main",
  headSha: "a".repeat(40),
}
const folder = { directory: "/work", branch: "main", head: "b".repeat(40), changes: 0 }
const review = { pr, folders: [folder], source: folder.directory }

function fixture() {
  const calls = []
  const reserved = new Set()
  const env = { pr, state: folder, active: true, busy: false, origin: pr.repo }
  const record = (name, value) => calls.push([name, value])
  const services = {
    Store: { Value: (_, initial) => ({ Version: () => 0, Get: () => initial, Set: () => {} }) },
    System: { RandomId: () => "operation" },
    Toast: { Show: (msg) => record("toast", msg) },
    Server: {
      RequestAsync: async (_, path, body) => {
        record(path, body)
        if (path === "/api/worktree") return { ok: true, json: { directory: "/new" } }
        return { ok: true, json: { data: { id: "review" } } }
      },
    },
    Tabs: { Open: (target) => record("tab", target) },
    Layout: { OpenPanel: (id, target) => record(id, target) },
    Sessions: { Routed: () => ({ id: "session", serverId: "local", directory: folder.directory }) },
  }
  const git = {
    reserve: (path) => {
      if (reserved.has(path)) throw new Error("busy")
      reserved.add(path)
      return () => reserved.delete(path)
    },
    busy: () => env.busy,
  }
  const data = {
    projects: () => [{ id: "project", directories: ["/work"] }],
    refreshFolder: () => {},
    refresh: () => {},
    rpc: async (method, input) => {
      record(method, input)
      if (method === "githubPullRequest") return { status: "ok", pr: env.pr }
      if (method === "githubFolderRepos") return { repos: { "/work": env.origin, "/new": env.origin } }
      if (method === "gitState") return { states: [env.state].filter(Boolean) }
      if (method === "gitDiscardAll") {
        env.state = { ...env.state, changes: 0 }
        return { ok: true, stashBackup: "backup" }
      }
      if (method === "githubReviewCheckout") {
        expect(reserved.has(input.directory)).toBe(true)
        env.state = { ...folder, directory: input.directory, head: pr.headSha, branch: pr.localBranch, ...env.after }
        return { ok: true, output: "" }
      }
      throw new Error(method)
    },
  }
  const { execute } = reviewCheckout({ services }, data, git)
  return {
    env,
    reserved,
    calls,
    go: (choice, initial = folder) => execute({ ...review, folders: [initial] }, choice, initial, () => env.active),
  }
}
test("review stops before any writes after branch, commit, origin, PR head, agent or dirty state changes", async () => {
  for (const change of [
    { state: { ...folder, branch: "other" } },
    { state: { ...folder, head: "c" } },
    { origin: "another/demo" },
    { state: undefined },
    { pr: { ...pr, headSha: "d" } },
    { pr: { ...pr, localBranch: "main" } },
    { pr: { ...pr, state: "CLOSED" } },
    { busy: true },
    { state: { ...folder, changes: 1 } },
  ]) {
    const { env, go, calls } = fixture()
    Object.assign(env, change)
    await expect(go("checkout")).rejects.toThrow()
    expect(calls.every(([method]) => ["githubPullRequest", "gitState", "githubFolderRepos"].includes(method))).toBe(
      true,
    )
  }
})
test("review cannot take the session after cancellation, even during a remote lookup", async () => {
  const { env, go, calls } = fixture()
  const pending = go("new")
  env.active = false
  await pending
  expect(calls.some(([method]) => method === "/api/worktree" || method === "tab")).toBe(false)
})
test("unexpected checkout results keep the worktree, release both reservations and never route", async () => {
  for (const after of [{ head: "c".repeat(40) }, { branch: "another" }]) {
    const { env, calls, go, reserved } = fixture()
    env.after = after
    await expect(go("new")).rejects.toThrow("differs from the reviewed revision")
    expect(reserved.size).toBe(0)
    expect(calls.filter(([method]) => method === "/api/worktree")).toHaveLength(1)
    expect(calls.some(([method]) => method === "tab" || method === "pr")).toBe(false)
  }
})
test("review uses one checkout, the verified local fork branch and the new session", async () => {
  const { go, calls, reserved } = fixture()
  const first = go("new")
  await expect(go("new")).rejects.toThrow("busy")
  await first
  expect(reserved.size).toBe(0)
  expect(calls.filter(([name]) => name === "githubReviewCheckout")).toEqual([
    ["githubReviewCheckout", { directory: "/new", runID: "operation", repo: pr.repo, number: 17 }],
  ])
  expect(calls.slice(-2)).toEqual([
    ["pr", { instance: "pr/example/demo/17", sessionId: "review" }],
    ["pr", { instance: "changes/example/demo/17", sessionId: "review", mode: "append", background: true }],
  ])
})
test("a confirmed backup precedes checkout and the backup stays available", async () => {
  const { env, go, calls } = fixture()
  env.state = { ...folder, changes: 3 }
  await go("stash", env.state)
  const methods = calls.map(([name]) => name)
  expect(methods.indexOf("gitDiscardAll")).toBeGreaterThan(0)
  expect(methods.indexOf("githubReviewCheckout")).toBeGreaterThan(methods.indexOf("gitDiscardAll"))
  expect(calls.at(-1)[1].description).toBe("backup")
})
