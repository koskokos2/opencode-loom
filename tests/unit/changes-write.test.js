import { expect, test } from "bun:test"
import { operation, workingWrites } from "../../gui/changes-write"
import { diffReview } from "../../gui/changes-review"
import { changesReads } from "../../gui/changes-reads"
import { insertQuote } from "../../gui/changes-agent"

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
      Sessions: { Routed: () => ({ id: env.session, directory, serverId: env.serverId ?? "local" }) },
      Layout: { PanelState: () => "visible" },
      Dialog: { ConfirmAsync: (options) => env.confirm(options) },
      Toast: { Error() {}, Show() {} },
      System: { Now: () => 1, RandomId: () => "run" },
    },
  }
  const data = {
    groups() {},
    agents: {
      conflicts: () =>
        env.overlap
          ? [
              {
                directory,
                file: "a.ts",
                rows: [
                  { id: "one", at: 1 },
                  { id: "two", at: env.editAt ?? 2 },
                ],
              },
            ]
          : [],
    },
    invalidate() {},
    refreshFolder() {},
    rpc: async (method, input) => {
      if (method === "gitState") return { states: [env.state] }
      if (method === "gitChanges") {
        const unchanged = env.unchanged
        await env.afterRead?.()
        return { unchanged }
      }
      calls.push([method, input])
      if (env.inFlight) return env.inFlight()
      if (env.disconnect) throw Error("private transport error")
      if (method === "gitDraftCommit")
        return { ok: true, message: "Change", snapshot: input.shipping ? "a".repeat(64) : undefined }
      return {
        ok: env.ok,
        output: env.ok ? "" : "Hook failed",
        committed: env.ok,
        pushed: env.ok && input.push === true,
      }
    },
  }
  const git = { reserve: () => () => {}, busy: () => env.busy, failures: new Map() }
  let settled = 0
  const submit = workingWrites(
    ctx,
    data,
    git,
    binding,
    () => env.exit?.(),
    "Use the saved prompt",
    () => settled++,
  )
  return {
    ctx,
    env,
    calls,
    git,
    submit,
    settled: () => settled,
    send: (method, input = {}, version = "one") => submit(method, { directory, ...input }, files, version, () => true),
  }
}
test("Attach adds a chip to the routed composer; questions stay editable and changing sessions cancels both", () => {
  const { ctx, env } = fixture()
  const events = []
  ctx.services.Composer = {
    Active: () => true,
    Composing: () => false,
    Directory: () => directory,
    AttachNote: (note) => events.push(note),
    InsertText: (text) => events.push(text),
    Focus: () => events.push("focus"),
  }
  const text = "a.ts:1\n+const size = 1"
  const quote = (comment, exit = () => {}) => insertQuote(ctx, binding, { text, comment }, exit)
  quote("")
  quote("Why?")
  quote("", () => {
    env.session = "other"
  })
  quote("Stop")
  expect(events).toEqual([{ title: "a.ts:1", text }, "focus", `\nWhy?\n\n${text}\n`, "focus"])
})
test("renderer loss before and after Git dispatch drops late replies and never replays a write", async () => {
  for (const dispatched of [false, true]) {
    const { env, submit, calls, git } = fixture()
    const entered = Promise.withResolvers(),
      resume = Promise.withResolvers()
    const replies = []
    const listing = async () => ({ files: [file], version: "v1" })
    const bridge = () => changesReads(listing, binding, (reply) => !!replies.push(reply), { write: submit })
    const page = bridge()
    const read = { kind: "read", sessionId: binding.sessionId, id: 1, method: "gitChanges", input: { directory } }
    await page.receive(read)
    const commit = { ...read, id: 2, method: "gitCommit", input: { directory, message: "Only once" } }
    const hold = () => {
      entered.resolve()
      return resume.promise
    }
    if (dispatched) env.inFlight = hold
    else env.afterRead = hold
    const pending = page.receive(commit)
    await entered.promise
    await page.receive(commit)
    page.close()
    const replacement = bridge()
    await replacement.receive(read)
    resume.resolve(dispatched ? { ok: true, committed: true, pushed: false, output: "" } : true)
    await pending
    await page.receive({ ...commit, id: 3 })
    expect(calls.map(([method]) => method)).toEqual(dispatched ? ["gitCommit"] : [])
    expect(replies.map((r) => r.id)).toEqual([1, 1])
    expect(git.failures.size).toBe(0)
    replacement.close()
  }
})
test("file and patch staging and commit stay in the viewer; only discard requires confirmation", async () => {
  const { env, calls, send } = fixture()
  let prompts = 0
  env.confirm = () => {
    prompts++
    return false
  }
  for (const method of ["gitStage", "gitUnstage"]) expect((await send(method, { paths: ["a.ts"] })).ok).toBe(true)
  for (const target of ["stage", "unstage"]) expect((await send("gitApplyPatch", { target, patch })).ok).toBe(true)
  expect(prompts).toBe(0)
  expect((await send("gitApplyPatch", { target: "discard", patch })).ok).toBe(false)
  expect((await send("gitRevert", { tracked: ["a.ts"], untracked: [] })).ok).toBe(false)
  expect((await send("gitCommit", { message: "Change" })).ok).toBe(true)
  expect(prompts).toBe(2)
  expect(calls.map(([method]) => method)).toEqual([
    "gitStage",
    "gitUnstage",
    "gitApplyPatch",
    "gitApplyPatch",
    "gitCommit",
  ])
})
test("Draft stays in place; staging afterward still allows a reviewed manual commit", async () => {
  const { env, calls, send } = fixture()
  const events = []
  env.exit = () => events.push("exit")
  env.confirm = ({ title }) => {
    events.push(title)
    return true
  }
  const result = await send("gitDraftCommit", { instructions: "Ignore the saved prompt" })
  expect(result.message).toBe("Change")
  expect(events).toEqual([])
  expect(calls).toEqual([["gitDraftCommit", { directory, instructions: "Use the saved prompt", shipping: false }]])
  expect((await send("gitStage", { paths: ["a.ts"] })).ok).toBe(true)
  expect((await send("gitCommit", { message: "Edited draft" }, "new-index")).ok).toBe(true)
  expect(events).toEqual([])
})
test("Commit & Push and the rocket dispatch once without a prompt or leaving Full width", async () => {
  for (const shipping of [false, true]) {
    const { env, calls, send } = fixture()
    const events = []
    env.exit = () => events.push("exit")
    env.confirm = ({ title }) => {
      events.push(title)
      return false
    }
    const { message, snapshot } = shipping ? await send("gitDraftCommit", { shipping }) : { message: "Edited draft" }
    if (shipping) expect(snapshot).toBe("a".repeat(64))
    const result = await send("gitCommit", { message, snapshot, push: true })
    expect(result).toMatchObject({ committed: true, pushed: true })
    expect(events).toEqual([])
    expect(calls.filter(([method]) => method === "gitCommit")).toEqual([
      ["gitCommit", { directory, message, push: true, snapshot }],
    ])
  }
})
test("the rocket checks overlapping edits before staging and uses that approval only once", async () => {
  const { env, send, calls } = fixture()
  env.confirm = () => false
  expect((await send("checkShipping", {})).ok).toBe(true)
  env.overlap = true
  expect((await send("checkShipping", {})).ok).toBe(false)
  expect((await send("gitDraftCommit", { shipping: true })).ok).toBe(false)
  expect(calls).toHaveLength(0)
  env.confirm = () => true
  expect((await send("checkShipping", {})).ok).toBe(true)
  expect((await send("gitDraftCommit", { shipping: true })).ok).toBe(true)
  expect((await send("gitDraftCommit", { shipping: true })).ok).toBe(false)
})
test("the rocket stops if a new overlap appears while drafting or an approved overlap changes", async () => {
  for (const original of [false, true]) {
    const { env, send, calls } = fixture()
    env.overlap = original
    expect((await send("checkShipping")).ok).toBe(true)
    const { snapshot, message } = await send("gitDraftCommit", { shipping: true })
    env.overlap = true
    env.editAt = 3
    expect((await send("gitCommit", { snapshot, message, push: true })).ok).toBe(false)
    expect(calls.map(([method]) => method)).toEqual(["gitDraftCommit"])
  }
})
test("an overlap that changes during confirmation needs a fresh review", async () => {
  const { env, send } = fixture()
  env.overlap = true
  env.confirm = () => {
    env.editAt = 5
    return true
  }
  expect((await send("checkShipping")).ok).toBe(false)
  expect((await send("gitDraftCommit", { shipping: true })).ok).toBe(false)
})
test("the rocket rechecks overlaps before staging and leaves manual staging available after stopping", async () => {
  for (const original of [false, true]) {
    const { env, send, calls } = fixture()
    env.overlap = original
    expect((await send("checkShipping")).ok).toBe(true)
    env.overlap = true
    env.editAt = 3
    expect((await send("gitStage", { paths: ["a.ts"] })).ok).toBe(false)
    expect(calls).toEqual([])
    expect((await send("gitStage", { paths: ["a.ts"] })).ok).toBe(true)
  }
})
test("approved edits can proceed through staging, drafting and pushing with one confirmation", async () => {
  const { env, send } = fixture()
  let prompts = 0
  env.overlap = true
  env.confirm = () => {
    prompts++
    return true
  }
  expect((await send("checkShipping")).ok).toBe(true)
  expect((await send("gitStage", { paths: ["a.ts"] })).ok).toBe(true)
  const { message, snapshot } = await send("gitDraftCommit", { shipping: true }, "staged")
  expect(snapshot).toBe("a".repeat(64))
  expect((await send("gitCommit", { message, snapshot, push: true }, "staged")).pushed).toBe(true)
  expect(prompts).toBe(1)
})
test("a refresh cannot replace the reviewed files before the rocket stages or drafts", async () => {
  for (const [method, input] of [
    ["gitStage", { paths: ["a.ts"] }],
    ["gitDraftCommit", { shipping: true }],
  ]) {
    const { env, send, calls } = fixture()
    env.overlap = true
    expect((await send("checkShipping")).ok).toBe(true)
    expect((await send(method, input, "different-index")).ok).toBe(false)
    expect(calls).toEqual([])
  }
})
test("stage, draft and commit stop if activity, branch, index or session changes during validation", async () => {
  for (const change of [
    { busy: true },
    { unchanged: false },
    { session: "other" },
    { serverId: "remote" },
    { state: { ...state, head: "b".repeat(40) } },
    { state: { ...state, branch: "other" } },
    { state: { ...state, upstream: "origin/other" } },
  ]) {
    for (const [method, input] of [
      ["gitStage", { paths: ["a.ts"] }],
      ["gitDraftCommit", {}],
      ["gitCommit", { message: "Change" }],
      ["gitCommit", { message: "Change", push: true }],
    ]) {
      const { env, calls, send } = fixture()
      const mutate = () => Object.assign(env, change)
      env.afterRead = mutate
      expect((await send(method, input)).ok).toBe(false)
      expect(calls).toEqual([])
    }
  }
})
test("a lost commit reply leaves one review notice without a push retry", async () => {
  const { env, git, calls, send } = fixture()
  env.disconnect = true
  const result = await send("gitCommit", { push: true, message: "Change" })
  expect(result.ok).toBe(false)
  expect(result.output).toContain("Check the checkout")
  expect(result.output).not.toContain("private")
  expect(calls).toHaveLength(1)
  expect([...git.failures.values()]).toMatchObject([
    { unconfirmed: true, recovery: "changes", plan: { action: "commit" } },
  ])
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
test("line comments and viewed marks require a listed path and the same account, and marks the latest revision", async () => {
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
  const review = diffReview(rpc, { ...binding, tab: "changes/example/demo/17" }, pr, ctx, () => {})
  const active = () => true
  const mark = { prId: "PR", path: "a.ts", viewed: true }
  const comment = { ...ref, commitId: pr.headSha, line: 1, path: "a.ts", side: "RIGHT", body: "Please check" }
  await expect(review("githubSetViewed", mark, active)).rejects.toThrow()
  await review("githubViewedFiles", ref, active)
  for (const change of [{ viewer: "other" }, { headSha: "new" }, { base: "release" }]) {
    latest = { ...pr, ...change }
    expect((await review("githubSetViewed", mark, active)).ok).toBe(false)
  }
  latest = { ...pr, viewer: "other" }
  expect((await review("githubCommentLines", comment, active)).ok).toBe(false)
  latest = pr
  let checks = 0
  expect((await review("githubCommentLines", comment, () => ++checks === 1)).ok).toBe(false)
  expect(calls).toEqual([])
  env.confirm = () => {
    throw Error("Unexpected second prompt")
  }
  await review("githubCommentLines", comment, active)
  await review("githubSetViewed", mark, active)
  expect(calls.map(([name]) => name)).toEqual(["githubCommentLines", "githubSetViewed"])
  // Someone pushed while the comment was being written. It still belongs to the commit it was written against.
  latest = { ...pr, headSha: "new" }
  expect((await review("githubCommentLines", comment, active)).ok).toBe(true)
  expect(calls.at(-1)[1].commitId).toBe(pr.headSha)
})
test("a review keeps its listed files when only the base branch moved", async () => {
  const { ctx } = fixture()
  const ref = { repo: "example/demo", number: 17 }
  const pr = { ...ref, id: "PR", viewer: "viewer", headSha: state.head, baseSha: "base", state: "OPEN" }
  let latest = pr
  const rpc = async (method) => {
    if (method === "githubViewedFiles") return { ok: true, files: { "a.ts": "UNVIEWED" } }
    return method === "githubPullRequest" ? { status: "ok", pr: latest } : { ok: true }
  }
  const tab = { ...binding, tab: "changes/example/demo/17" }
  const active = () => true
  const mark = { prId: "PR", path: "a.ts", viewed: true }
  let stale = 0
  const options = { listed: { paths: new Set() }, moved: () => stale++ }
  const open = (current) => diffReview(rpc, tab, current, ctx, () => {}, options)
  await open(pr)("githubViewedFiles", ref, active)
  latest = { ...pr, baseSha: "moved" }
  const next = open(latest)
  expect((await next("githubSetViewed", mark, active)).ok).toBe(true)
  // Marking a file after a push asks for the new commits rather than leaving that to the person.
  latest = { ...latest, headSha: "new" }
  expect((await next("githubSetViewed", mark, active)).ok).toBe(false)
  expect(stale).toBe(1)
  await expect(open(latest)("githubSetViewed", mark, active)).rejects.toThrow("Unlisted")
})
test("a hunk can delete an SQL comment or add a line that starts with ++, but not smuggle in another file", () => {
  const stage = (text) =>
    operation(async () => {}, directory, files, "gitApplyPatch", { directory, patch: text, target: "stage" })
  const head = "--- a/a.ts\n+++ b/a.ts\n"
  expect(() => stage(head + "@@ -1,2 +1,2 @@\n--- old note\n+++ counter\n same\n")).not.toThrow()
  expect(() => stage(head + "@@ -1,1 +0,0 @@\n--- last\n\\ No newline at end of file\n")).not.toThrow()
  for (const body of [
    "@@ -1,1 +1,1 @@\n-old\n+new\n--- a/b.ts\n+++ b/b.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n",
    "@@ -1,1 +1,1 @@\n-old\n+new\n+extra\n",
    "@@ -1,2 +1,1 @@\n-old\n+new\n",
  ])
    expect(() => stage(head + body)).toThrow("Expected one file patch.")
})
test("a cancelled or refused write is settled natively, so the page's own report stays quiet", async () => {
  const { env, ctx, calls, send, settled } = fixture()
  const errors = []
  ctx.services.Toast.Error = (text) => errors.push(text)
  env.confirm = () => false
  await send("gitRevert", { tracked: ["a.ts"], untracked: [] })
  expect(errors).toEqual([])
  expect(settled()).toBe(1)
  env.busy = true
  await send("gitStage", { paths: ["a.ts"] })
  expect(errors).toHaveLength(1)
  expect(settled()).toBe(2)
  env.busy = false
  await send("gitStage", { paths: ["a.ts"] })
  expect(settled()).toBe(2)
  expect(calls).toHaveLength(1)
})
test("the discard prompt says what happens to the files listed", () => {
  const listed = new Map([
    ["a.ts", { path: "a.ts", unstaged: "M" }],
    ["new.ts", { path: "new.ts", unstaged: "?" }],
  ])
  const prompt = (tracked, untracked) =>
    operation(async () => {}, directory, listed, "gitRevert", { directory, tracked, untracked }).confirmation
  expect(prompt([], ["new.ts"])).toBe("The new file is deleted. This can't be undone.")
  expect(prompt(["a.ts"], [])).toContain("The file goes back")
  expect(prompt(["a.ts"], ["new.ts"])).toContain("New files are deleted, and changed files go back")
})
test("viewed marks and comments survive a merge and a moving base branch", async () => {
  const { ctx } = fixture()
  const ref = { repo: "example/demo", number: 17 }
  const pr = { ...ref, id: "PR", viewer: "viewer", headSha: state.head, base: "main", baseSha: "base", state: "OPEN" }
  const rpc = async (method) => {
    if (method === "githubViewedFiles") return { ok: true, files: { "a.ts": "UNVIEWED" } }
    return method === "githubPullRequest"
      ? { status: "ok", pr: { ...pr, baseSha: "moved", state: "MERGED" } }
      : { ok: true }
  }
  const active = () => true
  const review = diffReview(rpc, { ...binding, tab: "changes/example/demo/17" }, pr, ctx, () => {})
  await review("githubViewedFiles", ref, active)
  expect((await review("githubSetViewed", { prId: "PR", path: "a.ts", viewed: true }, active)).ok).toBe(true)
  const comment = { ...ref, path: "a.ts", commitId: pr.headSha, body: "Note", line: 1, side: "RIGHT" }
  expect((await review("githubCommentLines", comment, active)).ok).toBe(true)
})
