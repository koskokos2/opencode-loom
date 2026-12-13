import { describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, type GhRule } from "../../support/fake-gh"
import { commentPullRequest, deleteComment, editComment, setCommentTask } from "../../support/seams"
import { call, fields, operation, operations, usePlugin } from "./helpers"

const host = usePlugin()

const READ = "/query=query\\(\\$id: ID!\\) \\{\\s*node\\(/"
const MUTATION = "/query=mutation/"
/** The comment `gh` reads back before writing, and the reply to the mutation that follows. */
const comment = (type: string, body: string, mutation: Omit<GhRule, "args"> = { json: { data: {} } }): GhRule[] => [
  { args: [READ], json: { data: { node: { __typename: type, body } } } },
  { args: [MUTATION], ...mutation },
]

const TASKS = "Before merging:\n- [ ] tests\n- [x] docs\n- [ ] changelog"

describe("checking a task in a comment", () => {
  test("checks the item and saves the whole body back with the comment's own mutation", async () => {
    fakeGh(comment("IssueComment", TASKS))
    const result = await call(host, "githubSetCommentTask", { id: "IC_1", index: 2, checked: true, expected: TASKS })
    expect(result).toEqual({ ok: true, output: "" })
    const calls = ghCalls()
    expect(calls.map(operation)).toEqual(["node", "updateIssueComment"])
    expect(fields(calls[0])).toEqual({ id: "IC_1" })
    expect(fields(calls[1])).toEqual({
      id: "IC_1",
      body: "Before merging:\n- [ ] tests\n- [x] docs\n- [x] changelog",
    })
  })

  test.each([
    ["PullRequestReview", "updatePullRequestReview", "pullRequestReviewId: $id"],
    ["PullRequestReviewComment", "updatePullRequestReviewComment", "pullRequestReviewCommentId: $id"],
    ["PullRequest", "updatePullRequest", "pullRequestId: $id"],
  ])("updates a %s through %s", async (type, mutation, input) => {
    fakeGh(comment(type, TASKS))
    expect(await setCommentTask({ id: "N_1", index: 1, checked: false, expected: TASKS })).toEqual({
      ok: true,
      output: "",
    })
    const write = ghCalls()[1]
    expect(operation(write)).toBe(mutation)
    expect(write.args.find((arg) => arg.startsWith("query="))).toContain(input)
    expect(fields(write).body).toBe("Before merging:\n- [ ] tests\n- [ ] docs\n- [ ] changelog")
  })

  test("accepts a body that differs from the expected one only in line endings, and keeps GitHub's", async () => {
    const crlf = TASKS.replace(/\n/g, "\r\n")
    fakeGh(comment("IssueComment", crlf))
    expect(await setCommentTask({ id: "IC_1", index: 0, checked: true, expected: TASKS })).toEqual({
      ok: true,
      output: "",
    })
    expect(fields(ghCalls()[1]).body).toBe(crlf.replace("- [ ] tests", "- [x] tests"))
  })

  test("writes nothing when the comment changed on GitHub since it was shown", async () => {
    fakeGh(comment("IssueComment", TASKS + "\n- [ ] release notes"))
    expect(await setCommentTask({ id: "IC_1", index: 0, checked: true, expected: TASKS })).toEqual({
      ok: false,
      output: "The comment changed on GitHub. Refresh and try again.",
    })
    expect(operations()).toEqual(["node"])
  })

  test("writes nothing when the item already has the asked state", async () => {
    fakeGh(comment("IssueComment", TASKS))
    expect(await setCommentTask({ id: "IC_1", index: 1, checked: true, expected: TASKS })).toEqual({
      ok: true,
      output: "",
    })
    expect(operations()).toEqual(["node"])
  })

  test("reports an item the body doesn't have", async () => {
    fakeGh(comment("IssueComment", TASKS))
    expect(await setCommentTask({ id: "IC_1", index: 3, checked: true, expected: TASKS })).toEqual({
      ok: false,
      output: "Couldn't find that checklist item",
    })
    expect(operations()).toEqual(["node"])
  })

  test.each([
    ["an empty id", "", 0],
    ["a negative index", "IC_1", -1],
    ["a fractional index", "IC_1", 0.5],
  ])("refuses %s without calling gh", async (_name, id, index) => {
    fakeGh([])
    expect(await setCommentTask({ id, index, checked: true, expected: TASKS })).toEqual({
      ok: false,
      output: "Invalid checklist item",
    })
    expect(ghCalls()).toEqual([])
  })

  test("refuses a node type that has no body to edit", async () => {
    fakeGh(comment("Commit", TASKS))
    expect(await setCommentTask({ id: "C_1", index: 0, checked: true, expected: TASKS })).toEqual({
      ok: false,
      output: "Couldn't read the comment",
    })
    expect(operations()).toEqual(["node"])
  })

  test("reports the failed save", async () => {
    fakeGh(comment("IssueComment", TASKS, { code: 1, stderr: "GraphQL: Must have push access (updateIssueComment)" }))
    expect(await setCommentTask({ id: "IC_1", index: 0, checked: true, expected: TASKS })).toEqual({
      ok: false,
      output: "GraphQL: Must have push access (updateIssueComment)",
    })
  })

  test("falls back to a generic message when the save fails silently", async () => {
    fakeGh(comment("IssueComment", TASKS, { code: 1 }))
    expect(await setCommentTask({ id: "IC_1", index: 0, checked: true, expected: TASKS })).toEqual({
      ok: false,
      output: "Couldn't update the checklist",
    })
  })
})

describe("reading the comment before writing", () => {
  test("reports gh's error when the comment can't be read", async () => {
    fakeGh([{ args: [READ], code: 1, stderr: "gh: Could not resolve to a node with the global id of 'IC_9'" }])
    expect(await setCommentTask({ id: "IC_9", index: 0, checked: true, expected: TASKS })).toEqual({
      ok: false,
      output: "gh: Could not resolve to a node with the global id of 'IC_9'",
    })
    expect(await deleteComment("IC_9")).toEqual({
      ok: false,
      output: "gh: Could not resolve to a node with the global id of 'IC_9'",
    })
  })

  test("falls back to a generic message when a failing read prints nothing", async () => {
    fakeGh([{ args: [READ], code: 1 }])
    expect(await editComment({ id: "IC_9", body: "new", expected: "old" })).toEqual({
      ok: false,
      output: "Couldn't read the comment",
    })
  })

  test.each([
    ["output that isn't JSON", { stdout: "<html>Bad gateway</html>" }],
    ["a GraphQL error with no node", { json: { data: { node: null }, errors: [{ message: "Not found" }] } }],
    ["a node without a type", { json: { data: { node: { body: "x" } } } }],
    ["a node without a body", { json: { data: { node: { __typename: "IssueComment" } } } }],
  ])("reports a comment it can't read from %s", async (_name, reply) => {
    fakeGh([{ args: [READ], ...reply }])
    expect(await editComment({ id: "IC_1", body: "new", expected: "x" })).toEqual({
      ok: false,
      output: "Couldn't read the comment",
    })
    expect(ghCalls()).toHaveLength(1)
  })
})

describe("editing a comment", () => {
  test("saves the new text without trailing whitespace", async () => {
    fakeGh(comment("PullRequestReviewComment", "Old text"))
    const result = await call(host, "githubEditComment", { id: "PRRC_1", body: "New text\n\n  ", expected: "Old text" })
    expect(result).toEqual({ ok: true, output: "" })
    const calls = ghCalls()
    expect(calls.map(operation)).toEqual(["node", "updatePullRequestReviewComment"])
    expect(fields(calls[1])).toEqual({ id: "PRRC_1", body: "New text" })
  })

  test("keeps leading indentation of the new text", async () => {
    fakeGh(comment("IssueComment", "Old"))
    await editComment({ id: "IC_1", body: "    code block", expected: "Old" })
    expect(fields(ghCalls()[1]).body).toBe("    code block")
  })

  test("edits a review summary", async () => {
    fakeGh(comment("PullRequestReview", "Looks good"))
    expect(await editComment({ id: "PRR_1", body: "Looks good overall", expected: "Looks good" })).toEqual({
      ok: true,
      output: "",
    })
    expect(operations()).toEqual(["node", "updatePullRequestReview"])
  })

  test("conflicts when the comment changed on GitHub meanwhile", async () => {
    fakeGh(comment("IssueComment", "Edited by someone else"))
    expect(await editComment({ id: "IC_1", body: "Mine", expected: "Original" })).toEqual({
      ok: false,
      output: "The comment changed on GitHub. Refresh and try again.",
    })
    expect(operations()).toEqual(["node"])
  })

  test("writes nothing when the text didn't change", async () => {
    fakeGh(comment("IssueComment", "Same\r\ntext"))
    expect(await editComment({ id: "IC_1", body: "Same\ntext\n", expected: "Same\ntext" })).toEqual({
      ok: true,
      output: "",
    })
    expect(operations()).toEqual(["node"])
  })

  test("refuses to edit a pull request description", async () => {
    fakeGh(comment("PullRequest", "Description"))
    expect(await editComment({ id: "PR_1", body: "New", expected: "Description" })).toEqual({
      ok: false,
      output: "This comment can't be edited",
    })
    expect(operations()).toEqual(["node"])
  })

  test("refuses a missing id or blank text without calling gh", async () => {
    fakeGh([])
    expect(await editComment({ id: "", body: "x", expected: "" })).toEqual({ ok: false, output: "Missing comment id" })
    expect(await editComment({ id: "IC_1", body: " \n ", expected: "" })).toEqual({
      ok: false,
      output: "Comment cannot be empty",
    })
    expect(ghCalls()).toEqual([])
  })

  test("reports a failed save", async () => {
    fakeGh(comment("IssueComment", "Old", { code: 1, stdout: "", stderr: "HTTP 403: Forbidden" }))
    expect(await editComment({ id: "IC_1", body: "New", expected: "Old" })).toEqual({
      ok: false,
      output: "HTTP 403: Forbidden",
    })
  })

  test("falls back to a generic message when the save fails silently", async () => {
    fakeGh(comment("IssueComment", "Old", { code: 1 }))
    expect(await editComment({ id: "IC_1", body: "New", expected: "Old" })).toEqual({
      ok: false,
      output: "Couldn't save the comment",
    })
  })
})

describe("deleting a comment", () => {
  test.each([
    ["IssueComment", "deleteIssueComment"],
    ["PullRequestReviewComment", "deletePullRequestReviewComment"],
  ])("deletes a %s with %s", async (type, mutation) => {
    fakeGh(comment(type, "Remove me"))
    expect(await call(host, "githubDeleteComment", { id: "N_1" })).toEqual({ ok: true, output: "" })
    const calls = ghCalls()
    expect(calls.map(operation)).toEqual(["node", mutation])
    expect(fields(calls[1])).toEqual({ id: "N_1" })
  })

  test.each(["PullRequestReview", "PullRequest"])("refuses to delete a %s", async (type) => {
    fakeGh(comment(type, "Summary"))
    expect(await deleteComment("N_1")).toEqual({ ok: false, output: "This comment can't be deleted" })
    expect(operations()).toEqual(["node"])
  })

  test("refuses a missing id without calling gh", async () => {
    fakeGh([])
    expect(await deleteComment("")).toEqual({ ok: false, output: "Missing comment id" })
    expect(ghCalls()).toEqual([])
  })

  test("reports a failed delete", async () => {
    fakeGh(comment("IssueComment", "x", { code: 1, stderr: "HTTP 404: Not Found" }))
    expect(await deleteComment("IC_1")).toEqual({ ok: false, output: "HTTP 404: Not Found" })
  })

  test("falls back to a generic message when the delete fails silently", async () => {
    fakeGh(comment("IssueComment", "x", { code: 1 }))
    expect(await deleteComment("IC_1")).toEqual({ ok: false, output: "Couldn't delete the comment" })
  })
})

describe("commenting on a pull request", () => {
  test("posts the trimmed comment to the PR's conversation", async () => {
    fakeGh([{ args: ["repos/acme/web/issues/42/comments"], json: { id: 1 } }])
    const result = await call(host, "githubCommentPullRequest", {
      repo: "acme/web",
      number: 42,
      body: "\n  Thanks, merging after CI.  \n",
    })
    expect(result).toEqual({ ok: true, output: "" })
    expect(ghCalls().map((c) => c.args)).toEqual([
      ["api", "repos/acme/web/issues/42/comments", "-f", "body=Thanks, merging after CI."],
    ])
  })

  test.each([
    ["a repo without an owner", "web", 42],
    ["a zero PR number", "acme/web", 0],
    ["a fractional PR number", "acme/web", 4.2],
  ])("refuses %s", async (_name, repo, number) => {
    fakeGh([])
    expect(await commentPullRequest(repo, number, "hi")).toEqual({ ok: false, output: "Invalid pull request" })
    expect(ghCalls()).toEqual([])
  })

  test("refuses a blank comment", async () => {
    fakeGh([])
    expect(await commentPullRequest("acme/web", 42, "   ")).toEqual({ ok: false, output: "Comment cannot be empty" })
    expect(ghCalls()).toEqual([])
  })

  test("reports a failed post", async () => {
    fakeGh([{ args: ["api"], code: 1, stderr: "HTTP 410: Issues are disabled for this repo" }])
    expect(await commentPullRequest("acme/web", 42, "hi")).toEqual({
      ok: false,
      output: "HTTP 410: Issues are disabled for this repo",
    })
  })

  test("falls back to a generic message when the post fails silently", async () => {
    fakeGh([{ args: ["api"], code: 1 }])
    expect(await commentPullRequest("acme/web", 42, "hi")).toEqual({ ok: false, output: "Couldn't post comment" })
  })
})
