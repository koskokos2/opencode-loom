import { afterEach, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, type GhRule } from "../../support/fake-gh"
import { mergePullRequest } from "../../support/seams"
import { call, fields, SHA, usePlugin } from "./helpers"

const host = usePlugin()

const MERGE = "repos/acme/web/pulls/7/merge"
const ASYNC = "repos/acme/web/pulls/7/merge-async"
const POLL = `${ASYNC}/merge-1`
const DELETE = "repos/acme/web/git/refs/heads/feature/login"
const request = { repo: "acme/web", number: 7, sha: SHA, method: "squash" as const }
const asyncRequired: GhRule = {
  args: [MERGE],
  code: 1,
  stderr: "gh: This pull request must be merged using the asynchronous merge endpoint (HTTP 405)",
}
const urls = () => ghCalls().map((c) => c.args.find((arg) => arg.startsWith("repos/")))

describe("merging a pull request", () => {
  test("merges at the commit the user saw, with the chosen method and title", async () => {
    fakeGh([{ args: [MERGE], json: { merged: true } }])
    const result = await call(host, "githubMergePullRequest", { ...request, title: "  Add login (#7) " })
    expect(result).toEqual({ ok: true, output: "" })
    const [sent] = ghCalls()
    expect(sent.args.slice(0, 4)).toEqual(["api", "-X", "PUT", MERGE])
    expect(fields(sent)).toEqual({ merge_method: "squash", sha: SHA, commit_title: "Add login (#7)" })
  })

  test("leaves the title out for a rebase merge and when it's blank", async () => {
    fakeGh([{ args: [MERGE], json: {} }])
    await mergePullRequest({ ...request, method: "rebase", title: "Ignored" })
    await mergePullRequest({ ...request, method: "merge", title: "  " })
    expect(ghCalls().map(fields)).toEqual([
      { merge_method: "rebase", sha: SHA },
      { merge_method: "merge", sha: SHA },
    ])
  })

  test("deletes the head branch on GitHub after merging", async () => {
    fakeGh([
      { args: [MERGE], json: { merged: true } },
      { args: ["DELETE", DELETE], stdout: "" },
    ])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      output: "",
    })
    expect(ghCalls().map((c) => c.args)).toEqual([
      ["api", "-X", "PUT", MERGE, "-f", "merge_method=squash", "-f", `sha=${SHA}`],
      ["api", "-X", "DELETE", DELETE],
    ])
  })

  test("keeps the branch unless asked, and says so when its name isn't valid", async () => {
    fakeGh([{ args: [MERGE], json: { merged: true } }])
    expect(await mergePullRequest({ ...request, branch: "feature/login" })).toEqual({ ok: true, output: "" })
    for (const branch of ["-rf", "a..b", undefined])
      expect(await mergePullRequest({ ...request, branch, deleteBranch: true })).toEqual({
        ok: true,
        output: "Merged, but the branch wasn't deleted: Invalid branch name",
      })
    expect(urls()).toEqual([MERGE, MERGE, MERGE, MERGE])
  })

  test("deletes a branch whose name needs escaping in a URL", async () => {
    fakeGh([
      { args: [MERGE], json: { merged: true } },
      { args: ["DELETE"], stdout: "" },
    ])
    for (const branch of ["deps/@scope/pkg-1.2", "fix#12", "50%+more", "café/naïve"])
      expect(await mergePullRequest({ ...request, branch, deleteBranch: true })).toEqual({ ok: true, output: "" })
    expect(urls().filter((url) => url !== MERGE)).toEqual([
      "repos/acme/web/git/refs/heads/deps/%40scope/pkg-1.2",
      "repos/acme/web/git/refs/heads/fix%2312",
      "repos/acme/web/git/refs/heads/50%25%2Bmore",
      "repos/acme/web/git/refs/heads/caf%C3%A9/na%C3%AFve",
    ])
  })

  test("counts a branch that's already gone as deleted", async () => {
    fakeGh([
      { args: [MERGE], json: { merged: true } },
      { args: ["DELETE"], code: 1, stderr: "gh: Reference does not exist (HTTP 422)" },
    ])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      output: "",
    })
  })

  test("reports a merged PR whose branch couldn't be deleted", async () => {
    fakeGh([
      { args: [MERGE], json: { merged: true } },
      { args: ["DELETE"], code: 1, stderr: "gh: Resource not accessible by integration (HTTP 403)\n" },
    ])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      output: "Merged, but the branch wasn't deleted: gh: Resource not accessible by integration (HTTP 403)",
    })
  })

  test("uses stdout to explain a failed delete when stderr is empty", async () => {
    fakeGh([
      { args: [MERGE], json: { merged: true } },
      { args: ["DELETE"], code: 1, stdout: '{"message":"Branch is protected"}' },
    ])
    expect((await mergePullRequest({ ...request, branch: "main", deleteBranch: true })).output).toBe(
      'Merged, but the branch wasn\'t deleted: {"message":"Branch is protected"}',
    )
  })

  test("reports GitHub's refusal and doesn't delete the branch", async () => {
    fakeGh([
      { args: [MERGE], code: 1, stderr: "gh: Head branch was modified. Review and try the merge again. (HTTP 409)" },
      { args: ["DELETE"], stdout: "" },
    ])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: false,
      output: "gh: Head branch was modified. Review and try the merge again. (HTTP 409)",
    })
    expect(urls()).toEqual([MERGE])
  })

  test("falls back to a generic message when the merge fails silently", async () => {
    fakeGh([{ args: [MERGE], code: 1 }])
    expect(await mergePullRequest(request)).toEqual({ ok: false, output: "Couldn't merge pull request" })
  })

  test.each([
    ["a repo without an owner", { repo: "web" }, "Invalid pull request"],
    ["a zero PR number", { number: 0 }, "Invalid pull request"],
    ["a short commit", { sha: "abc1234" }, "Invalid merge request"],
    ["an unknown method", { method: "fast-forward" }, "Invalid merge request"],
  ])("refuses %s without calling gh", async (_name, change, output) => {
    fakeGh([])
    expect(await mergePullRequest({ ...request, ...change } as Parameters<typeof mergePullRequest>[0])).toEqual({
      ok: false,
      output,
    })
    expect(ghCalls()).toEqual([])
  })
})

describe("retrying after a server error", () => {
  const serverError: GhRule = { args: [MERGE], code: 1, stderr: "unexpected end of JSON input\n" }
  const state = (
    value: string,
    autoMergeRequest: unknown = null,
    isInMergeQueue = false,
    headRefOid = SHA,
  ): GhRule => ({
    args: ["api", "graphql"],
    json: { data: { repository: { pullRequest: { state: value, autoMergeRequest, isInMergeQueue, headRefOid } } } },
  })
  test("a successful transport without confirmation cannot trigger branch deletion", async () => {
    fakeGh([{ args: [MERGE], json: {} }])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toMatchObject({
      pending: "pending",
    })
    expect(urls()).toEqual([MERGE])
  })
  test("a queue entry takes priority over auto-merge and preserves the branch", async () => {
    fakeGh([serverError, { args: ["pr", "merge"], stdout: "" }, state("OPEN", {}, true)])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toMatchObject({
      pending: "queued",
      output: "Added to the merge queue. The branch wasn't deleted, since the merge isn't finished yet.",
    })
    expect(urls()).not.toContain(DELETE)
  })
  test("confirmation for a different revision never deletes the branch", async () => {
    fakeGh([serverError, { args: ["pr", "merge"], stdout: "" }, state("MERGED", null, false, "b".repeat(40))])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toMatchObject({
      ok: false,
    })
    expect(urls()).not.toContain(DELETE)
  })
  const retry = () => ghCalls().find((c) => c.args[0] === "pr" && c.args[1] === "merge")?.args

  test("retries with gh pr merge at the same commit and title, then deletes the branch", async () => {
    fakeGh([serverError, { args: ["pr", "merge"], stdout: "" }, state("MERGED"), { args: ["DELETE"], stdout: "" }])
    expect(
      await mergePullRequest({ ...request, title: " Add login (#7) ", branch: "feature/login", deleteBranch: true }),
    ).toEqual({ ok: true, output: "" })
    expect(retry()).toEqual([
      "pr",
      "merge",
      "7",
      "--repo",
      "acme/web",
      "--squash",
      "--match-head-commit",
      SHA,
      "--subject=Add login (#7)",
    ])
    expect(ghCalls().at(-1)?.args).toEqual(["api", "-X", "DELETE", DELETE])
  })

  test("leaves the title out of a rebase retry", async () => {
    fakeGh([
      { args: [MERGE], code: 1, stderr: "gh: Server Error (HTTP 502)" },
      { args: ["pr", "merge"], stdout: "" },
      state("MERGED"),
    ])
    expect(await mergePullRequest({ ...request, method: "rebase", title: "Ignored" })).toEqual({ ok: true, output: "" })
    expect(retry()).toEqual(["pr", "merge", "7", "--repo", "acme/web", "--rebase", "--match-head-commit", SHA])
  })

  test("counts a merge that landed despite the error", async () => {
    fakeGh([
      serverError,
      { args: ["pr", "merge"], code: 1, stderr: "Pull request acme/web#7 was already merged" },
      state("MERGED"),
      { args: ["DELETE"], stdout: "" },
    ])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      output: "",
    })
    expect(ghCalls().at(-1)?.args).toEqual(["api", "-X", "DELETE", DELETE])
  })

  test("keeps the branch while GitHub hasn't finished the retried merge", async () => {
    fakeGh([serverError, { args: ["pr", "merge"], stdout: "" }, state("OPEN"), { args: ["DELETE"], stdout: "" }])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      pending: "pending",
      output:
        "GitHub accepted the merge but hasn't finished it. Refresh in a moment to see the result. The branch wasn't deleted, since the merge isn't finished yet.",
    })
    expect(urls()).not.toContain(DELETE)
  })

  test("says so when the retry turned on auto-merge, and keeps the branch", async () => {
    fakeGh([
      serverError,
      { args: ["pr", "merge"], stdout: "" },
      state("OPEN", { mergeMethod: "SQUASH" }),
      { args: ["DELETE"], stdout: "" },
    ])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      pending: "auto",
      output:
        "Auto-merge is on: GitHub merges the pull request once its requirements are met. The branch wasn't deleted, since the merge isn't finished yet.",
    })
    expect(urls()).not.toContain(DELETE)
  })

  test("explains an empty server error when the retry fails too", async () => {
    fakeGh([serverError, { args: ["pr", "merge"], code: 1, stderr: "Pull request is not mergeable\n" }, state("OPEN")])
    expect(await mergePullRequest(request)).toEqual({
      ok: false,
      output:
        "GitHub's merge API returned a server error with no details. Retrying with gh pr merge also failed: Pull request is not mergeable",
    })
  })

  test("keeps GitHub's server error text when it sent one", async () => {
    fakeGh([
      { args: [MERGE], code: 1, stderr: "gh: Server Error (HTTP 500)\n" },
      { args: ["pr", "merge"], code: 1 },
      state("OPEN"),
    ])
    expect(await mergePullRequest(request)).toEqual({
      ok: false,
      output:
        "GitHub's merge API failed: gh: Server Error (HTTP 500). Retrying with gh pr merge also failed: no details",
    })
  })
})

describe("merging through the asynchronous endpoint", () => {
  const realSetTimeout = globalThis.setTimeout
  const realNow = Date.now
  afterEach(() => {
    globalThis.setTimeout = realSetTimeout
    Date.now = realNow
  })
  // The plugin waits a second between polls of a background merge; tests don't need to.
  const pollImmediately = () => {
    globalThis.setTimeout = ((handler: () => void, ms?: number) =>
      realSetTimeout(handler, ms === 1_000 ? 0 : ms)) as unknown as typeof setTimeout
  }

  test("retries through the asynchronous endpoint when GitHub requires it, then deletes the branch", async () => {
    fakeGh([asyncRequired, { args: [ASYNC], json: { status: "merged" } }, { args: ["DELETE"], stdout: "" }])
    expect(
      await mergePullRequest({ ...request, title: "Add login", branch: "feature/login", deleteBranch: true }),
    ).toEqual({ ok: true, output: "" })
    const calls = ghCalls()
    expect(urls()).toEqual([MERGE, ASYNC, DELETE])
    expect(calls[1].args.slice(0, 4)).toEqual(["api", "-X", "PUT", ASYNC])
    expect(fields(calls[1])).toEqual({
      merge_method: "squash",
      sha: SHA,
      merge_action: "direct_merge",
      commit_title: "Add login",
    })
  })

  test("polls a pending merge until it lands", async () => {
    pollImmediately()
    fakeGh([
      asyncRequired,
      { args: [POLL], json: { status: "merged" } },
      { args: [ASYNC], json: { status: "pending", details: { uuid: "merge-1" } } },
    ])
    expect(await mergePullRequest(request)).toEqual({ ok: true, output: "" })
    expect(ghCalls()[2].args).toEqual(["api", POLL])
  })

  test("follows a merge that's already pending when GitHub answers with a conflict", async () => {
    pollImmediately()
    fakeGh([
      asyncRequired,
      { args: [POLL], json: { status: "merged" } },
      { args: [ASYNC], code: 1, stdout: JSON.stringify({ status: "pending", details: { uuid: "merge-1" } }) },
    ])
    expect(await mergePullRequest(request)).toEqual({ ok: true, output: "" })
    expect(urls()).toEqual([MERGE, ASYNC, POLL])
  })

  test("reports a merge queue and keeps the branch", async () => {
    fakeGh([asyncRequired, { args: [ASYNC], json: { status: "enqueued" } }, { args: ["DELETE"], stdout: "" }])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      pending: "queued",
      output: "Added to the merge queue. The branch wasn't deleted, since the merge isn't finished yet.",
    })
    expect(urls()).toEqual([MERGE, ASYNC])
  })

  test("stops waiting for a pending merge it can't follow", async () => {
    fakeGh([asyncRequired, { args: [ASYNC], json: { status: "pending" } }])
    expect(await mergePullRequest(request)).toEqual({
      ok: true,
      pending: "pending",
      output: "GitHub is still merging in the background. Refresh in a moment to see the result.",
    })
  })

  test("stops waiting once the merge takes too long, and keeps the branch", async () => {
    let calls = 0
    // The first reading sets the deadline; every later one is past it.
    Date.now = () => realNow() + (calls++ === 0 ? 0 : 60_000)
    fakeGh([
      asyncRequired,
      { args: [ASYNC], json: { status: "pending", details: { uuid: "merge-1" } } },
      { args: ["DELETE"], stdout: "" },
    ])
    expect(await mergePullRequest({ ...request, branch: "feature/login", deleteBranch: true })).toEqual({
      ok: true,
      pending: "pending",
      output:
        "GitHub is still merging in the background. Refresh in a moment to see the result. The branch wasn't deleted, since the merge isn't finished yet.",
    })
    expect(urls()).toEqual([MERGE, ASYNC])
  })

  test("reports a failed background merge with GitHub's message", async () => {
    pollImmediately()
    fakeGh([
      asyncRequired,
      { args: [POLL], json: { status: "failed", details: { message: "Merge conflict" } } },
      { args: [ASYNC], json: { status: "pending", details: { uuid: "merge-1" } } },
    ])
    expect(await mergePullRequest(request)).toEqual({ ok: false, output: "Merge conflict" })
  })

  test("reports a failed poll", async () => {
    pollImmediately()
    fakeGh([
      asyncRequired,
      { args: [POLL], code: 1, stderr: "HTTP 502: Bad gateway" },
      { args: [ASYNC], json: { status: "pending", details: { uuid: "merge-1" } } },
    ])
    expect(await mergePullRequest(request)).toEqual({ ok: true, pending: "pending", output: "HTTP 502: Bad gateway" })
  })

  test("falls back to a generic message when a poll fails silently", async () => {
    pollImmediately()
    fakeGh([
      asyncRequired,
      { args: [POLL], code: 1 },
      { args: [ASYNC], json: { status: "pending", details: { uuid: "merge-1" } } },
    ])
    expect(await mergePullRequest(request)).toEqual({
      ok: true,
      pending: "pending",
      output: "Couldn't check the merge result",
    })
  })

  test("reports the asynchronous endpoint's refusal", async () => {
    fakeGh([asyncRequired, { args: [ASYNC], code: 1, stderr: "gh: Pull Request is not mergeable (HTTP 405)" }])
    expect(await mergePullRequest(request)).toEqual({
      ok: false,
      output: "gh: Pull Request is not mergeable (HTTP 405)",
    })
  })

  test("falls back to a generic message when the asynchronous merge fails silently", async () => {
    fakeGh([asyncRequired, { args: [ASYNC], code: 1 }])
    expect(await mergePullRequest(request)).toEqual({ ok: false, output: "Couldn't merge pull request" })
  })

  test.each([
    ["isn't JSON", { stdout: "ok" }],
    ["has no status", { json: {} }],
  ])("awaits confirmation when the reply %s", async (_name, reply) => {
    fakeGh([asyncRequired, { args: [ASYNC], ...reply }])
    expect(await mergePullRequest(request)).toMatchObject({ ok: true, pending: "pending" })
  })
})
