import { expect, test } from "bun:test"
import { branchPrOf, branchReview } from "../../gui/changes-branch"
import { changesReads } from "../../gui/changes-reads"

const directory = "/repo"
const binding = { directory, sessionId: "one", tab: "changes" }
const [head, baseSha] = ["a".repeat(40), "b".repeat(40)]
const ref = { repo: "example/demo", number: 17 }
const pr = { ...ref, branch: "topic", base: "main", id: "PR", state: "open", headSha: head, baseSha }
const viewed = { ...ref, id: "PR", viewer: "viewer", headSha: head, base: "main", baseSha, state: "OPEN" }
const comment = { ...ref, path: "a.ts", commitId: head, body: "Note", line: 1, side: "RIGHT" }
const mark = { prId: "PR", path: "a.ts", viewed: true }

function fixture() {
  const calls = []
  /** @type {any} */
  const env = { commits: { from: baseSha, head, baseSha }, latest: viewed, summary: viewed, tab: "visible" }
  const ctx = {
    services: {
      Sessions: { Routed: () => ({ id: "one", directory, serverId: "local" }) },
      Layout: { PanelState: () => env.tab },
    },
  }
  const data = {
    prs: new Map([[directory, pr]]),
    git: new Map([[directory, { branch: "topic" }]]),
    rpc: async (method, input) => {
      calls.push(method)
      if (method === "gitCommits") return { commits: [], ...env.commits }
      if (method === "gitRangeFiles") return { files: [{ path: "a.ts" }], total: 1 }
      if (method === "githubPullRequestSummary") {
        if (!env.summary) throw Error("Offline")
        return { status: "ok", pr: env.summary }
      }
      if (method === "githubPullRequest") return { status: "ok", pr: env.latest }
      if (method === "githubViewedFiles") return { ok: true, files: { "a.ts": "UNVIEWED" } }
      return { ok: true, input }
    },
  }
  let refreshed = 0
  const review = branchReview(ctx, data, binding, {
    known: () => env.known,
    afterWrite: () => refreshed++,
    moved() {},
  })
  let id = 0
  let reply
  const page = changesReads(data.rpc, binding, (message) => ((reply = message), true), { review })
  /** Sends what the page asks for through the same checks as every other request it makes. */
  const ask = async (method, input) => {
    await page.receive({ kind: "read", sessionId: "one", id: ++id, method, input })
    return reply
  }
  const writes = () => calls.filter((method) => method === "githubSetViewed" || method === "githubCommentLines")
  return { env, data, calls, ask, writes, refreshed: () => refreshed }
}

test("Git changes comments on the branch's PR and marks its files viewed", async () => {
  const { ask, writes, calls, refreshed } = fixture()
  await ask("gitCommits", { directory })
  await ask("githubViewedFiles", ref)
  expect(await ask("githubCommentLines", comment)).toMatchObject({ value: { ok: true } })
  expect(await ask("githubSetViewed", mark)).toMatchObject({ value: { ok: true } })
  expect(writes()).toEqual(["githubCommentLines", "githubSetViewed"])
  expect(calls.filter((method) => method === "githubPullRequestSummary")).toHaveLength(1)
  expect(refreshed()).toBe(1)
})

test.each([
  ["the commits weren't read", (env) => (env.commits = undefined)],
  ["commits aren't pushed yet", (env) => (env.commits = { from: baseSha, head: "c".repeat(40), baseSha })],
  ["the base differs", (env) => (env.commits = { from: baseSha, head, baseSha: "c".repeat(40) })],
  ["the PR now merges into another branch", (env) => (env.latest = { ...viewed, base: "release" })],
  ["the tab was left", (env) => (env.tab = "hidden")],
  ["the branch was switched", (env, data) => data.git.set(directory, { branch: "other" })],
  ["the PR was merged", (env, data) => data.prs.set(directory, { ...pr, state: "merged" })],
])("nothing is written when %s", async (_, change) => {
  const { env, data, ask, writes } = fixture()
  const commits = env.commits
  change(env, data)
  if (env.commits) await ask("gitCommits", { directory })
  env.commits = commits
  await ask("githubViewedFiles", ref)
  for (const [method, input] of [
    ["githubCommentLines", comment],
    ["githubSetViewed", mark],
  ])
    expect((await ask(method, input)).value?.ok).not.toBe(true)
  expect(writes()).toEqual([])
})

test.each([
  ["comment", "githubCommentLines", comment],
  ["Viewed mark", "githubSetViewed", mark],
])(
  "after another account signs in, a %s is refused by name and then works in the same tab",
  async (_, method, input) => {
    const { env, data, ask, writes } = fixture()
    await ask("gitCommits", { directory })
    await ask("githubViewedFiles", ref)
    env.latest = { ...viewed, viewer: "second" }
    const refused = (await ask(method, input)).value
    expect(refused.ok).toBe(false)
    expect(refused.output).toContain("signed in as second now, not viewer. Try again to use second.")
    expect(writes()).toEqual([])
    expect(await ask(method, input)).toMatchObject({ value: { ok: true } })
    expect(writes()).toEqual([method])
    // Changing back is named too, and so is a change that comes with new commits.
    env.latest = viewed
    expect((await ask(method, input)).value.output).toContain("signed in as viewer now, not second")
    const next = "d".repeat(40)
    data.prs.set(directory, { ...pr, headSha: next })
    env.commits = { from: baseSha, head: next, baseSha }
    env.latest = env.summary = { ...viewed, headSha: next, viewer: "second" }
    await ask("gitCommits", { directory })
    const moved = method === "githubCommentLines" ? { ...input, commitId: next } : input
    expect((await ask(method, moved)).value.output).toContain("signed in as second now, not viewer")
    expect(writes()).toEqual([method])
  },
)

test("a PR that couldn't be read is read again for the next request", async () => {
  const { env, ask, writes } = fixture()
  await ask("gitCommits", { directory })
  env.summary = undefined
  expect((await ask("githubViewedFiles", ref)).value).toBeUndefined()
  // The reason names GitHub, and nothing suggests the comment might be there.
  const offline = (await ask("githubCommentLines", comment)).value
  expect(offline.output).toStartWith("The comment wasn't sent. Loom couldn't check")
  env.summary = viewed
  await ask("githubViewedFiles", ref)
  await ask("githubCommentLines", comment)
  expect(writes()).toEqual(["githubCommentLines"])
})

test("only an unmerged PR of the branch checked out now is offered", () => {
  const { data } = fixture()
  expect(branchPrOf(data, directory)).toBe(pr)
  data.git.set(directory, { branch: "other" })
  expect(branchPrOf(data, directory)).toBeUndefined()
})
