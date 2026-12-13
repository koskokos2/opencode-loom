import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, resetGh } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import {
  earlierThreadComments,
  olderConversation,
  type EarlierThreadComments,
  type OlderConversation,
} from "../../support/seams"
import { argValue, commentNode, LOGGED_OUT, page, Q, reviewNode, threadComment, time } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

const olderReply = (pr: Record<string, unknown> | null) => ({ data: { repository: { pullRequest: pr } } })

describe("olderConversation", () => {
  test("loads the page of comments and reviews before the cursors, oldest first", async () => {
    fakeGh([
      {
        args: [Q.older],
        json: olderReply({
          comments: page([commentNode("IC_2", "2026-01-02T00:00:00Z")], "c-older"),
          reviews: page([reviewNode("R_1", "2026-01-01T00:00:00Z", { state: "APPROVED" })]),
        }),
      },
    ])

    const result = await olderConversation("acme/web", 3, { comments: "c-1", reviews: "r-1" })

    expect(result).toEqual({
      status: "ok",
      conversation: [
        expect.objectContaining({ id: "R_1", role: "Approved", created: time("2026-01-01T00:00:00Z") }),
        expect.objectContaining({ id: "IC_2", author: "bob", created: time("2026-01-02T00:00:00Z") }),
      ],
      more: { comments: "c-older" },
    })
    const [call] = ghCalls()
    expect(
      ["owner", "name", "number", "withComments", "withReviews", "comments", "reviews"].map((name) =>
        argValue(call.args, name),
      ),
    ).toEqual(["acme", "web", "3", "true", "true", "c-1", "r-1"])
    expect(call.args[call.args.indexOf("withComments=true") - 1]).toBe("-F")
  })

  test("asks only for the side that has more", async () => {
    fakeGh([{ args: [Q.older], json: olderReply({ reviews: page([reviewNode("R_1", "2026-01-01T00:00:00Z")]) }) }])
    const result = await olderConversation("acme/web", 3, { reviews: "r-1" })
    expect(result).toEqual({ status: "ok", conversation: [expect.objectContaining({ id: "R_1" })] })
    const args = ghCalls()[0].args
    expect([argValue(args, "withComments"), argValue(args, "withReviews")]).toEqual(["false", "true"])
    expect(argValue(args, "comments")).toBeUndefined()
  })

  test("keeps paging past pages that show nothing", async () => {
    fakeGh([
      {
        args: [Q.older, "reviews=r-2"],
        json: olderReply({ reviews: page([reviewNode("R_1", "2026-01-01T00:00:00Z")], "r-3") }),
      },
      {
        args: [Q.older, "reviews=r-1"],
        json: olderReply({ reviews: page([reviewNode("R_2", "2026-01-02T00:00:00Z", { body: "" })], "r-2") }),
      },
    ])
    const result = await olderConversation("acme/web", 3, { reviews: "r-1" })
    expect(result).toEqual({
      status: "ok",
      conversation: [expect.objectContaining({ id: "R_1" })],
      more: { reviews: "r-3" },
    })
    expect(ghCalls().map((call) => argValue(call.args, "reviews"))).toEqual(["r-1", "r-2"])
  })

  test("stops after five empty pages", async () => {
    fakeGh([{ args: [Q.older], json: olderReply({ comments: page([], "c-next") }) }])
    expect(await olderConversation("acme/web", 3, { comments: "c-1" })).toEqual({
      status: "ok",
      conversation: [],
      more: { comments: "c-next" },
    })
    expect(ghCalls()).toHaveLength(5)
  })

  test.each([
    ["acme", 1, { comments: "c" }],
    ["acme/web", 1.5, { comments: "c" }],
    ["acme/web", 1, {}],
  ])("refuses %j #%d %j without asking gh", async (repo, number, cursors) => {
    expect(await olderConversation(repo, number, cursors)).toEqual({ status: "error", message: "Invalid request" })
    expect(ghCalls()).toEqual([])
  })

  test("reports a logged-out gh, other failures, unreadable replies and a missing pull request", async () => {
    fakeGh([{ args: [Q.older], stderr: LOGGED_OUT, code: 4 }])
    expect(await olderConversation("acme/web", 3, { comments: "c" })).toEqual({
      status: "logged-out",
      message: LOGGED_OUT,
    })
    fakeGh([{ args: [Q.older], stderr: "HTTP 502", code: 1 }])
    expect(await olderConversation("acme/web", 3, { comments: "c" })).toEqual({ status: "error", message: "HTTP 502" })
    fakeGh([{ args: [Q.older], stdout: "<html>" }])
    expect(await olderConversation("acme/web", 3, { comments: "c" })).toEqual({
      status: "error",
      message: "Unexpected response from GitHub CLI",
    })
    fakeGh([{ args: [Q.older], json: olderReply(null) }])
    expect(await olderConversation("acme/web", 3, { comments: "c" })).toEqual({
      status: "error",
      message: "Pull request not found",
    })
  })

  test("githubOlderConversation passes the request through", async () => {
    fakeGh([{ args: [Q.older], json: olderReply({ comments: page([commentNode("IC_1", "2026-01-01T00:00:00Z")]) }) }])
    const result = (await host.rpc.githubOlderConversation(
      { repo: "acme/web", number: 8, cursors: { comments: "c-8" } },
      host.signal(),
    )) as OlderConversation
    expect(result.conversation?.map((item) => item.id)).toEqual(["IC_1"])
    expect(argValue(ghCalls()[0].args, "number")).toBe("8")
  })
})

const earlierReply = (
  nodes: unknown[] | undefined,
  startCursor: string | null,
  hasPreviousPage = startCursor !== null,
) => ({
  data: { node: { comments: { pageInfo: { hasPreviousPage, startCursor }, nodes } } },
})

describe("earlierThreadComments", () => {
  test("loads the comments before the cursor and where to page on", async () => {
    fakeGh([
      {
        args: [Q.earlier],
        json: earlierReply(
          [threadComment("TC_3", 3, "2026-01-03T00:00:00Z"), threadComment("TC_4", 4, "2026-01-04T00:00:00Z")],
          "older",
        ),
      },
    ])
    const result = await earlierThreadComments("T_1", "cursor-1")
    expect(result).toEqual({
      status: "ok",
      comments: [
        expect.objectContaining({ id: "TC_3", authorId: 900, created: time("2026-01-03T00:00:00Z") }),
        expect.objectContaining({ id: "TC_4" }),
      ],
      cursor: "older",
    })
    const args = ghCalls()[0].args
    expect([argValue(args, "id"), argValue(args, "before")]).toEqual(["T_1", "cursor-1"])
  })

  test("leaves out the thread's first comment once the page reaches it", async () => {
    fakeGh([
      {
        args: [Q.earlier],
        json: earlierReply(
          [threadComment("TC_1", 1, "2026-01-01T00:00:00Z"), threadComment("TC_2", 2, "2026-01-02T00:00:00Z")],
          null,
        ),
      },
    ])
    expect(await earlierThreadComments("T_1", "cursor-1")).toEqual({
      status: "ok",
      comments: [expect.objectContaining({ id: "TC_2" })],
    })
  })

  test("treats a page without a cursor as the last", async () => {
    fakeGh([{ args: [Q.earlier], json: earlierReply([threadComment("TC_1", 1, "2026-01-01T00:00:00Z")], null, true) }])
    expect(await earlierThreadComments("T_1", "c")).toEqual({ status: "ok", comments: [] })
  })

  test("reports a logged-out gh, other failures, unreadable replies and a missing thread", async () => {
    fakeGh([{ args: [Q.earlier], stderr: LOGGED_OUT, code: 4 }])
    expect(await earlierThreadComments("T_1", "c")).toEqual({ status: "logged-out", message: LOGGED_OUT, comments: [] })
    fakeGh([{ args: [Q.earlier], stderr: "HTTP 502", stdout: "x", code: 1 }])
    expect(await earlierThreadComments("T_1", "c")).toEqual({ status: "error", message: "HTTP 502\nx", comments: [] })
    fakeGh([{ args: [Q.earlier], stdout: "<html>" }])
    expect(await earlierThreadComments("T_1", "c")).toEqual({
      status: "error",
      message: "Unexpected response from GitHub CLI",
      comments: [],
    })
    fakeGh([{ args: [Q.earlier], json: { data: { node: null } } }])
    expect(await earlierThreadComments("T_1", "c")).toEqual({
      status: "error",
      message: "Review thread not found",
      comments: [],
    })
  })

  test("githubEarlierThreadComments passes the thread and cursor through", async () => {
    fakeGh([{ args: [Q.earlier], json: earlierReply([], null) }])
    const result = (await host.rpc.githubEarlierThreadComments(
      { threadId: "T_9", cursor: "c-9" },
      host.signal(),
    )) as EarlierThreadComments
    expect(result).toEqual({ status: "ok", comments: [] })
    expect(argValue(ghCalls()[0].args, "id")).toBe("T_9")
  })
})
