import { expect, test } from "bun:test"
import { changesReads } from "../../gui/changes-reads"
import { diffReview } from "../../gui/changes-review"

const head = "a".repeat(40)
const ref = { repo: "example/demo", number: 17 }
const pr = { ...ref, id: "PR", viewer: "viewer", headSha: head, base: "main" }
const binding = { directory: "/repo", sessionId: "one", tab: "changes/example/demo/17" }
const comment = { ...ref, path: "a.ts", commitId: head, body: "Note", line: 1, side: "RIGHT" }
const mark = { prId: "PR", path: "a.ts", viewed: true }
const marks = { ok: true, output: "", files: { "a.ts": "UNVIEWED" } }

/** A PR tab that shows GitHub's own diff, with one file in it. `answers` replace what the server says. */
async function open(answers = {}) {
  const calls = []
  const replies = []
  const env = { panel: "visible" }
  const rpc = async (method, input) => {
    calls.push(method)
    if (answers[method]) return answers[method](input)
    if (method === "githubPrFiles") return { ok: true, headSha: head, files: [{ path: "a.ts" }] }
    if (method === "githubViewedFiles") return marks
    return method === "githubPullRequest" ? { status: "ok", pr } : { ok: true, output: "" }
  }
  const ctx = {
    services: {
      Sessions: { Routed: () => ({ id: "one", directory: "/repo", serverId: "local" }) },
      Layout: { PanelState: () => env.panel },
    },
  }
  const bind = () =>
    changesReads(rpc, binding, (reply) => !!replies.push(reply), {
      review: diffReview(rpc, binding, pr, ctx, () => {}),
    })
  let page = bind()
  let id = 0
  const ask = async (method, input) => {
    const own = ++id
    await page.receive({ kind: "read", sessionId: "one", id: own, method, input })
    return replies.find((reply) => reply.id === own)
  }
  await ask("githubPrFiles", ref)
  /** Leaves the tab and opens it again. */
  const reopen = () => {
    page.close()
    page = bind()
    return ask("githubPrFiles", ref)
  }
  return { ask, calls, env, reopen, sent: () => calls.filter((name) => name === "githubCommentLines").length }
}
const unsent = (why) => ({
  value: { ok: false, output: expect.stringMatching(new RegExp(`^The comment wasn't sent\\. .*${why}`)) },
})

test("a comment needs its file in the diff on screen, not the viewed marks", async () => {
  const { ask, sent } = await open({ githubViewedFiles: () => ({ ok: false, output: "Rate limited", files: {} }) })
  await ask("githubViewedFiles", ref)
  expect(await ask("githubCommentLines", { ...comment, path: "secret.ts" })).toMatchObject(unsent("diff on screen"))
  expect(await ask("githubCommentLines", { ...comment, commitId: "b".repeat(40) })).toMatchObject(unsent("new commits"))
  expect(sent()).toBe(0)
  expect(await ask("githubCommentLines", comment)).toMatchObject({ value: { ok: true } })
  expect(sent()).toBe(1)
})

test("viewed marks that arrive while another tab covers this one still count", async () => {
  const reading = Promise.withResolvers()
  const { ask, calls, env } = await open({ githubViewedFiles: () => reading.promise })
  const read = ask("githubViewedFiles", ref)
  env.panel = "listed"
  reading.resolve(marks)
  await read
  env.panel = "visible"
  expect(await ask("githubSetViewed", mark)).toMatchObject({ value: { ok: true } })
  expect(calls.filter((name) => name === "githubViewedFiles")).toHaveLength(1)
})

test("marking a file reads marks that failed again, and says why if that fails too", async () => {
  let answer = { ok: false, output: "Rate limited", files: {} }
  const { ask, calls } = await open({ githubViewedFiles: () => answer })
  await ask("githubViewedFiles", ref)
  const refused = await ask("githubSetViewed", mark)
  expect(refused.value).toEqual({ ok: false, output: "Loom couldn't read which files are viewed. Rate limited" })
  answer = marks
  const other = await ask("githubSetViewed", { ...mark, path: "secret.ts" })
  expect(other.value.output).toContain("doesn't list this file")
  expect(calls).not.toContain("githubSetViewed")
  expect(await ask("githubSetViewed", mark)).toMatchObject({ value: { ok: true } })
})

test.each([
  ["GitHub can't be reached", () => ({ status: "error", message: "error connecting to api.github.com" }), "connecting"],
  ["the GitHub CLI is signed out", () => ({ status: "logged-out" }), "signed out"],
  ["the server can't be reached", () => Promise.reject(Error("Offline")), "couldn't check"],
  ["the PR has another base", () => ({ status: "ok", pr: { ...pr, base: "release" } }), "PR changed"],
])("nothing is posted when %s, and the reply says so", async (_, answer, why) => {
  const { ask, sent } = await open({ githubPullRequest: answer })
  expect(await ask("githubCommentLines", comment)).toMatchObject(unsent(why))
  expect(sent()).toBe(0)
})

test("a PR tab names a new account before it posts from it, whatever the diff was opened with", async () => {
  let viewer = "viewer"
  const { ask, reopen, sent } = await open({ githubPullRequest: () => ({ status: "ok", pr: { ...pr, viewer } }) })
  viewer = "second"
  expect(await ask("githubCommentLines", comment)).toMatchObject(unsent("signed in as second now, not viewer"))
  expect(sent()).toBe(0)
  expect(await ask("githubCommentLines", comment)).toMatchObject({ value: { ok: true } })
  // An account that changes while the tab is away is named as well.
  viewer = "third"
  await reopen()
  expect(await ask("githubCommentLines", comment)).toMatchObject(unsent("signed in as third now, not second"))
  viewer = ""
  expect(await ask("githubCommentLines", comment)).toMatchObject(unsent("verify your GitHub account"))
  expect(sent()).toBe(1)
})

test("only a comment whose reply was lost may have been posted", async () => {
  const { ask, sent } = await open({ githubCommentLines: () => Promise.reject(Error("Offline")) })
  const { value } = await ask("githubCommentLines", comment)
  expect(value.output).toStartWith("GitHub didn't confirm the comment.")
  expect(sent()).toBe(1)
})

for (const ok of [true, false])
  test(`a comment still on its way isn't sent again from its reopened tab, and can be after it ${ok ? "posted" : "failed"}`, async () => {
    const posting = Promise.withResolvers()
    const { ask, reopen, sent } = await open({ githubCommentLines: () => posting.promise })
    const first = ask("githubCommentLines", comment)
    await Bun.sleep(0)
    await reopen()
    const same = ask("githubCommentLines", comment)
    // The answer to the first arriving meanwhile doesn't let the second through.
    posting.resolve({ ok, output: "" })
    expect(await same).toMatchObject(unsent("still being posted"))
    await first
    expect(sent()).toBe(1)
    await ask("githubCommentLines", comment)
    expect(sent()).toBe(2)
  })

test("other text or other lines go out from a reopened tab while a comment is on its way", async () => {
  const posting = Promise.withResolvers()
  const { ask, reopen, sent } = await open({ githubCommentLines: () => posting.promise })
  const first = ask("githubCommentLines", comment)
  await Bun.sleep(0)
  await reopen()
  const others = [ask("githubCommentLines", { ...comment, body: "Another" })]
  await Bun.sleep(0)
  await reopen()
  others.push(ask("githubCommentLines", { ...comment, line: 2 }))
  await Bun.sleep(0)
  expect(sent()).toBe(3)
  posting.resolve({ ok: true, output: "" })
  await Promise.all([first, ...others])
})
