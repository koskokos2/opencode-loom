import { describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery } from "../../support/fake-gh"
import { markPullRequestReady, rerunChecks, setPullRequestState, updatePullRequestBranch } from "../../support/seams"
import { call, fields, operation, SHA, usePlugin } from "./helpers"

const host = usePlugin()

describe("updating a pull request's branch", () => {
  test.each([
    ["merge", "MERGE"],
    ["rebase", "REBASE"],
  ])("updates with a %s, guarded by the head commit the user saw", async (method, sent) => {
    fakeGh([{ args: ["graphql"], json: { data: { updatePullRequestBranch: { pullRequest: { id: "PR_1" } } } } }])
    expect(await call(host, "githubUpdateBranch", { prId: "PR_1", sha: SHA, method })).toEqual({
      ok: true,
      output: "",
    })
    const [update] = ghCalls()
    expect(operation(update)).toBe("updatePullRequestBranch")
    expect(graphqlQuery(update)).toContain("expectedHeadOid: $sha")
    expect(fields(update)).toEqual({ id: "PR_1", sha: SHA, method: sent })
  })

  test.each([
    ["a missing PR id", { prId: "" }],
    ["a short commit", { sha: "abc1234" }],
    ["an unknown method", { method: "squash" }],
  ])("refuses %s without calling gh", async (_name, change) => {
    fakeGh([])
    const input = { prId: "PR_1", sha: SHA, method: "merge", ...change } as Parameters<
      typeof updatePullRequestBranch
    >[0]
    expect(await updatePullRequestBranch(input)).toEqual({ ok: false, output: "Invalid update request" })
    expect(ghCalls()).toEqual([])
  })

  test("reports GitHub's refusal when the head moved", async () => {
    fakeGh([
      { args: ["graphql"], code: 1, stderr: "GraphQL: Expected head oid did not match (updatePullRequestBranch)" },
    ])
    expect(await updatePullRequestBranch({ prId: "PR_1", sha: SHA, method: "rebase" })).toEqual({
      ok: false,
      output: "GraphQL: Expected head oid did not match (updatePullRequestBranch)",
    })
  })

  test("falls back to a generic message when gh fails silently", async () => {
    fakeGh([{ args: ["graphql"], code: 1 }])
    expect(await updatePullRequestBranch({ prId: "PR_1", sha: SHA, method: "merge" })).toEqual({
      ok: false,
      output: "Couldn't update branch",
    })
  })
})

describe("marking a draft ready for review", () => {
  test("marks the pull request ready by its node id", async () => {
    fakeGh([
      { args: ["graphql"], json: { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } } },
    ])
    expect(await call(host, "githubMarkReady", { prId: "PR_1" })).toEqual({ ok: true, output: "" })
    const [ready] = ghCalls()
    expect(operation(ready)).toBe("markPullRequestReadyForReview")
    expect(fields(ready)).toEqual({ id: "PR_1" })
  })

  test("refuses a missing id without calling gh", async () => {
    fakeGh([])
    expect(await markPullRequestReady("")).toEqual({ ok: false, output: "Missing pull request id" })
    expect(ghCalls()).toEqual([])
  })

  test("reports a failure, or a generic message when gh prints nothing", async () => {
    fakeGh([{ args: ["graphql"], code: 1, stderr: "GraphQL: Resource not accessible by integration" }])
    expect(await markPullRequestReady("PR_1")).toEqual({
      ok: false,
      output: "GraphQL: Resource not accessible by integration",
    })
    fakeGh([{ args: ["graphql"], code: 1 }])
    expect(await markPullRequestReady("PR_1")).toEqual({
      ok: false,
      output: "Couldn't mark pull request ready for review",
    })
  })
})

describe("re-running checks", () => {
  const sorted = () =>
    ghCalls()
      .map((c) => c.args)
      .sort((a, b) => a[2].localeCompare(b[2]))

  test("re-runs one job", async () => {
    fakeGh([{ args: ["run", "rerun"], stdout: "" }])
    expect(await call(host, "githubRerunChecks", { repo: "acme/web", job: 301 })).toEqual({ ok: true, output: "" })
    expect(ghCalls().map((c) => c.args)).toEqual([["run", "rerun", "--job", "301", "--repo", "acme/web"]])
  })

  test("re-runs each workflow run once", async () => {
    fakeGh([{ args: ["run", "rerun"], stdout: "" }])
    expect(await rerunChecks({ repo: "acme/web", runs: [11, 12, 11] })).toEqual({ ok: true, output: "" })
    expect(sorted()).toEqual([
      ["run", "rerun", "11", "--repo", "acme/web"],
      ["run", "rerun", "12", "--repo", "acme/web"],
    ])
  })

  test("re-runs only failed and cancelled jobs when asked", async () => {
    fakeGh([{ args: ["run", "rerun"], stdout: "" }])
    await rerunChecks({ repo: "acme/web", runs: [11], failed: true })
    expect(ghCalls().map((c) => c.args)).toEqual([["run", "rerun", "11", "--failed", "--repo", "acme/web"]])
  })

  test("reports each run that GitHub refused, and still re-runs the others", async () => {
    fakeGh([
      { args: ["11"], code: 1, stderr: "run 11 cannot be rerun; it is still in progress\n" },
      { args: ["12"], code: 1 },
      { args: ["run", "rerun"], stdout: "" },
    ])
    expect(await rerunChecks({ repo: "acme/web", runs: [11, 12, 13] })).toEqual({
      ok: true,
      output:
        "Re-run started for 1 of 3 workflow runs. GitHub refused the rest:\nrun 11 cannot be rerun; it is still in progress\nCouldn't re-run workflow",
      refused: [11, 12],
    })
    expect(ghCalls()).toHaveLength(3)
    expect(await rerunChecks({ repo: "acme/web", runs: [11, 12] })).toEqual({
      ok: false,
      output: "run 11 cannot be rerun; it is still in progress\nCouldn't re-run workflow",
    })
  })

  test("reports a refused job, or a generic message when gh prints nothing", async () => {
    fakeGh([{ args: ["--job"], code: 1, stderr: "HTTP 403: Must have admin rights" }])
    expect(await rerunChecks({ repo: "acme/web", job: 5 })).toEqual({
      ok: false,
      output: "HTTP 403: Must have admin rights",
    })
    fakeGh([{ args: ["--job"], code: 1 }])
    expect(await rerunChecks({ repo: "acme/web", job: 5 })).toEqual({ ok: false, output: "Couldn't re-run job" })
  })

  test.each([
    ["a repo without an owner", { repo: "web", runs: [1] }],
    ["nothing to re-run", { repo: "acme/web" }],
    ["an empty list of runs", { repo: "acme/web", runs: [] }],
    ["a zero run id", { repo: "acme/web", runs: [0] }],
    ["a fractional run id", { repo: "acme/web", runs: [1.5] }],
    ["a run id given as text", { repo: "acme/web", runs: ["7" as unknown as number] }],
    ["a negative job id", { repo: "acme/web", job: -1 }],
    ["both a job and runs", { repo: "acme/web", job: 2, runs: [1] }],
  ])("refuses %s without calling gh", async (_name, input) => {
    fakeGh([])
    expect(await rerunChecks(input)).toEqual({ ok: false, output: "Invalid re-run request" })
    expect(ghCalls()).toEqual([])
  })
})

describe("closing and reopening a pull request", () => {
  test("closes the pull request after posting the trimmed comment", async () => {
    fakeGh([{ args: ["pr", "close"], stdout: "✓ Closed pull request acme/web#7\n" }])
    const result = await call(host, "githubSetPullRequestState", {
      repo: "acme/web",
      number: 7,
      state: "closed",
      comment: "  Superseded by #8 \n",
    })
    expect(result).toEqual({ ok: true, output: "" })
    expect(ghCalls().map((c) => c.args)).toEqual([
      ["pr", "close", "7", "--repo", "acme/web", "--comment=Superseded by #8"],
    ])
  })

  test("reopens the pull request without a comment when none or a blank one is given", async () => {
    fakeGh([{ args: ["pr", "reopen"], stdout: "" }])
    expect(await setPullRequestState("acme/web", 7, "open")).toEqual({ ok: true, output: "" })
    expect(await setPullRequestState("acme/web", 7, "open", "   ")).toEqual({ ok: true, output: "" })
    expect(ghCalls().map((c) => c.args)).toEqual([
      ["pr", "reopen", "7", "--repo", "acme/web"],
      ["pr", "reopen", "7", "--repo", "acme/web"],
    ])
  })

  test("keeps a comment that starts with dashes as the comment", async () => {
    fakeGh([{ args: ["pr", "close"], stdout: "" }])
    await setPullRequestState("acme/web", 7, "closed", "--delete-branch")
    expect(ghCalls()[0].args.at(-1)).toBe("--comment=--delete-branch")
  })

  test.each([
    ["a repo without an owner", "web", 7],
    ["a zero PR number", "acme/web", 0],
    ["a fractional PR number", "acme/web", 1.5],
  ])("refuses %s without calling gh", async (_name, repo, number) => {
    fakeGh([])
    expect(await setPullRequestState(repo, number, "closed")).toEqual({ ok: false, output: "Invalid pull request" })
    expect(ghCalls()).toEqual([])
  })

  test("reports a refusal, with a message that fits the action when gh prints nothing", async () => {
    fakeGh([{ args: ["close"], code: 1, stderr: "GraphQL: Could not close the pull request" }])
    expect(await setPullRequestState("acme/web", 7, "closed")).toEqual({
      ok: false,
      output: "GraphQL: Could not close the pull request",
    })
    fakeGh([{ args: ["pr"], code: 1 }])
    expect(await setPullRequestState("acme/web", 7, "closed")).toEqual({
      ok: false,
      output: "Couldn't close pull request",
    })
    expect(await setPullRequestState("acme/web", 7, "open")).toEqual({
      ok: false,
      output: "Couldn't reopen pull request",
    })
  })
})
