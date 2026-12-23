import { expect, test } from "bun:test"
import { changesReads } from "../../gui/changes-reads"
import { lateMessages } from "../../gui/changes-late"
import { pageToasts } from "../../gui/changes-toasts"

const tab = { sessionId: "one", directory: "/repo", tab: "changes" }

function fixture() {
  const toasts = []
  const sent = []
  const env = { shown: undefined }
  const ctx = { services: { Toast: { Show: (toast) => toasts.push(toast.title) } } }
  const late = lateMessages(ctx, (binding, message) => {
    if (JSON.stringify(env.shown) !== JSON.stringify(binding)) return false
    return !!sent.push(message)
  })
  return { late, env, toasts, sent }
}

test("a draft that finishes after its tab was left comes back to that tab only", async () => {
  const { late, env, toasts, sent } = fixture()
  const drafting = Promise.withResolvers()
  const page = changesReads(
    async () => ({ files: [], version: "v1" }),
    tab,
    () => true,
    {
      write: () => drafting.promise,
      late: (method, input, value) => late.arrived(tab, method, input, value),
    },
  )
  const input = { directory: "/repo", typed: "wip" }
  const running = page.receive({ kind: "read", sessionId: "one", id: 1, method: "gitDraftCommit", input })
  page.close()
  env.shown = { ...tab, sessionId: "two" }
  drafting.resolve({ ok: true, message: "Add search", output: "" })
  await running
  for (const other of [env.shown, { ...tab, directory: "/other" }, { ...tab, tab: "changes/acme/web/7" }]) {
    env.shown = other
    late.deliver(other)
  }
  expect(sent).toEqual([])
  env.shown = tab
  late.deliver(tab)
  late.deliver(tab)
  expect(sent).toEqual([{ kind: "lateMessage", message: "Add search", typed: "wip" }])
  expect(toasts).toEqual([])
})

test("a question taken as its tab was left isn't offered there again", async () => {
  const { late, env, toasts, sent } = fixture()
  const ask = async (taken) => {
    const replies = []
    const page = changesReads(
      async () => ({}),
      tab,
      (reply) => !!replies.push(reply),
      {
        quote: () => {
          page.close()
          return taken
        },
        late: (method, input, value) => late.arrived(tab, method, input, value),
      },
    )
    const input = { text: "a.ts", comment: "Why?", path: "a.ts" }
    await page.receive({ kind: "read", sessionId: "one", id: 1, method: "attachQuote", input })
    expect(replies).toEqual([])
  }
  env.shown = tab
  await ask(false)
  expect(sent).toEqual([])
  await ask(true)
  expect(sent).toEqual([{ kind: "lateComment", text: "Why?", to: "agent", path: "a.ts" }])
  expect(toasts).toEqual([])
})

test("a rocket left while drafting says it stopped and keeps the draft", () => {
  const { late, env, toasts, sent } = fixture()
  late.arrived(tab, "gitDraftCommit", { shipping: true, typed: "" }, { ok: true, message: "Ship", snapshot: "a" })
  expect(toasts).toEqual(["Commit & Push stopped"])
  env.shown = tab
  late.deliver(tab)
  expect(sent).toMatchObject([{ message: "Ship", typed: "" }])
})

test("a commit that finishes after its tab was left clears the message it used", () => {
  const { late, env, toasts, sent } = fixture()
  late.arrived(tab, "gitCommit", { message: "Done" }, { ok: true, committed: true, pushed: true })
  late.arrived({ ...tab, sessionId: "two" }, "gitCommit", { message: "No" }, { ok: false, committed: false })
  env.shown = tab
  late.deliver(tab)
  expect(sent).toEqual([{ kind: "lateMessage", message: "", typed: "Done" }])
  expect(toasts).toEqual(["Committed and pushed"])
})

test("a PR comment that posts after its tab was left is reported as sent, and a failed one isn't", () => {
  const { late, env, toasts, sent } = fixture()
  const pr = { ...tab, tab: "changes/acme/web/7" }
  const place = { path: "a.ts", line: 3, side: "RIGHT", startLine: 2, startSide: "LEFT" }
  late.arrived(pr, "githubCommentLines", { number: 7, body: "Why?", ...place }, { ok: true })
  late.arrived({ ...pr, sessionId: "two" }, "githubCommentLines", { number: 7, body: "No" }, { ok: false, output: "" })
  for (const shown of [{ ...pr, sessionId: "two" }, tab, pr]) {
    env.shown = shown
    late.deliver(shown)
  }
  expect(sent).toEqual([{ kind: "lateComment", text: "Why?", ...place }])
  expect(toasts).toEqual(["Commented on PR #7"])
})

test("a PR comment GitHub never confirmed is mentioned after its tab was left", () => {
  const { late, toasts, sent } = fixture()
  const lost = { ok: false, output: "GitHub didn't confirm the comment. It may have been posted." }
  late.arrived({ ...tab, tab: "changes/acme/web/7" }, "githubCommentLines", { number: 7, body: "Why?" }, lost)
  expect(toasts).toEqual(["No confirmation from GitHub"])
  expect(sent).toEqual([])
})

test("only the latest tabs' messages are kept", () => {
  const { late, env, sent } = fixture()
  for (let i = 0; i < 30; i++)
    late.arrived({ ...tab, sessionId: String(i) }, "gitDraftCommit", { typed: "" }, { ok: true, message: `m${i}` })
  for (let i = 0; i < 30; i++) {
    env.shown = { ...tab, sessionId: String(i) }
    late.deliver(env.shown)
  }
  expect(sent.map((message) => message.message)).toEqual(Array.from({ length: 20 }, (_, i) => `m${i + 10}`))
})

test("two comments posted after their tab was left are both settled there", () => {
  const { late, env, sent } = fixture()
  for (const body of ["one", "two"]) late.arrived(tab, "githubCommentLines", { number: 7, body }, { ok: true })
  expect(sent).toEqual([])
  env.shown = tab
  late.deliver(tab)
  late.deliver(tab)
  expect(sent).toEqual([
    { kind: "lateComment", text: "one" },
    { kind: "lateComment", text: "two" },
  ])
})

test("a draft of changes committed meanwhile is left out, and the rocket says it stopped", () => {
  const { late, env, toasts, sent } = fixture()
  const outdated = { ok: true, message: "Old", outdated: true }
  late.arrived(tab, "gitDraftCommit", { typed: "" }, outdated)
  late.arrived(tab, "gitDraftCommit", { typed: "", shipping: true }, outdated)
  env.shown = tab
  late.deliver(tab)
  expect(sent).toEqual([])
  expect(toasts).toEqual(["Draft left out", "Commit & Push stopped"])
})

test("a commit in a folder drops the drafts waiting there, and nothing else", () => {
  const { late, env, sent } = fixture()
  const two = { ...tab, sessionId: "two" }
  const other = { ...tab, directory: "/other" }
  for (const at of [tab, two, other]) late.arrived(at, "gitDraftCommit", { typed: "" }, { ok: true, message: "Old" })
  late.arrived(two, "attachQuote", { comment: "Why?", path: "a.ts" }, true)
  late.committed("/repo")
  for (const at of [tab, two, other]) {
    env.shown = at
    late.deliver(at)
  }
  expect(sent.map((message) => message.kind)).toEqual(["lateComment", "lateMessage"])
})

test("Use draft reaches its folder after its page is gone, in whichever session shows it", () => {
  const { late, env, toasts, sent } = fixture()
  const notice = []
  const ctx = { services: { Toast: { Show: (toast) => notice.push(toast), Error: (text) => toasts.push(text) } } }
  const show = pageToasts(ctx, {
    failed() {},
    send: () => false,
    useDraft: (directory, message) => late.use(directory, message, env.shown),
  })
  show(tab, { title: "Drafted", id: "1", actions: ["Use draft"], draft: "Add search" })
  env.shown = { ...tab, directory: "/other" }
  notice[0].actions[0].run()
  expect(toasts).toEqual(["Draft kept"])
  for (const at of [env.shown, { ...tab, tab: "changes/acme/web/7" }]) {
    env.shown = at
    late.deliver(at)
  }
  expect(sent).toEqual([])
  env.shown = { ...tab, sessionId: "two" }
  late.deliver(env.shown)
  late.deliver(env.shown)
  expect(sent).toEqual([{ kind: "useDraft", message: "Add search" }])
  notice[0].actions[0].run()
  expect(sent).toHaveLength(2)
  expect(toasts).toEqual(["Draft kept"])
})
