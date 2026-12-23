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
test("a patch that creates a file is taken only for that one new file", () => {
  const listed = new Map([
    ["new.ts", { path: "new.ts", staged: "A" }],
    ["fresh.ts", { path: "fresh.ts", unstaged: "?" }],
    ["a.ts", file],
    ["back.ts", { path: "back.ts", staged: "D", unstaged: "?" }],
  ])
  const send = (body, target) => () =>
    operation(async () => ({ ok: true }), directory, listed, "gitApplyPatch", { directory, patch: body, target })
  const create = (path, hunk = "@@ -0,0 +1 @@\n+x\n") =>
    `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n${hunk}`
  expect(send(create("new.ts"), "unstage")).not.toThrow()
  expect(send(create("new.ts", "@@ -0,0 +1,2 @@\n+x\n+y\n\\ No newline at end of file\n"), "unstage")).not.toThrow()
  expect(send(create("fresh.ts"), "stage")).not.toThrow()
  expect(send(create("back.ts"), "stage")).not.toThrow()
  expect(send("--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n", "stage")).not.toThrow()
  for (const [body, target] of [
    [create("new.ts"), "stage"],
    [create("new.ts"), "discard"],
    [create("fresh.ts"), "unstage"],
    [create("fresh.ts"), "discard"],
    [create("a.ts"), "unstage"],
    [create("a.ts"), "stage"],
    [create("hidden.ts"), "unstage"],
    [create("new.ts") + create("a.ts"), "unstage"],
    [create("new.ts") + patch, "unstage"],
    [create("new.ts", "@@ -0,0 +1 @@\n+x\n+y\n"), "unstage"],
    [create("new.ts").replace("a/new.ts", "a/a.ts"), "unstage"],
    [create("new.ts").replace("b/new.ts\nnew", "b/a.ts\nnew"), "unstage"],
    [create("new.ts").replace("new file mode 100644", "deleted file mode 100644"), "unstage"],
    [create("new.ts").replace("new file mode 100644", "rename from a.ts"), "unstage"],
  ])
    expect(send(body, target)).toThrow()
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
        return { unchanged, truncated: !!env.truncated }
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
  expect(quote("")).toBe(true)
  expect(quote("Why?")).toBe(true)
  const leave = () => {
    env.session = "other"
  }
  expect(quote("", leave)).toBe(false)
  expect(quote("Stop")).toBe(false)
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
for (const shipping of [false, true])
  test(`a commit made during a ${shipping ? "rocket's " : ""}draft marks it as outdated`, async () => {
    const { env, send } = fixture()
    let meanwhile = () => {}
    env.inFlight = async () => {
      meanwhile()
      return { ok: true, message: "Change", snapshot: "a".repeat(64), output: "" }
    }
    expect(await send("gitDraftCommit", { shipping })).not.toHaveProperty("outdated")
    // A folder that can't be read afterwards says nothing about commits.
    meanwhile = () => (env.state = { directory: "elsewhere" })
    expect(await send("gitDraftCommit", { shipping })).not.toHaveProperty("outdated")
    env.state = state
    meanwhile = () => (env.state = { ...state, head: "b".repeat(40) })
    expect(await send("gitDraftCommit", { shipping })).toMatchObject({ ok: true, outdated: true })
    env.inFlight = undefined
    expect((await send("gitCommit", { message: "Change", push: true, snapshot: "a".repeat(64) })).ok).toBe(false)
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
  expect((await send("gitCommit", { ...input, snapshot: "b".repeat(64) })).ok).toBe(false)
  expect(calls).toHaveLength(1)
  env.ok = false
  await send("gitCommit", input)
  expect(git.failures.size).toBe(1)
  env.ok = true
  await send("gitCommit", input)
  expect(git.failures.size).toBe(0)
})
test("the rocket commits its staged snapshot after other files were edited while it drafted", async () => {
  const { env, calls, send } = fixture()
  const { snapshot } = await send("gitDraftCommit", { shipping: true })
  const input = { snapshot, message: "Change", push: true }
  env.unchanged = false
  env.busy = true
  expect((await send("gitCommit", input, "edited")).ok).toBe(false)
  env.busy = false
  env.state = { ...state, head: "b".repeat(40) }
  env.afterRead = undefined
  expect((await send("gitCommit", { message: "Change", push: true }, "edited")).ok).toBe(false)
  env.state = state
  expect(await send("gitCommit", input, "edited")).toMatchObject({ committed: true, pushed: true })
  expect(calls.at(-1)).toEqual(["gitCommit", { directory, ...input }])
})
test("a poll that lists new edits doesn't cancel the rocket's commit", async () => {
  const { env, calls, submit } = fixture()
  let version = "v1"
  const replies = []
  const bridge = changesReads(
    async () => ({ files: [file], version }),
    binding,
    (reply) => !!replies.push(reply),
    {
      write: submit,
    },
  )
  let id = 0
  const send = async (method, input) => {
    await bridge.receive({
      kind: "read",
      sessionId: binding.sessionId,
      id: ++id,
      method,
      input: { directory, ...input },
    })
    return replies.at(-1).value
  }
  await send("gitChanges", {})
  const { snapshot } = await send("gitDraftCommit", { shipping: true })
  version = "v2"
  env.unchanged = false
  await send("gitChanges", {})
  expect(await send("gitCommit", { snapshot, message: "Change", push: true })).toMatchObject({ pushed: true })
  expect(calls.map(([method]) => method)).toEqual(["gitDraftCommit", "gitCommit"])
})
test("files can be staged while a message is drafted, and a refused write says why", async () => {
  const { env, ctx, git, send } = fixture()
  const locks = new Set()
  git.reserve = (path) => {
    if (locks.has(path)) throw new Error("Another Git action is running in this folder.")
    locks.add(path)
    return () => locks.delete(path)
  }
  const errors = []
  ctx.services.Toast.Error = (text) => errors.push(text)
  const drafting = Promise.withResolvers()
  const entered = Promise.withResolvers()
  env.inFlight = () => {
    entered.resolve()
    return drafting.promise
  }
  const draft = send("gitDraftCommit")
  await entered.promise
  env.inFlight = undefined
  expect((await send("gitStage", { paths: ["a.ts"] })).ok).toBe(true)
  // Another action that starts meanwhile keeps its own hold when the draft ends.
  locks.add(directory)
  drafting.resolve({ ok: true, message: "Change" })
  expect((await draft).message).toBe("Change")
  expect(locks.has(directory)).toBe(true)
  expect(await send("gitStage", { paths: ["a.ts"] })).toMatchObject({
    ok: false,
    output: "Another Git action is running in this folder.",
  })
  expect(errors).toEqual(["Another Git action is running in this folder."])
})
test("listed files can be staged, discarded and committed when the list is cut short", async () => {
  const { env, calls, send } = fixture()
  env.truncated = true
  for (const [method, input] of [
    ["gitStage", { paths: ["a.ts"] }],
    ["gitRevert", { tracked: ["a.ts"], untracked: [] }],
    ["gitCommit", { message: "Change" }],
  ])
    expect((await send(method, input)).ok).toBe(true)
  expect(calls).toHaveLength(3)
})
const inDiff = async () => new Set(["a.ts"])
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
  await expect(review("githubSetViewed", { ...mark, path: "other.ts" }, active)).rejects.toThrow("doesn't list")
  await expect(review("githubCommentLines", { ...comment, path: "other.ts" }, active, inDiff)).rejects.toThrow("diff")
  await expect(review("githubCommentLines", comment, active)).rejects.toThrow("diff")
  expect(calls).toEqual([])
  for (const change of [{ headSha: "new" }, { base: "release" }]) {
    latest = { ...pr, ...change }
    await expect(review("githubSetViewed", mark, active)).rejects.toThrow("changed")
  }
  // Both were sent before either refusal could be read, so neither goes out as the other account.
  latest = { ...pr, viewer: "other" }
  const together = [review("githubSetViewed", mark, active), review("githubCommentLines", comment, active, inDiff)]
  for (const write of await Promise.allSettled(together))
    expect(write.reason?.message).toBe("GitHub is signed in as other now, not viewer. Try again to use other.")
  latest = pr
  await expect(review("githubSetViewed", mark, active)).rejects.toThrow("signed in as viewer now, not other")
  let checks = 0
  await expect(review("githubCommentLines", comment, () => ++checks === 1, inDiff)).rejects.toThrow("left")
  expect(calls).toEqual([])
  env.confirm = () => {
    throw Error("Unexpected second prompt")
  }
  await review("githubCommentLines", comment, active, inDiff)
  await review("githubSetViewed", mark, active)
  expect(calls.map(([name]) => name)).toEqual(["githubCommentLines", "githubSetViewed"])
  // Someone pushed while the comment was being written. It still belongs to the commit it was written against.
  latest = { ...pr, headSha: "new" }
  expect((await review("githubCommentLines", comment, active, inDiff)).ok).toBe(true)
  expect(calls.at(-1)[1].commitId).toBe(pr.headSha)
})
test("a review keeps its listed files when only the base branch moved", async () => {
  const { ctx } = fixture()
  const ref = { repo: "example/demo", number: 17 }
  const pr = { ...ref, id: "PR", viewer: "viewer", headSha: state.head, baseSha: "base", state: "OPEN" }
  let latest = pr
  let marks = 0
  const rpc = async (method) => {
    if (method === "githubViewedFiles") return { ok: !!++marks, files: { "a.ts": "UNVIEWED" } }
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
  await expect(next("githubSetViewed", mark, active)).rejects.toThrow("changed")
  expect([stale, marks]).toEqual([1, 1])
  // New commits can bring other files, so the marks are read again.
  expect((await open(latest)("githubSetViewed", mark, active)).ok).toBe(true)
  expect(marks).toBe(2)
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
    ["added.ts", { path: "added.ts", unstaged: "A" }],
  ])
  const prompt = (tracked, untracked) =>
    operation(async () => {}, directory, listed, "gitRevert", { directory, tracked, untracked }).confirmation
  expect(prompt([], ["new.ts"])).toBe("The new file is deleted. This can't be undone.")
  expect(prompt(["added.ts"], [])).toBe("The new file is deleted. This can't be undone.")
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
  expect((await review("githubCommentLines", comment, active, inDiff)).ok).toBe(true)
})
test("a comment on a file goes out while the same file is being marked viewed", async () => {
  const { ctx } = fixture()
  const ref = { repo: "example/demo", number: 17 }
  const pr = { ...ref, id: "PR", viewer: "viewer", headSha: state.head, state: "OPEN" }
  const marking = Promise.withResolvers()
  const sent = []
  const rpc = async (method) => {
    if (method === "githubViewedFiles") return { ok: true, files: { "a.ts": "UNVIEWED" } }
    if (method === "githubPullRequest") return { status: "ok", pr }
    sent.push(method)
    return method === "githubSetViewed" ? marking.promise : { ok: true }
  }
  const active = () => true
  const review = diffReview(rpc, { ...binding, tab: "changes/example/demo/17" }, pr, ctx, () => {})
  await review("githubViewedFiles", ref, active)
  const mark = { prId: "PR", path: "a.ts", viewed: true }
  const comment = { ...ref, path: "a.ts", commitId: pr.headSha, body: "Note", line: 1, side: "RIGHT" }
  const marked = review("githubSetViewed", mark, active)
  await expect(review("githubSetViewed", mark, active)).rejects.toThrow("on its way")
  expect((await review("githubCommentLines", comment, active, inDiff)).ok).toBe(true)
  marking.resolve({ ok: true })
  expect((await marked).ok).toBe(true)
  expect(sent).toEqual(["githubSetViewed", "githubCommentLines"])
})
test("a comment GitHub may have taken is looked for on the PR, and a refused one isn't", async () => {
  const { ctx } = fixture()
  const ref = { repo: "example/demo", number: 17 }
  const pr = { ...ref, id: "PR", viewer: "viewer", headSha: state.head, state: "OPEN" }
  let output = "GitHub didn't confirm the comment."
  let refreshes = 0
  const rpc = async (method) => {
    if (method === "githubViewedFiles") return { ok: true, files: { "a.ts": "UNVIEWED" } }
    return method === "githubPullRequest" ? { status: "ok", pr } : { ok: false, output }
  }
  const tab = { ...binding, tab: "changes/example/demo/17" }
  const review = diffReview(rpc, tab, pr, ctx, () => refreshes++)
  await review("githubViewedFiles", ref, () => true)
  const comment = { ...ref, path: "a.ts", commitId: pr.headSha, body: "Note", line: 1, side: "RIGHT" }
  await review("githubCommentLines", comment, () => true, inDiff)
  expect(refreshes).toBe(1)
  output = "HTTP 422"
  await review("githubCommentLines", comment, () => true, inDiff)
  expect(refreshes).toBe(1)
})
