import { afterEach, describe, expect, test } from "bun:test"
import { fakeGh, resetGh } from "../../support/fake-gh"
import {
  branchPullRequests,
  pullRequestList,
  pullRequestStatuses,
  pullRequests,
  pullRequestViewedFiles,
  reviewPullRequest,
  searchReviewPullRequests,
} from "../../support/seams"
import { cloneOf, httpsUrl, Q, uniqueRepo } from "./helpers"

afterEach(resetGh)

// `gh` can exit 0 with something other than GitHub's JSON, such as a proxy's HTML error page. Each read reports that
// as its own error result instead of throwing, so the panel shows an error rather than a broken load.
const UNEXPECTED = "Unexpected response from GitHub CLI"
const HTML = "<html><body>Bad gateway</body></html>"

describe("a reply that isn't GitHub's JSON", () => {
  test("pull request lists report an error", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([
      { args: [Q.lists], stdout: HTML },
      { args: [Q.light], stdout: HTML },
    ])
    const expected = {
      status: "error" as const,
      message: UNEXPECTED,
      repos: [repo],
      folders: { [repo]: [folder] },
      prs: [],
    }
    expect(await pullRequests([folder])).toEqual(expected)
    expect(await pullRequestList([folder], "mine")).toEqual(expected)
    expect(await pullRequestList([folder], "requested")).toEqual(expected)
  })

  test("statuses report an error when no batch could be read", async () => {
    fakeGh([{ args: [Q.statuses], stdout: HTML }])
    expect(await pullRequestStatuses(["PR_1"])).toEqual({ status: "error", message: UNEXPECTED, statuses: {} })
  })

  test("statuses keep the batches that could be read", async () => {
    fakeGh([
      { args: [Q.statuses, "ids[]=PR_1"], json: { data: { nodes: [{ id: "PR_1", reviewDecision: "APPROVED" }] } } },
      { args: [Q.statuses], stdout: HTML },
    ])
    const ids = ["PR_1", "PR_2", "PR_3", "PR_4", "PR_5", "PR_6"]
    expect(await pullRequestStatuses(ids)).toEqual({
      status: "ok",
      statuses: { PR_1: { review: "APPROVED", checks: "" } },
    })
  })

  test("viewed files report an error", async () => {
    fakeGh([{ args: [Q.viewed], stdout: HTML }])
    expect(await pullRequestViewedFiles("acme/web", 4)).toEqual({ ok: false, output: UNEXPECTED, files: {} })
  })

  test("branch pull requests report an error", async () => {
    const folder = cloneOf(httpsUrl(uniqueRepo())).dir
    fakeGh([{ args: [Q.branches], stdout: HTML }])
    expect(await branchPullRequests([{ directory: folder, branch: "topic" }])).toEqual({ status: "error", prs: {} })
  })

  test("review searches report an error, by number and by text", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([
      { args: [Q.reviewNumber], stdout: HTML },
      { args: [Q.reviewSearch], stdout: HTML },
    ])
    const expected = { status: "error" as const, message: UNEXPECTED, repo, items: [] }
    expect(await searchReviewPullRequests(folder, "#12")).toEqual(expected)
    expect(await searchReviewPullRequests(folder, "login")).toEqual(expected)
  })

  test("a search reply without results reports an error", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.reviewSearch], json: { data: null } }])
    expect(await searchReviewPullRequests(folder, "login")).toEqual({
      status: "error",
      message: UNEXPECTED,
      repo,
      items: [],
    })
  })

  test("looking up a pull request to review reports an error", async () => {
    fakeGh([{ args: [Q.reviewNumber], stdout: HTML }])
    expect(await reviewPullRequest("acme/web", 12)).toEqual({ ok: false, message: UNEXPECTED })
  })
})
