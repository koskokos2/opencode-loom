import { describe, expect, test } from "bun:test"
import { searchSessionText, searchTerms, type SessionTextResult } from "../../support/seams"
import { MATCH_TIME, hit, searchHost, session } from "./helpers"

type Found = { sessionID?: unknown; matches?: unknown }[]

// The OR search joins whole terms; a one-word search's only term is a bracketed prefix group with ORs of its own.
const looseSearch = (query: string) => !query.includes(" AND ") && !query.startsWith("(")

/** A search tool answering `every` for the search for all words and `some` for the search for any of them. */
const answers =
  (every: Found, some: Found = []) =>
  (input: Record<string, unknown>) => ({ results: looseSearch(String(input.query)) ? some : every })

const summary = (results: SessionTextResult[]) =>
  results.map((result) => [result.sessionID, ...(result.partial ? ["partial"] : [])].join(" "))

describe("when the history index isn't there", () => {
  test("search is unavailable without OpenCode's session-search tool", async () => {
    const { ctx } = searchHost({ search: null })
    expect(await searchSessionText(ctx, "deploy")).toEqual({ status: "unavailable", results: [] })
  })

  test("search is unavailable when the host can't list its tools", async () => {
    const { ctx } = searchHost()
    const broken = { ...ctx, tool: { list: async () => Promise.reject(new Error("offline")) } } as typeof ctx
    expect(await searchSessionText(broken, "deploy")).toEqual({ status: "unavailable", results: [] })
  })

  test("an index SQLite can't build is unsupported", async () => {
    const { ctx } = searchHost({
      search: () => {
        throw new Error("Session search index is unavailable in this build")
      },
    })
    expect(await searchSessionText(ctx, "deploy")).toEqual({ status: "unsupported", results: [] })
  })
})

describe("searching", () => {
  test("a search with no words asks nothing", async () => {
    const { ctx, calls } = searchHost()
    expect(await searchSessionText(ctx, '  " - " ')).toEqual({ status: "ok", results: [] })
    expect(calls.search).toEqual([])
  })

  test("asks the index for sessions with every word, in the requested scope", async () => {
    const { ctx, calls } = searchHost({ sessions: [session("ses_a")] })
    await searchSessionText(ctx, "deploy stag")
    await searchSessionText(ctx, "deploy stag", "project")
    expect(calls.search).toEqual([
      { query: searchTerms("deploy stag").join(" AND "), scope: "all", limit: 20 },
      { query: searchTerms("deploy stag").join(" OR "), scope: "all", limit: 20 },
      { query: searchTerms("deploy stag").join(" AND "), scope: "project", limit: 20 },
      { query: searchTerms("deploy stag").join(" OR "), scope: "project", limit: 20 },
    ])
    expect(calls.contexts[0]).toMatchObject({ sessionID: "ses_loomsearch", messageID: "msg_loomsearch" })
  })

  test("a one-word search asks once", async () => {
    const { ctx, calls } = searchHost()
    await searchSessionText(ctx, "deploy")
    expect(calls.search).toHaveLength(1)
  })

  test("describes each matching session and its excerpts", async () => {
    const { ctx } = searchHost({
      search: answers([
        {
          sessionID: "ses_a",
          matches: [hit("deploy to staging"), hit("staging deployed", { type: "assistant" })],
        },
      ]),
      sessions: [session("ses_a", { title: "Release work", directory: "/work/acme-api", updated: 5_000 })],
    })
    expect(await searchSessionText(ctx, "staging")).toEqual({
      status: "ok",
      results: [
        {
          sessionID: "ses_a",
          title: "Release work",
          directory: "/work/acme-api",
          updated: 5_000,
          archived: false,
          fork: false,
          matches: [
            {
              text: "deploy to staging",
              kind: "user",
              session: "ses_a",
              time: MATCH_TIME,
              messageID: "msg_deploy_to_staging",
            },
            {
              text: "staging deployed",
              kind: "assistant",
              session: "ses_a",
              time: MATCH_TIME,
              messageID: "msg_staging_deployed",
            },
          ],
        },
      ],
    })
  })

  test("sessions with every word in one message come first; those with the words spread out follow as partial", async () => {
    const { ctx } = searchHost({
      search: answers(
        [{ sessionID: "ses_b", matches: [hit("deploy staging")] }],
        [
          { sessionID: "ses_b", matches: [hit("deploy only")] },
          { sessionID: "ses_c", matches: [hit("staging only"), hit("deploy later")] },
        ],
      ),
      sessions: [session("ses_b"), session("ses_c")],
    })
    const result = await searchSessionText(ctx, "deploy staging ")
    expect(summary(result.results)).toEqual(["ses_b", "ses_c partial"])
    // A session already listed doesn't gain excerpts from the looser search.
    expect(result.results[0].matches.map((match) => match.text)).toEqual(["deploy staging"])
    expect(result.results[1].matches.map((match) => match.text)).toEqual(["staging only", "deploy later"])
    expect(result).not.toHaveProperty("limited")
  })

  test("a full first search is limited and skips the looser one", async () => {
    const every = Array.from({ length: 20 }, (_, i) => ({
      sessionID: `ses_${i}`,
      matches: [hit(`deploy staging ${i}`)],
    }))
    const { ctx, calls } = searchHost({
      search: answers(every, [{ sessionID: "ses_extra", matches: [hit("deploy")] }]),
      sessions: [...every.map((item) => session(item.sessionID)), session("ses_extra")],
    })
    const result = await searchSessionText(ctx, "deploy staging ")
    expect(result.limited).toBe(true)
    expect(result.results).toHaveLength(20)
    expect(calls.search).toHaveLength(1)
  })

  test("the tool's output is read from text, content parts or structured output", async () => {
    for (const format of ["output", "content", "object"] as const) {
      const { ctx } = searchHost({
        format,
        search: answers([{ sessionID: "ses_a", matches: [hit("deploy")] }]),
        sessions: [session("ses_a")],
      })
      expect(summary((await searchSessionText(ctx, "deploy")).results)).toEqual(["ses_a"])
    }
  })

  test("output that isn't a list of results finds nothing", async () => {
    for (const search of [() => ({ results: "none" }), () => null]) {
      const { ctx } = searchHost({ search })
      expect(await searchSessionText(ctx, "deploy")).toEqual({ status: "ok", results: [] })
    }
    for (const format of ["garbage", "empty"] as const) {
      const { ctx } = searchHost({ format })
      expect(await searchSessionText(ctx, "deploy")).toEqual({ status: "ok", results: [] })
    }
  })

  test("a failing search reports its error", async () => {
    const failing = (error: unknown) =>
      searchHost({
        search: () => {
          throw error
        },
      }).ctx
    expect(await searchSessionText(failing(new Error("database is locked")), "deploy")).toEqual({
      status: "error",
      message: "database is locked",
      results: [],
    })
    expect(await searchSessionText(failing("busy"), "deploy")).toEqual({
      status: "error",
      message: "busy",
      results: [],
    })
  })

  test("a failure in the looser search fails the whole search", async () => {
    const { ctx } = searchHost({
      search: (input) => {
        if (looseSearch(String(input.query))) throw new Error("timeout")
        return { results: [] }
      },
    })
    expect(await searchSessionText(ctx, "deploy staging ")).toEqual({
      status: "error",
      message: "timeout",
      results: [],
    })
  })
})

describe("excerpts", () => {
  test("only text from users, assistants, compactions and titles counts", async () => {
    const { ctx } = searchHost({
      search: answers([
        {
          sessionID: "ses_a",
          matches: [
            hit("from a tool", { type: "tool" }),
            hit("thinking", { type: "reasoning" }),
            { type: "user", snippet: 42 },
            hit("   "),
            hit("summary", { type: "compaction" }),
          ],
        },
      ]),
      sessions: [session("ses_a")],
    })
    const [result] = (await searchSessionText(ctx, "deploy")).results
    expect(result.matches.map((match) => [match.kind, match.text])).toEqual([["compaction", "summary"]])
  })

  test("a time that can't be read and a missing message id are left out", async () => {
    const { ctx } = searchHost({
      search: answers([
        {
          sessionID: "ses_a",
          matches: [hit("one", { time: "yesterday", messageID: 7 }), hit("two", { time: 1_700_000_000 })],
        },
      ]),
      sessions: [session("ses_a")],
    })
    const [result] = (await searchSessionText(ctx, "deploy")).results
    expect(result.matches).toEqual([
      { text: "one", kind: "user", session: "ses_a" },
      { text: "two", kind: "user", session: "ses_a", messageID: "msg_two" },
    ])
  })

  test("at most three excerpts, each text once", async () => {
    const { ctx } = searchHost({
      search: answers([
        {
          sessionID: "ses_a",
          matches: [hit("one"), hit("one", { type: "assistant" }), hit("two"), hit("three"), hit("four")],
        },
      ]),
      sessions: [session("ses_a")],
    })
    const [result] = (await searchSessionText(ctx, "deploy")).results
    expect(result.matches.map((match) => `${match.kind}:${match.text}`)).toEqual(["user:one", "user:two", "user:three"])
  })

  test("a title match shows only when no message matched", async () => {
    const { ctx } = searchHost({
      search: answers([
        { sessionID: "ses_a", matches: [hit("Deploy notes", { type: "title" }), hit("deploy it")] },
        { sessionID: "ses_b", matches: [hit("Deploy plan", { type: "title" })] },
        { sessionID: "ses_c", matches: [hit("from a tool", { type: "tool" })] },
        { sessionID: "ses_d" },
      ]),
      sessions: [session("ses_a"), session("ses_b"), session("ses_c"), session("ses_d")],
    })
    const { results } = await searchSessionText(ctx, "deploy")
    expect(results.map((result) => [result.sessionID, result.matches.map((match) => match.kind)])).toEqual([
      ["ses_a", ["user"]],
      ["ses_b", ["title"]],
    ])
  })
})

describe("sessions", () => {
  test("results for sessions that can't be read, or without a session id, are left out", async () => {
    const { ctx } = searchHost({
      search: answers([
        { sessionID: "ses_gone", matches: [hit("deploy")] },
        { matches: [hit("deploy")] },
        { sessionID: 12, matches: [hit("deploy")] },
        { sessionID: "ses_a", matches: [hit("deploy")] },
      ]),
      sessions: [session("ses_a")],
    })
    expect(summary((await searchSessionText(ctx, "deploy")).results)).toEqual(["ses_a"])
  })

  test("a subagent's matches join its main session's entry, at the rank of the first match", async () => {
    const { ctx, calls } = searchHost({
      search: answers([
        { sessionID: "ses_child", matches: [hit("deploy from the subagent")] },
        { sessionID: "ses_other", matches: [hit("deploy elsewhere")] },
        { sessionID: "ses_root", matches: [hit("deploy from the main session")] },
        { sessionID: "ses_grandchild", matches: [hit("deploy deeper")] },
      ]),
      sessions: [
        session("ses_root", { title: "Main" }),
        session("ses_child", { parentID: "ses_root" }),
        session("ses_grandchild", { parentID: "ses_child" }),
        session("ses_other"),
      ],
    })
    const { results } = await searchSessionText(ctx, "deploy")
    expect(summary(results)).toEqual(["ses_root", "ses_other"])
    expect(results[0].title).toBe("Main")
    expect(results[0].matches.map((match) => [match.text, match.session, match.subagent ?? false])).toEqual([
      ["deploy from the subagent", "ses_child", true],
      ["deploy from the main session", "ses_root", false],
      ["deploy deeper", "ses_grandchild", true],
    ])
    // Each session is read once per search.
    expect(calls.get.filter((id) => id === "ses_root")).toHaveLength(1)
    expect(calls.get.filter((id) => id === "ses_child")).toHaveLength(1)
  })

  test("a subagent whose parent can't be read stands for itself", async () => {
    const { ctx } = searchHost({
      search: answers([{ sessionID: "ses_child", matches: [hit("deploy")] }]),
      sessions: [session("ses_child", { parentID: "ses_deleted" })],
    })
    const { results } = await searchSessionText(ctx, "deploy")
    expect(summary(results)).toEqual(["ses_child"])
    expect(results[0].matches[0]).not.toHaveProperty("subagent")
  })

  test("parents are followed at most eight levels up", async () => {
    const chain = Array.from({ length: 11 }, (_, i) => session(`ses_${i}`, i ? { parentID: `ses_${i - 1}` } : {}))
    const { ctx } = searchHost({
      search: answers([{ sessionID: "ses_10", matches: [hit("deploy")] }]),
      sessions: chain,
    })
    expect(summary((await searchSessionText(ctx, "deploy")).results)).toEqual(["ses_2"])
  })

  test("reports whether a session is archived or a fork, and an untitled session's title as empty", async () => {
    const { ctx } = searchHost({
      search: answers([
        { sessionID: "ses_archived", matches: [hit("archived deploy")] },
        { sessionID: "ses_fork", matches: [hit("forked deploy")] },
        { sessionID: "ses_untitled", matches: [hit("untitled deploy")] },
      ]),
      sessions: [
        session("ses_archived", { archived: 3_000 }),
        session("ses_fork", { fork: "ses_elsewhere" }),
        session("ses_untitled", { title: "" }),
      ],
    })
    const { results } = await searchSessionText(ctx, "deploy")
    expect(results.map((result) => [result.sessionID, result.archived, result.fork, result.title])).toEqual([
      ["ses_archived", true, false, "Session ses_archived"],
      ["ses_fork", false, true, "Session ses_fork"],
      ["ses_untitled", false, false, ""],
    ])
  })

  test("an archived fork keeps one reference to a repeated new message after another match is deleted", async () => {
    const { ctx } = searchHost({
      search: answers([
        { sessionID: "ses_deleted", matches: [hit("deploy")] },
        { sessionID: "ses_source", matches: [hit("shared deploy")] },
        {
          sessionID: "ses_fork",
          matches: [
            hit("shared deploy"),
            hit("retry deploy", { messageID: "msg_retry" }),
            hit("retry deploy", { messageID: "msg_copy" }),
          ],
        },
      ]),
      sessions: [session("ses_source"), session("ses_fork", { fork: "ses_source", archived: 3_000 })],
    })
    const { results } = await searchSessionText(ctx, "deploy")
    expect(results.map((row) => row.sessionID)).toEqual(["ses_source", "ses_fork"])
    expect(results[1]).toMatchObject({
      archived: true,
      fork: true,
      matches: [{ session: "ses_fork", messageID: "msg_retry", text: "retry deploy" }],
    })
    expect(results[1].matches).toHaveLength(1)
  })

  test("a fork lists only the excerpts it added, and drops out when it added none", async () => {
    const { ctx } = searchHost({
      search: answers([
        { sessionID: "ses_fork_new", matches: [hit("shared deploy"), hit("new in the fork")] },
        { sessionID: "ses_fork_copy", matches: [hit("Deploy title", { type: "title" }), hit("shared deploy")] },
        { sessionID: "ses_fork_twin", matches: [hit("new in the fork")] },
        { sessionID: "ses_fork_title", matches: [hit("Deploy forked", { type: "title" })] },
        { sessionID: "ses_original", matches: [hit("shared deploy")] },
      ]),
      sessions: [
        session("ses_original"),
        session("ses_fork_new", { fork: "ses_original" }),
        session("ses_fork_copy", { fork: "ses_original" }),
        session("ses_fork_twin", { fork: "ses_original" }),
        session("ses_fork_title", { fork: "ses_original" }),
      ],
    })
    const { results } = await searchSessionText(ctx, "deploy")
    expect(results.map((result) => [result.sessionID, result.matches.map((match) => match.text)])).toEqual([
      ["ses_fork_new", ["new in the fork"]],
      ["ses_fork_title", ["Deploy forked"]],
      ["ses_original", ["shared deploy"]],
    ])
  })
})
