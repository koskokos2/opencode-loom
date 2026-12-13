import { describe, expect, test } from "bun:test"
import { fakeGh, ghCalls } from "../../support/fake-gh"
import { approvePullRequest, requestChanges } from "../../support/seams"
import { call, usePlugin } from "./helpers"

const host = usePlugin()

const invalid = [
  ["a repo without an owner", "web", 7],
  ["a repo with spaces", "acme/my web", 7],
  ["a zero PR number", "acme/web", 0],
  ["a negative PR number", "acme/web", -7],
  ["a fractional PR number", "acme/web", 7.5],
] as const

describe("approving a pull request", () => {
  test("approves as the gh user with no comment", async () => {
    fakeGh([{ args: ["pr", "review"], stdout: "✓ Approved pull request acme/web#7\n" }])
    expect(await call(host, "githubApprovePullRequest", { repo: "acme/web", number: 7 })).toEqual({
      ok: true,
      output: "",
    })
    expect(ghCalls().map((c) => c.args)).toEqual([["pr", "review", "7", "--approve", "--repo", "acme/web"]])
  })

  test.each(invalid)("refuses %s without calling gh", async (_name, repo, number) => {
    fakeGh([])
    expect(await approvePullRequest(repo, number)).toEqual({ ok: false, output: "Invalid pull request" })
    expect(ghCalls()).toEqual([])
  })

  test("reports GitHub's refusal", async () => {
    fakeGh([
      {
        args: ["pr", "review"],
        code: 1,
        stderr: "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)\n",
      },
    ])
    expect(await approvePullRequest("acme/web", 7)).toEqual({
      ok: false,
      output: "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)",
    })
  })

  test("falls back to a generic message when gh fails silently", async () => {
    fakeGh([{ args: ["pr", "review"], code: 1 }])
    expect(await approvePullRequest("acme/web", 7)).toEqual({ ok: false, output: "Couldn't approve pull request" })
  })
})

describe("requesting changes", () => {
  test("submits the trimmed summary as a changes-requested review", async () => {
    fakeGh([{ args: ["--request-changes"], stdout: "" }])
    const result = await call(host, "githubRequestChanges", {
      repo: "acme/web",
      number: 7,
      body: "\n Please add tests for the empty state.\n- also docs \n",
    })
    expect(result).toEqual({ ok: true, output: "" })
    expect(ghCalls().map((c) => c.args)).toEqual([
      [
        "pr",
        "review",
        "7",
        "--request-changes",
        "--body",
        "Please add tests for the empty state.\n- also docs",
        "--repo",
        "acme/web",
      ],
    ])
  })

  test("passes a summary that looks like a flag as the body", async () => {
    fakeGh([{ args: ["--request-changes"], stdout: "" }])
    await requestChanges("acme/web", 7, "--approve")
    const args = ghCalls()[0].args
    expect(args[args.indexOf("--body") + 1]).toBe("--approve")
  })

  test.each(invalid)("refuses %s without calling gh", async (_name, repo, number) => {
    fakeGh([])
    expect(await requestChanges(repo, number, "Fix it")).toEqual({ ok: false, output: "Invalid pull request" })
    expect(ghCalls()).toEqual([])
  })

  test("asks for a summary when it's blank", async () => {
    fakeGh([])
    expect(await requestChanges("acme/web", 7, "  \n ")).toEqual({ ok: false, output: "Say what needs to change" })
    expect(ghCalls()).toEqual([])
  })

  test("reports GitHub's refusal", async () => {
    fakeGh([
      {
        args: ["pr", "review"],
        code: 1,
        stderr: "GraphQL: Can not request changes on your own pull request (addPullRequestReview)",
      },
    ])
    expect(await requestChanges("acme/web", 7, "Fix it")).toEqual({
      ok: false,
      output: "GraphQL: Can not request changes on your own pull request (addPullRequestReview)",
    })
  })

  test("falls back to a generic message when gh fails silently", async () => {
    fakeGh([{ args: ["pr", "review"], code: 1 }])
    expect(await requestChanges("acme/web", 7, "Fix it")).toEqual({ ok: false, output: "Couldn't request changes" })
  })
})
