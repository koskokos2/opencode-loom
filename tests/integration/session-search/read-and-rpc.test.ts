import { describe, expect, test } from "bun:test"
import { startPlugin } from "../../support/plugin-host"
import { readSessionText, searchTerms, type SessionTextPreview, type SessionTextSearch } from "../../support/seams"
import { MATCH_TIME, hit, searchHost, session } from "./helpers"

describe("previewing a match", () => {
  test("is unavailable without OpenCode's session-read tool, or when tools can't be listed", async () => {
    expect(await readSessionText(searchHost({ read: null }).ctx, "ses_a", "msg_a")).toEqual({
      status: "unavailable",
      messages: [],
    })
    const { ctx } = searchHost()
    const broken = { ...ctx, tool: { list: async () => Promise.reject(new Error("offline")) } } as typeof ctx
    expect(await readSessionText(broken, "ses_a", "msg_a")).toEqual({ status: "unavailable", messages: [] })
  })

  test("reads the five messages around the match", async () => {
    const { ctx, calls } = searchHost()
    await readSessionText(ctx, "ses_a", "msg_a")
    expect(calls.read).toEqual([{ sessionID: "ses_a", messageID: "msg_a", direction: "around", limit: 5 }])
  })

  test("shows what users and assistants said, shell commands as the user's, and compactions", async () => {
    const { ctx } = searchHost({
      read: () => ({
        messages: [
          { messageID: "msg_1", type: "user", time: "2026-12-07 13:31", text: "  deploy to staging \n" },
          { messageID: "msg_2", type: "shell", text: "git push" },
          { messageID: "msg_3", type: "assistant", time: "soon", text: "Deployed." },
          { messageID: "msg_4", type: "compaction", text: "Summary so far" },
          { messageID: "msg_5", type: "system", text: "Injected by a plugin" },
          { messageID: "msg_6", type: "skill", text: "Loaded skill" },
          { messageID: "msg_7", type: "user", text: "   " },
          { messageID: 8, type: "user", text: "No id" },
          { messageID: "msg_9", type: "user", text: 9 },
        ],
      }),
    })
    expect(await readSessionText(ctx, "ses_a", "msg_1")).toEqual({
      status: "ok",
      messages: [
        { messageID: "msg_1", kind: "user", text: "deploy to staging", time: MATCH_TIME },
        { messageID: "msg_2", kind: "user", text: "git push" },
        { messageID: "msg_3", kind: "assistant", text: "Deployed." },
        { messageID: "msg_4", kind: "compaction", text: "Summary so far" },
      ],
    })
  })

  test("output without a list of messages shows nothing", async () => {
    expect(await readSessionText(searchHost({ read: () => ({}) }).ctx, "ses_a", "msg_a")).toEqual({
      status: "ok",
      messages: [],
    })
    expect(await readSessionText(searchHost({ format: "garbage" }).ctx, "ses_a", "msg_a")).toEqual({
      status: "ok",
      messages: [],
    })
  })

  test("a failing read reports its error", async () => {
    const failing = (error: unknown) =>
      searchHost({
        read: () => {
          throw error
        },
      }).ctx
    expect(await readSessionText(failing(new Error("Message not found")), "ses_a", "msg_a")).toEqual({
      status: "error",
      message: "Message not found",
      messages: [],
    })
    expect(await readSessionText(failing("gone"), "ses_a", "msg_a")).toEqual({
      status: "error",
      message: "gone",
      messages: [],
    })
  })
})

describe("RPC methods", () => {
  test("sessionTextSearch searches everything unless asked for the project", async () => {
    const host = searchHost({
      search: () => ({ results: [{ sessionID: "ses_a", matches: [hit("deploy")] }] }),
      sessions: [session("ses_a")],
    })
    const plugin = await startPlugin({ toolList: host.toolList, session: { get: host.getSession } })
    const all = (await plugin.rpc.sessionTextSearch({ query: "deploy" }, plugin.signal())) as SessionTextSearch
    expect(all.results.map((result) => result.sessionID)).toEqual(["ses_a"])
    await plugin.rpc.sessionTextSearch({ query: "deploy", scope: "project" }, plugin.signal())
    await plugin.rpc.sessionTextSearch({ query: "deploy", scope: "everywhere" } as never, plugin.signal())
    const query = searchTerms("deploy").join(" AND ")
    expect(host.calls.search).toEqual([
      { query, scope: "all", limit: 20 },
      { query, scope: "project", limit: 20 },
      { query, scope: "all", limit: 20 },
    ])
  })

  test("sessionTextSearch is unavailable on a host without the index", async () => {
    const plugin = await startPlugin()
    expect(await plugin.rpc.sessionTextSearch({ query: "deploy" }, plugin.signal())).toEqual({
      status: "unavailable",
      results: [],
    })
  })

  test("sessionTextRead previews the messages around a match", async () => {
    const host = searchHost({ read: () => ({ messages: [{ messageID: "msg_1", type: "user", text: "deploy" }] }) })
    const plugin = await startPlugin({ toolList: host.toolList })
    const preview = (await plugin.rpc.sessionTextRead(
      { sessionID: "ses_a", messageID: "msg_1" },
      plugin.signal(),
    )) as SessionTextPreview
    expect(preview).toEqual({ status: "ok", messages: [{ messageID: "msg_1", kind: "user", text: "deploy" }] })
    expect(host.calls.read).toEqual([{ sessionID: "ses_a", messageID: "msg_1", direction: "around", limit: 5 }])
  })
})
