import { afterEach, describe, expect, test } from "bun:test"
import { fakeGh, resetGh } from "../../support/fake-gh"
import {
  branchPullRequests,
  earlierThreadComments,
  olderConversation,
  pullRequestDetails,
  pullRequestList,
  pullRequests,
  searchReviewPullRequests,
} from "../../support/seams"
import { cloneOf, httpsUrl, uniqueRepo } from "./helpers"

afterEach(resetGh)

// A failed query still prints what it did get, and people can write anything in a title or a comment.
const TIMEOUT = "Something went wrong while executing your query."
const words = "Fix authentication flow after HTTP 401: Could not resolve to a PullRequest"
const answers = (stderr: string, errors: unknown[] = [{ message: TIMEOUT }]) =>
  fakeGh([
    { args: ["api"], code: 1, stderr, json: { data: { search: { nodes: [{ title: words, body: words }] } }, errors } },
  ])

const reads = {
  "both lists": (dir: string) => pullRequests([dir]),
  "one list": (dir: string) => pullRequestList([dir], "mine"),
  "the sidebar's branches": (dir: string) => branchPullRequests([{ directory: dir, branch: "topic" }]),
  "Review PR's search": (dir: string) => searchReviewPullRequests(dir, "flow"),
  "Review PR's number": (dir: string) => searchReviewPullRequests(dir, "12"),
  "a pull request": (_: string, repo: string) => pullRequestDetails(repo, 12),
  "older comments": (_: string, repo: string) => olderConversation(repo, 12, { comments: "c" }),
  "a thread's comments": () => earlierThreadComments("T_1", "c"),
}

describe.each(Object.entries(reads))("%s", (_, read) => {
  const ask = async () => {
    const repo = uniqueRepo()
    return read(cloneOf(httpsUrl(repo)).dir, repo)
  }

  test("a failure isn't judged by the words of the pull requests that came with it", async () => {
    answers(`gh: ${TIMEOUT}`)
    const result = await ask()
    expect(result.status).toBe("error")
    if ("message" in result) expect(result.message).toContain(TIMEOUT)
  })

  test("nor by the name of a repository that can't be found", async () => {
    const missing = "Could not resolve to a Repository with the name 'acme/authentication'."
    answers(`gh: ${missing}`, [{ message: missing }])
    expect((await ask()).status).toBe("error")
  })

  test("is signed out when gh or GitHub's own error says so", async () => {
    answers("gh: Bad credentials (HTTP 401)")
    expect((await ask()).status).toBe("logged-out")
    answers("", [{ message: "This endpoint requires authentication" }])
    expect((await ask()).status).toBe("logged-out")
    fakeGh([{ args: ["api"], code: 1, json: { message: "Bad credentials", status: "401" } }])
    expect((await ask()).status).toBe("logged-out")
  })
})
