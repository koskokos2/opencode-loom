import { describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery } from "../../support/fake-gh"
import { replyReviewThread, resolveReviewThread } from "../../support/seams"
import { call, fields, operation, usePlugin } from "./helpers"

const host = usePlugin()

describe("resolving a review thread", () => {
  test("resolves the thread by its node id", async () => {
    fakeGh([{ args: ["graphql"], json: { data: { resolveReviewThread: { thread: { isResolved: true } } } } }])
    expect(await call(host, "githubResolveThread", { threadId: "PRRT_1", resolved: true })).toEqual({
      ok: true,
      output: "",
    })
    const calls = ghCalls()
    expect(calls).toHaveLength(1)
    expect(calls[0].args.slice(0, 2)).toEqual(["api", "graphql"])
    expect(operation(calls[0])).toBe("resolveReviewThread")
    expect(graphqlQuery(calls[0])).toContain("threadId: $id")
    expect(fields(calls[0])).toEqual({ id: "PRRT_1" })
  })

  test("unresolves the thread when asked to reopen it", async () => {
    fakeGh([{ args: ["graphql"], json: { data: {} } }])
    expect(await call(host, "githubResolveThread", { threadId: "PRRT_2", resolved: false })).toEqual({
      ok: true,
      output: "",
    })
    expect(operation(ghCalls()[0])).toBe("unresolveReviewThread")
    expect(fields(ghCalls()[0])).toEqual({ id: "PRRT_2" })
  })

  test("refuses a missing thread id without calling gh", async () => {
    fakeGh([{ args: ["graphql"], json: {} }])
    expect(await resolveReviewThread("", true)).toEqual({ ok: false, output: "Missing thread id" })
    expect(ghCalls()).toEqual([])
  })

  test("reports what gh printed when the mutation fails", async () => {
    fakeGh([
      {
        args: ["graphql"],
        code: 1,
        stdout: '{"errors":[{"message":"Could not resolve to a node"}]}',
        stderr: "gh: Could not resolve to a node with the global id of 'PRRT_x'",
      },
    ])
    expect(await resolveReviewThread("PRRT_x", true)).toEqual({
      ok: false,
      output:
        "gh: Could not resolve to a node with the global id of 'PRRT_x'\n" +
        '{"errors":[{"message":"Could not resolve to a node"}]}',
    })
  })

  test("falls back to a generic message when a failing gh prints nothing", async () => {
    fakeGh([{ args: ["graphql"], code: 1 }])
    expect(await resolveReviewThread("PRRT_1", false)).toEqual({
      ok: false,
      output: "Couldn't update review thread",
    })
  })

  test("treats a reply with GraphQL errors as success when gh exits cleanly", async () => {
    fakeGh([{ args: ["graphql"], json: { errors: [{ message: "Resource not accessible by integration" }] } }])
    expect(await resolveReviewThread("PRRT_1", true)).toEqual({ ok: true, output: "" })
  })
})

describe("replying to a review thread", () => {
  test("posts the trimmed reply to the thread's first comment", async () => {
    fakeGh([{ args: ["repos/acme/web/pulls/12/comments/345/replies"], json: { id: 999 } }])
    const result = await call(host, "githubReplyThread", {
      repo: "acme/web",
      number: 12,
      replyTo: 345,
      body: "  Fixed in the latest push.\n\n",
    })
    expect(result).toEqual({ ok: true, output: "" })
    expect(ghCalls().map((c) => c.args)).toEqual([
      ["api", "repos/acme/web/pulls/12/comments/345/replies", "-f", "body=Fixed in the latest push."],
    ])
  })

  test("keeps markdown and line breaks inside the reply", async () => {
    fakeGh([{ args: ["/replies$/"], json: {} }])
    await replyReviewThread("acme/web", 12, 345, "Done:\n- `a`\n- b")
    expect(fields(ghCalls()[0])).toEqual({ body: "Done:\n- `a`\n- b" })
  })

  test.each([
    ["a repo without an owner", "web", 12, 345],
    ["a repo with a path separator in the name", "acme/web/extra", 12, 345],
    ["a fractional PR number", "acme/web", 1.5, 345],
    ["a zero comment id", "acme/web", 12, 0],
    ["a negative comment id", "acme/web", 12, -4],
    ["a fractional comment id", "acme/web", 12, 3.5],
  ])("refuses %s", async (_name, repo, number, replyTo) => {
    fakeGh([])
    expect(await replyReviewThread(repo, number, replyTo, "ok")).toEqual({
      ok: false,
      output: "Invalid pull request thread",
    })
    expect(ghCalls()).toEqual([])
  })

  test("refuses an empty or blank reply", async () => {
    fakeGh([])
    expect(await replyReviewThread("acme/web", 12, 345, " \n\t")).toEqual({
      ok: false,
      output: "Reply cannot be empty",
    })
    expect(ghCalls()).toEqual([])
  })

  test("reports GitHub's refusal", async () => {
    fakeGh([{ args: ["api"], code: 1, stderr: "HTTP 422: Validation Failed\n" }])
    expect(await replyReviewThread("acme/web", 12, 345, "ok")).toEqual({
      ok: false,
      output: "HTTP 422: Validation Failed",
    })
  })

  test("falls back to a generic message when gh fails silently", async () => {
    fakeGh([{ args: ["api"], code: 2 }])
    expect(await replyReviewThread("acme/web", 12, 345, "ok")).toEqual({ ok: false, output: "Couldn't post reply" })
  })
})
