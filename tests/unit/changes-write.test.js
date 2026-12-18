import { expect, test } from "bun:test"
import { operation, workingWrites } from "../../gui/changes-write"
import { diffReview } from "../../gui/changes-review"

const directory = "checkout"
const file = { path: "a.ts", staged: "M", unstaged: "M" }
const files = new Map([[file.path, file]])
const binding = { directory, sessionId: "current", tab: "changes" }
const state = { directory, branch: "branch", head: "a".repeat(40) }
const patch = "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n"
test("a file action cannot target a different checkout, a hidden file or a second patch", async () => {
  const fn = (method, input) => operation(async (_, args) => args, directory, files, method, { directory, ...input })
  expect(() => fn("gitStage", { directory: "other", paths: ["a.ts"] })).toThrow()
  expect(() => fn("gitUnstage", { paths: ["b.ts"] })).toThrow()
  expect(() => fn("gitRevert", { tracked: [], untracked: ["a.ts"] })).toThrow()
  expect(() => fn("gitApplyPatch", { patch: patch + patch, target: "stage" })).toThrow()
  expect(await fn("gitApplyPatch", { patch, target: "stage" }).run()).toEqual({ directory, patch, target: "stage" })
})
function fixture() {
  const calls = []
  const env = { state, unchanged: true, busy: false, session: "current", ok: true, confirm: () => true }
  const ctx = {
    services: {
      Sessions: { Routed: () => ({ id: env.session, directory }) },
      Layout: { PanelState: () => "visible" },
      Dialog: { ConfirmAsync: () => env.confirm() },
      Toast: { Error() {}, Show() {} },
      System: { Now: () => 1, RandomId: () => "run" },
    },
  }
  const data = {
    agents: { conflicts: () => [] },
    invalidate() {},
    refreshFolder() {},
    rpc: async (method, input) => {
      if (method === "gitState") return { states: [env.state] }
      if (method === "gitChanges") return { unchanged: env.unchanged }
      calls.push([method, input])
      if (method === "gitDraftCommit") return { ok: true, message: "Change", snapshot: "a".repeat(64) }
      return { ok: env.ok, output: env.ok ? "" : "Hook failed", committed: env.ok, pushed: false }
    },
  }
  const git = { reserve: () => () => {}, busy: () => env.busy, failures: new Map() }
  const submit = workingWrites(ctx, data, { git }, binding, () => {})
  return {
    ctx,
    env,
    calls,
    git,
    send: (method, input = {}, version = "one") => submit(method, { directory, ...input }, files, version, () => true),
  }
}
test("a Git confirmation is invalidated by activity, branch, index or session changes", async () => {
  for (const change of [
    { busy: true },
    { unchanged: false },
    { session: "other" },
    { state: { ...state, head: "b".repeat(40) } },
  ]) {
    const { env, calls, send } = fixture()
    env.confirm = () => {
      Object.assign(env, change)
      return true
    }
    expect((await send("gitStage", { paths: ["a.ts"] })).ok).toBe(false)
    expect(calls).toEqual([])
  }
})
test("shipping accepts only the issued snapshot and failures clear on retry", async () => {
  const { env, git, calls, send } = fixture()
  const { snapshot } = await send("gitDraftCommit", { shipping: true })
  const input = { snapshot, message: "Change", push: true }
  expect((await send("gitCommit", input, "another")).ok).toBe(false)
  expect((await send("gitCommit", { ...input, snapshot: "b".repeat(64) })).ok).toBe(false)
  expect(calls).toHaveLength(1)
  env.ok = false
  await send("gitCommit", input)
  expect(git.failures.size).toBe(1)
  env.ok = true
  await send("gitCommit", input)
  expect(git.failures.size).toBe(0)
})
test("line comments and viewed marks require a listed path and fresh revision and account", async () => {
  const { ctx, env } = fixture()
  const ref = { repo: "example/demo", number: 17 }
  const pr = { ...ref, id: "PR", viewer: "viewer", headSha: state.head, baseSha: "base", state: "OPEN" }
  const calls = []
  let latest = pr
  const rpc = async (method, input) => {
    if (method === "githubViewedFiles") return { ok: true, files: { "a.ts": "UNVIEWED" } }
    if (method === "githubPullRequest") return { status: "ok", pr: latest }
    calls.push([method, input])
    return { ok: true }
  }
  const review = diffReview(
    rpc,
    { ...binding, tab: "changes/example/demo/17" },
    pr,
    ctx,
    () => {},
    () => {},
  )
  const active = () => true
  const mark = { prId: "PR", path: "a.ts", viewed: true }
  const comment = { ...ref, commitId: pr.headSha, line: 1, path: "a.ts", side: "RIGHT", body: "Please check" }
  await expect(review("githubSetViewed", mark, active)).rejects.toThrow()
  await review("githubViewedFiles", ref, active)
  for (const change of [{ viewer: "other" }, { headSha: "new" }, { baseSha: "different" }]) {
    latest = { ...pr, ...change }
    expect((await review("githubSetViewed", mark, active)).ok).toBe(false)
    expect((await review("githubCommentLines", comment, active)).ok).toBe(false)
  }
  latest = pr
  env.confirm = () => false
  await review("githubCommentLines", comment, active)
  expect(calls).toEqual([])
  env.confirm = () => true
  await review("githubCommentLines", comment, active)
  await review("githubSetViewed", mark, active)
  expect(calls.map(([name]) => name)).toEqual(["githubCommentLines", "githubSetViewed"])
})
