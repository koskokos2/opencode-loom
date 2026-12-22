import { expect, test } from "bun:test"
import { reviewWrites } from "../../gui/pr-write"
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
  const env = { latest: pr, session: "one", active: true }
  const calls = []
  async function rpc(method, input) {
    if (method === "githubPullRequest") return { status: "ok", pr: env.latest }
    calls.push([method, input])
    return { ok: true }
  }
  const writes = reviewWrites(rpc, () => env.session)
  return { env, rpc, calls, submit: (intent, body = "new") => writes.submit(pr, "one", intent, body, () => env.active) }
}
test("Reply & resolve never offers a posted reply for retry if resolution fails or the session changes", async () => {
  const calls = []
  const rpc = async (method) => {
    calls.push(method)
    if (method === "githubResolveThread") throw Error("lost reply")
    return { ok: true }
  }
  const combined = compose(rpc, pr, thread).alternative
  expect(compose(rpc, pr, { ...thread, resolved: true }).alternative).toBeUndefined()
  expect(compose(rpc, pr).alternative).toBeUndefined()
  const newer = { ...thread, comments: [comment, { ...comment, id: "another" }] }
  await expect(combined.write("reply", { ...pr, threads: [newer] }, () => true)).rejects.toThrow("new reply")
  expect(calls).toEqual([])
  expect(await combined.write("reply", pr, () => false)).toMatchObject({
    ok: true,
    output: "Reply posted. Thread left open.",
  })
  expect(calls).toEqual(["githubReplyThread"])
  const partial = await combined.write("reply", pr, () => true)
  expect(partial.ok).toBe(true)
  expect(partial.output).toContain("Reply posted. Refresh")
  expect(calls.slice(1)).toEqual(["githubReplyThread", "githubResolveThread"])
})
test("PR submission rechecks viewer, revision, base and session, and refuses concurrent submissions", async () => {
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
  const cancelled = submit(reply)
  env.session = "two"
  expect(await cancelled).toBe(false)
  expect(calls).toEqual([])
  env.session = "one"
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
  const late = Promise.withResolvers()
  const pending = submit(edit(() => late.promise, comment, true))
  await Promise.resolve()
  env.session = "other"
  late.resolve({ status: "ok", conversation: [comment] })
  await expect(pending).rejects.toThrow("cancelled")
  expect(calls).toHaveLength(1)
})
