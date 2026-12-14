import { describe, expect, test } from "bun:test"
import { fakeGh, ghCalls } from "../../support/fake-gh"
import { approvePullRequest, requestChanges } from "../../support/seams"
import { call, usePlugin } from "./helpers"

const host = usePlugin()
const sha = "a".repeat(40)
const target = (headRefOid = sha, nodes: unknown[] = []) => ({
  args: ["graphql"],
  json: { data: { repository: { pullRequest: { headRefOid, reviews: { nodes } } } } },
})

const invalid = [
  ["a repo without an owner", "web", 7],
  ["a repo with spaces", "acme/my web", 7],
  ["a zero PR number", "acme/web", 0],
  ["a negative PR number", "acme/web", -7],
  ["a fractional PR number", "acme/web", 7.5],
] as const

describe("approving a pull request", () => {
  test("approves as the gh user with no comment", async () => {
    fakeGh([target(), { args: ["event=APPROVE"], stdout: "{}" }])
    expect(await call(host, "githubApprovePullRequest", { repo: "acme/web", number: 7, sha })).toEqual({
      ok: true,
      output: "",
    })
    expect(ghCalls()[1].args).toEqual([
      "api",
      "-X",
      "POST",
      "repos/acme/web/pulls/7/reviews",
      "-f",
      `commit_id=${sha}`,
      "-f",
      "event=APPROVE",
    ])
  })

  test("neither review decision is submitted after another push", async () => {
    fakeGh([target("b".repeat(40))])
    for (const result of [
      await approvePullRequest("acme/web", 7, sha),
      await requestChanges("acme/web", 7, "summary", sha),
    ]) {
      expect(result.ok).toBe(false)
      expect(result.output).toContain("changed")
    }
    expect(ghCalls().every((entry) => entry.args.includes("graphql"))).toBe(true)
  })

  test("submits pending comments only on the reviewed revision", async () => {
    const pending = { viewerDidAuthor: true, databaseId: 121, commit: { oid: sha } }
    fakeGh([target(sha, [pending]), { args: ["repos/acme/web/pulls/7/reviews/121/events", "event=APPROVE"] }])
    expect((await approvePullRequest("acme/web", 7, sha)).ok).toBe(true)
    fakeGh([target(sha, [{ ...pending, commit: { oid: "b".repeat(40) } }])])
    expect((await approvePullRequest("acme/web", 7, sha)).ok).toBe(false)
    expect(ghCalls()).toHaveLength(1)
  })

  test.each(invalid)("refuses %s without calling gh", async (_name, repo, number) => {
    fakeGh([])
    expect(await approvePullRequest(repo, number, sha)).toEqual({ ok: false, output: "Invalid pull request" })
    expect(ghCalls()).toEqual([])
  })

  test("reports GitHub's refusal", async () => {
    fakeGh([
      target(),
      {
        args: ["event=APPROVE"],
        code: 1,
        stderr: "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)\n",
      },
    ])
    expect(await approvePullRequest("acme/web", 7, sha)).toEqual({
      ok: false,
      output: "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)",
    })
  })

  test("falls back to a generic message when gh fails silently", async () => {
    fakeGh([target(), { args: ["event=APPROVE"], code: 1 }])
    expect(await approvePullRequest("acme/web", 7, sha)).toEqual({ ok: false, output: "Couldn't approve pull request" })
  })
})

describe("requesting changes", () => {
  test("submits the trimmed summary as a changes-requested review", async () => {
    fakeGh([target(), { args: ["event=REQUEST_CHANGES"], stdout: "" }])
    const result = await call(host, "githubRequestChanges", {
      repo: "acme/web",
      number: 7,
      sha,
      body: "\n Please add tests for the empty state.\n- also docs \n",
    })
    expect(result).toEqual({ ok: true, output: "" })
    expect(ghCalls()[1].args).toContain("body=Please add tests for the empty state.\n- also docs")
    expect(ghCalls()[1].args).toContain(`commit_id=${sha}`)
  })

  test("passes a summary that looks like a flag as the body", async () => {
    fakeGh([target(), { args: ["event=REQUEST_CHANGES"], stdout: "" }])
    await requestChanges("acme/web", 7, "--approve", sha)
    expect(ghCalls()[1].args).toContain("body=--approve")
  })

  test.each(invalid)("refuses %s without calling gh", async (_name, repo, number) => {
    fakeGh([])
    expect(await requestChanges(repo, number, "Fix it", sha)).toEqual({ ok: false, output: "Invalid pull request" })
    expect(ghCalls()).toEqual([])
  })

  test("asks for a summary when it's blank", async () => {
    fakeGh([])
    expect(await requestChanges("acme/web", 7, "  \n ", sha)).toEqual({ ok: false, output: "Say what needs to change" })
    expect(ghCalls()).toEqual([])
  })

  test("reports GitHub's refusal", async () => {
    fakeGh([
      target(),
      {
        args: ["event=REQUEST_CHANGES"],
        code: 1,
        stderr: "GraphQL: Can not request changes on your own pull request (addPullRequestReview)",
      },
    ])
    expect(await requestChanges("acme/web", 7, "Fix it", sha)).toEqual({
      ok: false,
      output: "GraphQL: Can not request changes on your own pull request (addPullRequestReview)",
    })
  })

  test("falls back to a generic message when gh fails silently", async () => {
    fakeGh([target(), { args: ["event=REQUEST_CHANGES"], code: 1 }])
    expect(await requestChanges("acme/web", 7, "Fix it", sha)).toEqual({
      ok: false,
      output: "Couldn't request changes",
    })
  })
})
