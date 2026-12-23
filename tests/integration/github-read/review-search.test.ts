import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, resetGh } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { reviewPullRequest, searchReviewPullRequests, type ReviewPrSearch } from "../../support/seams"
import { argValue, cloneOf, httpsUrl, LOGGED_OUT, Q, reviewPrNode, time, uniqueRepo } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

const searchReply = (nodes: unknown[]) => ({ data: { search: { nodes } } })
const numberReply = (node: unknown) => ({ data: { repository: { pullRequest: node } } })
const NOT_A_PR = "GraphQL: Could not resolve to a PullRequest with the number of 404. (repository.pullRequest)"

describe("searchReviewPullRequests", () => {
  test("lists recently updated open PRs that aren't drafts for an empty query", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([
      {
        args: [Q.reviewSearch],
        json: searchReply([
          reviewPrNode(repo, 3, { author: null, isCrossRepository: true, headRepositoryOwner: { login: "octo" } }),
          {},
          reviewPrNode(repo.toUpperCase(), 4),
          reviewPrNode("octo/elsewhere", 5),
        ]),
      },
    ])

    const result = await searchReviewPullRequests(folder, "  ")

    expect(result).toEqual({
      status: "ok",
      repo,
      items: [
        {
          repo,
          number: 3,
          title: "Change 3",
          url: `https://github.com/${repo}/pull/3`,
          branch: "feature-3",
          base: "main",
          author: "",
          draft: false,
          state: "open",
          fork: true,
          updated: time("2026-03-01T10:00:00Z"),
          id: "PR_3",
        },
        expect.objectContaining({ number: 4 }),
      ],
    })
    const [call] = ghCalls()
    expect(argValue(call.args, "q")).toBe(`is:pr is:open draft:false repo:${repo} sort:updated-desc`)
    expect(argValue(call.args, "n")).toBe("30")
  })

  test("searches the repo's open PRs for other text", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.reviewSearch], json: searchReply([]) }])
    await searchReviewPullRequests(folder, " login page ")
    await searchReviewPullRequests(folder, "login draft:true")
    await searchReviewPullRequests(folder, "-draft:false")
    expect(ghCalls().map((call) => argValue(call.args, "q"))).toEqual([
      `is:pr is:open draft:false repo:${repo} sort:updated-desc login page`,
      `is:pr is:open repo:${repo} sort:updated-desc login draft:true`,
      `is:pr is:open repo:${repo} sort:updated-desc -draft:false`,
    ])
  })

  test.each(["12", "#12"])("looks %j up as a PR number, in any state", async (query) => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.reviewNumber], json: numberReply(reviewPrNode(repo, 12, { state: "MERGED", isDraft: true })) }])
    const result = await searchReviewPullRequests(folder, query)
    expect(result).toEqual({
      status: "ok",
      repo,
      items: [expect.objectContaining({ number: 12, state: "merged", draft: true })],
    })
    const args = ghCalls()[0].args
    expect([argValue(args, "owner"), argValue(args, "name"), argValue(args, "number")]).toEqual([
      ...repo.split("/"),
      "12",
    ])
  })

  test("looks a pasted PR URL up in the folder's repo, whatever its case", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.reviewNumber], json: numberReply(reviewPrNode(repo, 7, { state: "CLOSED" })) }])
    const result = await searchReviewPullRequests(folder, `https://github.com/${repo.toUpperCase()}/pull/7/files`)
    expect(result.items).toEqual([expect.objectContaining({ number: 7, state: "closed" })])
    expect(argValue(ghCalls()[0].args, "number")).toBe("7")
  })

  test("looks up a PR URL from any of a fork's remotes, and searches its origin", async () => {
    const fork = uniqueRepo()
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(fork), { upstream: httpsUrl(repo) }).dir
    const names = { json: { data: { r0: { nameWithOwner: repo }, r1: { nameWithOwner: fork } } } }
    fakeGh([
      { args: [Q.reviewNumber], json: numberReply(reviewPrNode(repo, 7)) },
      { args: ["/query \\{ r0: /"], ...names },
    ])
    expect(await searchReviewPullRequests(folder, `https://github.com/${repo}/pull/7`)).toMatchObject({
      status: "ok",
      repo,
      items: [{ number: 7 }],
    })
    expect(await searchReviewPullRequests(folder, "7")).toMatchObject({ repo: fork })
  })

  test("refuses a PR URL from another repo, once GitHub says it isn't this one renamed", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    expect(await searchReviewPullRequests(folder, "https://github.com/octo/other/pull/3")).toEqual({
      status: "mismatch",
      repo,
      message: "octo/other",
      items: [],
    })
    expect(ghCalls().map((call) => argValue(call.args, "query"))).toEqual([
      expect.stringMatching(/^query \{ r0: repository\(owner: "octo", name: "other"\) \{ nameWithOwner \} r1: /),
    ])
  })

  test("finds nothing for a number that isn't a PR", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.reviewNumber], stderr: NOT_A_PR, code: 1 }])
    expect(await searchReviewPullRequests(folder, "404")).toEqual({ status: "ok", repo, items: [] })
    fakeGh([{ args: [Q.reviewNumber], json: numberReply(null) }])
    expect(await searchReviewPullRequests(folder, "404")).toEqual({ status: "ok", repo, items: [] })
  })

  test("reports a logged-out gh and other failures, for numbers and searches", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.reviewNumber], stderr: LOGGED_OUT, code: 4 }])
    expect(await searchReviewPullRequests(folder, "3")).toEqual({
      status: "logged-out",
      message: LOGGED_OUT,
      items: [],
      repo,
    })
    fakeGh([{ args: [Q.reviewSearch], stderr: "HTTP 502", code: 1 }])
    expect(await searchReviewPullRequests(folder, "")).toEqual({
      status: "error",
      message: "HTTP 502",
      items: [],
      repo,
    })
  })

  test("needs a folder whose origin is on GitHub", async () => {
    const folder = cloneOf("https://gitlab.com/acme/web.git").dir
    expect(await searchReviewPullRequests(folder, "")).toEqual({ status: "no-repo", items: [] })
    expect(ghCalls()).toEqual([])
  })

  test("githubSearchReviewPrs needs an absolute folder", async () => {
    expect(await host.rpc.githubSearchReviewPrs({ directory: "relative", query: "" }, host.signal())).toEqual({
      status: "error",
      message: "Not an absolute path.",
      items: [],
    })
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.reviewSearch], json: searchReply([reviewPrNode(repo, 1)]) }])
    const result = (await host.rpc.githubSearchReviewPrs(
      { directory: folder, query: "" },
      host.signal(),
    )) as ReviewPrSearch
    expect(result.items.map((item) => item.number)).toEqual([1])
  })
})

describe("reviewPullRequest", () => {
  test("reads a PR's branches for checking it out", async () => {
    fakeGh([{ args: [Q.reviewNumber], json: numberReply(reviewPrNode("acme/web", 5)) }])
    expect(await reviewPullRequest("acme/web", 5)).toEqual({
      ok: true,
      pr: expect.objectContaining({ repo: "acme/web", number: 5, branch: "feature-5", base: "main", fork: false }),
      headOwner: undefined,
    })
    const args = ghCalls()[0].args
    expect([argValue(args, "owner"), argValue(args, "name"), argValue(args, "number")]).toEqual(["acme", "web", "5"])
  })

  test("names a fork's owner, or its author when GitHub doesn't", async () => {
    fakeGh([
      {
        args: [Q.reviewNumber],
        json: numberReply(
          reviewPrNode("acme/web", 6, { isCrossRepository: true, headRepositoryOwner: { login: "octo" } }),
        ),
      },
    ])
    expect((await reviewPullRequest("acme/web", 6)).headOwner).toBe("octo")
    fakeGh([
      {
        args: [Q.reviewNumber],
        json: numberReply(reviewPrNode("acme/web", 6, { isCrossRepository: true, headRepositoryOwner: null })),
      },
    ])
    expect((await reviewPullRequest("acme/web", 6)).headOwner).toBe("alice")
  })

  test("says when there is no such PR", async () => {
    fakeGh([{ args: [Q.reviewNumber], json: numberReply(null) }])
    expect(await reviewPullRequest("acme/web", 404)).toEqual({
      ok: false,
      message: "Pull request #404 not found in acme/web",
    })
  })

  test("passes gh's failure on, or names the pull request when gh says nothing", async () => {
    fakeGh([{ args: [Q.reviewNumber], stderr: NOT_A_PR, code: 1 }])
    expect(await reviewPullRequest("acme/web", 404)).toEqual({ ok: false, message: NOT_A_PR })
    fakeGh([{ args: [Q.reviewNumber], code: 1 }])
    expect(await reviewPullRequest("acme/web", 404)).toEqual({
      ok: false,
      message: "Couldn't look up pull request #404 in acme/web.",
    })
  })
})
