import { expect, test } from "bun:test"
import { confirmed, reviewWrites, unconfirmed } from "../../gui/pr-write"
import { compose, resolve, edit, suggestion } from "../../gui/pr-comments"
import { decision } from "../../gui/pr-decisions"
import { reviewPrompt, reviewDraft } from "../../gui/pr-handoff"

const comment = {
  id: "comment",
  author: "viewer",
  body: "```suggestion\nnew\n```",
  canDelete: true,
  canEdit: true,
  url: "https://github.com/example/demo/pull/17",
}
const thread = {
  id: "thread",
  replyTo: 3,
  path: "read.ts",
  line: 2,
  originalLine: 2,
  diffHunk: "@@ -2 +2 @@\n-old\n+current",
  comments: [comment],
}
const pr = {
  repo: "example/demo",
  number: 17,
  id: "pr",
  url: "https://github.com/example/demo/pull/17",
  viewer: "viewer",
  headSha: "a".repeat(40),
  base: "main",
  branch: "topic",
  localBranch: "topic",
  state: "OPEN",
  threads: [thread],
  conversation: [comment],
  merge: { canMerge: true },
  checkItems: [],
}
function fixture() {
  const env = { latest: pr }
  const calls = []
  async function rpc(method, input) {
    if (method === "githubPullRequest") return { status: "ok", pr: env.latest }
    calls.push([method, input])
    return { ok: true }
  }
  const writes = reviewWrites(rpc)
  return { env, rpc, calls, submit: (intent, body = "new") => writes.submit(pr, intent, body) }
}
test("Reply & resolve never offers a posted reply for retry if resolution fails", async () => {
  const calls = []
  const rpc = async (method) => {
    calls.push(method)
    if (method === "githubResolveThread") throw Error("lost reply")
    return { ok: true }
  }
  const combined = compose(rpc, pr, thread).alternative
  expect(compose(rpc, pr, { ...thread, resolved: true }).alternative).toBeUndefined()
  expect(compose(rpc, pr).alternative).toBeUndefined()
  const newer = { ...thread, comments: [comment, { ...comment, id: "another", author: "author" }] }
  await expect(combined.write("reply", { ...pr, threads: [newer] })).rejects.toThrow("new reply")
  expect(calls).toEqual([])
  const partial = await combined.write("reply", pr)
  expect(partial.ok).toBe(true)
  expect(partial.output).toContain("Reply posted. Refresh")
  expect(calls).toEqual(["githubReplyThread", "githubResolveThread"])
})
test("PR submission rechecks viewer, revision and base, and sends one form once", async () => {
  const { env, rpc, calls, submit } = fixture()
  const reply = compose(rpc, pr, thread)
  const approve = decision(rpc, pr, false)
  for (const change of [{ viewer: "other" }, { repo: "other/demo" }, { id: "other" }]) {
    env.latest = { ...pr, ...change }
    for (const intent of [reply, approve]) await expect(submit(intent)).rejects.toThrow("changed")
  }
  for (const change of [{ headSha: "new" }, { base: "other" }, { branch: "other" }, { state: "CLOSED" }]) {
    env.latest = { ...pr, ...change }
    await expect(submit(approve)).rejects.toThrow("changed")
  }
  env.latest = { ...pr, baseSha: "new" }
  await submit(approve)
  expect(calls.splice(0).map(([method]) => method)).toEqual(["githubApprovePullRequest"])
  env.latest = pr
  const pending = submit(reply)
  await expect(submit(reply)).rejects.toThrow("already running")
  await pending
  expect(calls).toEqual([["githubReplyThread", { repo: pr.repo, number: 17, replyTo: 3, body: "new" }]])
})
test("edits and deletes fail closed after permission loss, a remote edit or disappearance", async () => {
  const { env, rpc, calls, submit } = fixture()
  for (const conversation of [
    [],
    [{ ...comment, body: "remote" }],
    [{ ...comment, canDelete: false, canEdit: false }],
  ]) {
    env.latest = { ...pr, conversation }
    for (const remove of [true, false])
      await expect(submit(edit(rpc, comment, remove))).rejects.toThrow("comment changed")
  }
  expect(calls).toEqual([])
  env.latest = pr
  await submit(edit(rpc, comment, false, thread))
  expect(calls[0][1]).toEqual({ id: "comment", body: "new", expected: comment.body })
})
test("new replies block resolution and stale code cannot be committed", async () => {
  const { env, rpc, calls, submit } = fixture()
  const action = suggestion(rpc, pr, thread, comment, ["new"])
  env.latest = { ...pr, threads: [{ ...thread, comments: [comment, { id: "other" }] }] }
  await expect(submit(resolve(rpc, thread))).rejects.toThrow("new reply")
  for (const change of [{ merge: { canMerge: false } }, { fork: true }, { threads: [{ ...thread, diffHunk: "" }] }]) {
    env.latest = { ...pr, ...change }
    await expect(submit(action)).rejects.toThrow()
  }
  expect(calls).toEqual([])
  env.latest = pr
  await submit(action)
  expect(calls[0][1]).toMatchObject({
    original: ["current"],
    replacement: ["new"],
    branch: "topic",
    path: "read.ts",
    startLine: 2,
    endLine: 2,
  })
})
test("switching sessions during the agent handoff cancels even a return to the original session", async () => {
  const calls = []
  const event = {
    Connect(fn) {
      this.fire = fn
    },
  }
  const ctx = {
    Disposing: { Connect() {} },
    services: {
      Store: { Value: () => ({ Version: () => 0, Get: () => ({ list: [] }) }) },
      Sessions: { Routed: () => ({ id: "one", directory: "checkout", serverId: "local" }), RoutedChanged: event },
      Layout: { OpenDraft: (d) => calls.push(d) },
      Toast: { Error: (m) => calls.push(m) },
    },
  }
  const read = Promise.withResolvers()
  const draft = reviewDraft(ctx, { rpc: () => read.promise }, () => calls.push("exit"))
  const pending = draft(pr, [thread], true)
  event.fire()
  read.resolve({ status: "ok", pr })
  await pending
  expect(calls).toEqual([])
})
test("Fix accepts either name a checkout gives the PR's branch, but not the base repository's branch", async () => {
  const fork = { ...pr, fork: true, localBranch: "contributor/topic" }
  const attempt = async (shown, git, origin = shown.repo, remotes = [origin]) => {
    const drafts = []
    const errors = []
    globalThis.task = { defer: (fn) => fn() }
    const signal = { Connect() {} }
    const ctx = {
      Disposing: signal,
      services: {
        Store: { Value: () => ({ Version: () => 0, Get: () => ({ list: [] }) }) },
        Sessions: { Routed: () => ({ id: "one", directory: "work", serverId: "local" }), RoutedChanged: signal },
        Layout: { OpenDraft: (d) => drafts.push(d) },
        Toast: { Error: (m) => errors.push(m) },
      },
    }
    const state = { directory: "work", head: shown.headSha, ...git }
    const replies = {
      githubPullRequest: { status: "ok", pr: shown },
      gitState: { states: [state] },
      githubFolderRepos: { repos: { work: origin }, remotes: { work: remotes } },
    }
    await reviewDraft(ctx, { rpc: async (method) => replies[method] }, () => {})(shown, [thread], true)
    expect(drafts.length + errors.length).toBe(1)
    return drafts.length === 1
  }
  expect(await attempt(fork, { branch: "contributor/topic" })).toBe(true)
  expect(await attempt(fork, { branch: "topic", tracking: "contributor/demo:topic" })).toBe(true)
  expect(await attempt(pr, { branch: "topic" })).toBe(true)
  // A link from before a rename keeps the old name, and the folder has the current one.
  const link = { ...pr, repo: "example/before", url: "https://github.com/example/demo/pull/17" }
  expect(await attempt(link, { branch: "topic" }, "example/demo")).toBe(true)
  expect(await attempt(link, { branch: "topic" }, "example/other")).toBe(false)
  const clone = ["contributor/demo", ["contributor/demo", "example/demo"]]
  expect(await attempt(fork, { branch: "topic", upstream: "origin/topic" }, ...clone)).toBe(true)
  expect(await attempt(fork, { branch: "other" }, ...clone)).toBe(false)
  expect(await attempt(fork, { branch: "topic", head: "old" }, ...clone)).toBe(false)
  expect(await attempt(fork, { branch: "topic" }, "contributor/demo", ["contributor/demo", "example/other"])).toBe(
    false,
  )
  expect(await attempt(fork, { branch: "other" })).toBe(false)
  expect(await attempt(fork, { branch: "topic", head: "old" })).toBe(false)
  expect(await attempt(fork, { branch: "topic", tracking: "Example/demo:topic" })).toBe(false)
  expect(await attempt({ ...fork, branch: "main", localBranch: "contributor/main" }, { branch: "main" })).toBe(false)
})
test("agent drafts use saved instructions, fork tracking and the reviewed lines", () => {
  const draft = reviewPrompt(
    { ...pr, localBranch: "contributor/topic" },
    [thread],
    true,
    { branch: "contributor/topic", tracking: "contributor/demo:topic" },
    [{ key: "pr.fixPrompt", text: "Check {{branch}}" }],
  )
  expect(draft).toStartWith("Check contributor/topic")
  expect(draft).toContain("contributor/demo")
  expect(draft).toContain("-current\n+new")
  expect(draft).toContain("comments/3/replies")
  expect(draft).toContain(pr.headSha)
})
test("an older edit must still be editable when its fresh page arrives", async () => {
  const { env, rpc, submit, calls } = fixture()
  env.latest = { ...pr, conversation: [], conversationMore: { comments: "previous" } }
  const lookup = (method, input) =>
    method === "githubOlderConversation"
      ? Promise.resolve({ status: "ok", conversation: [comment] })
      : rpc(method, input)
  await submit(edit(lookup, comment, false))
  expect(calls[0][0]).toBe("githubEditComment")
})

test("your comment can be edited and deleted however far back it is, with the same checks", async () => {
  const { env, rpc, submit, calls } = fixture()
  env.latest = { ...pr, conversation: [], conversationMore: { comments: "20" } }
  let found = comment
  let stuck = false
  const lookup = async (method, input) => {
    if (method !== "githubOlderConversation") return rpc(method, input)
    const page = Number(input.cursors.comments)
    if (stuck) return { status: "ok", conversation: [], more: input.cursors }
    if (page) return { status: "ok", conversation: [], more: { comments: String(page - 1) } }
    return { status: "ok", conversation: [found] }
  }
  await submit(edit(lookup, comment, false))
  await submit(edit(lookup, comment, true))
  expect(calls.map(([method]) => method)).toEqual(["githubEditComment", "githubDeleteComment"])
  for (const change of [{ body: "Changed" }, { canDelete: false }, { author: "someone" }, { id: "other" }]) {
    found = { ...comment, ...change }
    await expect(submit(edit(lookup, comment, true))).rejects.toThrow("changed or can no longer")
  }
  stuck = true
  await expect(submit(edit(lookup, comment, true))).rejects.toThrow("same page")
  expect(calls).toHaveLength(2)
})

test("a comment can be edited after someone else resolved its thread", async () => {
  const { env, rpc, submit, calls } = fixture()
  env.latest = { ...pr, threads: [{ ...thread, resolved: true }] }
  await submit(edit(rpc, comment, false, { ...thread, resolved: false }))
  expect(calls.map(([method]) => method)).toEqual(["githubEditComment"])
})

test("your own newer replies don't stop Resolve or Reply & resolve, but anyone else's does", async () => {
  const mine = { ...comment, id: "mine" }
  const theirs = { ...comment, id: "theirs", author: "author" }
  for (const [newer, allowed] of [
    [[mine], true],
    [[theirs], false],
    [[theirs, mine], false],
  ]) {
    for (const intent of [(rpc) => resolve(rpc, thread), (rpc) => compose(rpc, pr, thread).alternative]) {
      const { env, rpc, submit, calls } = fixture()
      env.latest = { ...pr, threads: [{ ...thread, comments: [comment, ...newer] }] }
      const sent = submit(intent(rpc))
      if (allowed) await sent
      else await expect(sent).rejects.toThrow("A new reply arrived")
      expect(calls.some(([method]) => method === "githubResolveThread")).toBe(allowed)
    }
  }
})
test("a write whose reply was lost is unconfirmed, while a merge keeps its own tracking and a read still fails", async () => {
  const { UNCONFIRMED, UNCONFIRMED_POST, unconfirmed: serverCheck } = require("../../src/github/unconfirmed")
  const rpc = confirmed(async () => {
    throw Error("offline")
  })
  expect(await rpc("githubCommentPullRequest", {})).toEqual({ ok: false, output: UNCONFIRMED_POST })
  expect(await rpc("githubApprovePullRequest", {})).toEqual({ ok: false, output: UNCONFIRMED })
  for (const output of [UNCONFIRMED, UNCONFIRMED_POST, "Couldn't post comment"])
    expect(unconfirmed(output)).toBe(serverCheck(output))
  for (const method of ["githubMergePullRequest", "githubPullRequest"])
    await expect(rpc(method, {})).rejects.toThrow("offline")
  const resolveLost = async (method) =>
    method === "githubResolveThread" ? { ok: false, output: UNCONFIRMED } : { ok: true, output: "" }
  expect(await compose(resolveLost, pr, thread).alternative.write("reply", pr)).toEqual({
    ok: true,
    output: "Reply posted. Refresh to check whether the thread resolved.",
  })
})
