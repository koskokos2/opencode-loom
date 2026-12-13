import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, resetGh, type GhRule } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { pullRequestFilePatches, pullRequestViewedFiles, type PrFilePatches } from "../../support/seams"
import { argValue, exactly, LOGGED_OUT, Q } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

const viewedPage = (files: [string, string][], next: string | null = null) => ({
  data: {
    repository: {
      pullRequest: {
        files: {
          nodes: files.map(([path, viewerViewedState]) => ({ path, viewerViewedState })),
          pageInfo: { hasNextPage: next !== null, endCursor: next },
        },
      },
    },
  },
})

describe("pullRequestViewedFiles", () => {
  test("reads the viewed state of every file, page by page", async () => {
    fakeGh([
      { args: [Q.viewed, "after=page-2"], json: viewedPage([["c.ts", "DISMISSED"]]) },
      {
        args: [Q.viewed],
        json: viewedPage(
          [
            ["a.ts", "VIEWED"],
            ["b.ts", "UNVIEWED"],
          ],
          "page-2",
        ),
      },
    ])

    expect(await pullRequestViewedFiles("acme/web", 6)).toEqual({
      ok: true,
      output: "",
      files: { "a.ts": "VIEWED", "b.ts": "UNVIEWED", "c.ts": "DISMISSED" },
    })
    const calls = ghCalls()
    expect(calls.map((call) => argValue(call.args, "after"))).toEqual([undefined, "page-2"])
    expect([
      argValue(calls[0].args, "owner"),
      argValue(calls[0].args, "name"),
      argValue(calls[0].args, "number"),
    ]).toEqual(["acme", "web", "6"])
  })

  test("stops at a page without a cursor or without files", async () => {
    fakeGh([{ args: [Q.viewed], json: viewedPage([["a.ts", "VIEWED"]], "") }])
    expect((await pullRequestViewedFiles("acme/web", 6)).files).toEqual({ "a.ts": "VIEWED" })
    fakeGh([{ args: [Q.viewed], json: { data: { repository: { pullRequest: null } } } }])
    expect(await pullRequestViewedFiles("acme/web", 6)).toEqual({ ok: true, output: "", files: {} })
  })

  test("keeps the files read before a page failed", async () => {
    fakeGh([
      { args: [Q.viewed, "after=page-2"], stderr: LOGGED_OUT, code: 4 },
      { args: [Q.viewed], json: viewedPage([["a.ts", "VIEWED"]], "page-2") },
    ])
    expect(await pullRequestViewedFiles("acme/web", 6)).toEqual({
      ok: false,
      output: LOGGED_OUT,
      files: { "a.ts": "VIEWED" },
    })
  })

  test("falls back to its own message when gh says nothing", async () => {
    fakeGh([{ args: [Q.viewed], code: 1 }])
    expect(await pullRequestViewedFiles("acme/web", 6)).toEqual({
      ok: false,
      output: "Couldn't load viewed files",
      files: {},
    })
  })

  test.each([
    ["acme", 1],
    ["acme/web extra", 1],
    ["acme/web", 0],
    ["acme/web", 2.5],
  ])("refuses %j #%d without asking gh", async (repo, number) => {
    expect(await pullRequestViewedFiles(repo, number)).toEqual({ ok: false, output: "Invalid pull request", files: {} })
    expect(ghCalls()).toEqual([])
  })

  test("githubViewedFiles passes the repo and number through", async () => {
    fakeGh([{ args: [Q.viewed], json: viewedPage([["x.ts", "VIEWED"]]) }])
    expect(await host.rpc.githubViewedFiles({ repo: "acme/web", number: 9 }, host.signal())).toEqual({
      ok: true,
      output: "",
      files: { "x.ts": "VIEWED" },
    })
  })
})

const SHA_A = "a".repeat(40)
const SHA_B = "b".repeat(40)
const SHA_C = "c".repeat(40)
const headRule = (repo: string, number: number, sha: string): GhRule => ({
  args: [exactly(`repos/${repo}/pulls/${number}`), "--jq", ".head.sha"],
  stdout: `${sha}\n`,
})
const filesUrl = (repo: string, number: number, page: number) =>
  `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`
const filesRule = (repo: string, number: number, page: number, items: unknown[], delayMs?: number): GhRule => ({
  args: [exactly(filesUrl(repo, number, page))],
  json: items,
  ...(delayMs ? { delayMs } : {}),
})
const restFile = (filename: string, overrides: Record<string, unknown> = {}) => ({
  filename,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: "@@ -1 +1 @@\n-old\n+new",
  ...overrides,
})
const waitFor = async (check: () => boolean, ms = 10_000) => {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > ms) throw new Error("Timed out")
    await Bun.sleep(5)
  }
}

describe("pullRequestFilePatches", () => {
  test("lists the changed files with GitHub's patches, at the head commit", async () => {
    fakeGh([
      headRule("acme/web", 4, SHA_A),
      filesRule("acme/web", 4, 1, [
        restFile("src/new.ts", { status: "added", additions: 5, deletions: 0 }),
        restFile("src/old.ts", { status: "removed", additions: 0, deletions: 3 }),
        restFile("src/moved.ts", { status: "renamed", previous_filename: "src/before.ts" }),
        restFile("src/copy.ts", { status: "copied", previous_filename: "src/copy.ts" }),
        restFile("logo.png", { status: "changed", patch: undefined }),
      ]),
    ])

    expect(await pullRequestFilePatches("acme/web", 4)).toEqual({
      ok: true,
      output: "",
      headSha: SHA_A,
      truncated: false,
      files: [
        { path: "src/new.ts", status: "A", added: 5, deleted: 0, patch: "@@ -1 +1 @@\n-old\n+new" },
        { path: "src/old.ts", status: "D", added: 0, deleted: 3, patch: "@@ -1 +1 @@\n-old\n+new" },
        {
          path: "src/moved.ts",
          oldPath: "src/before.ts",
          status: "R",
          added: 1,
          deleted: 1,
          patch: "@@ -1 +1 @@\n-old\n+new",
        },
        { path: "src/copy.ts", status: "C", added: 1, deleted: 1, patch: "@@ -1 +1 @@\n-old\n+new" },
        { path: "logo.png", status: "M", added: 1, deleted: 1 },
      ],
    })
    expect(ghCalls().map((call) => call.args.join(" "))).toEqual([
      "api repos/acme/web/pulls/4 --jq .head.sha",
      `api ${filesUrl("acme/web", 4, 1)}`,
      "api repos/acme/web/pulls/4 --jq .head.sha",
    ])
  })

  test("reads further pages while they are full", async () => {
    const full = Array.from({ length: 100 }, (_, i) => restFile(`f${i}.ts`))
    fakeGh([
      headRule("acme/web", 4, SHA_A),
      filesRule("acme/web", 4, 1, full),
      filesRule("acme/web", 4, 2, [restFile("last.ts")]),
    ])
    const result = await pullRequestFilePatches("acme/web", 4)
    expect([result.files.length, result.files.at(-1)?.path, result.truncated]).toEqual([101, "last.ts", false])
  })

  test(
    "says the list is cut short after 30 full pages",
    async () => {
      const full = Array.from({ length: 100 }, (_, i) => restFile(`f${i}.ts`))
      fakeGh([headRule("acme/web", 4, SHA_A), { args: ["/\\/files\\?per_page=100&page=/"], json: full }])
      const result = await pullRequestFilePatches("acme/web", 4)
      expect([result.ok, result.files.length, result.truncated]).toEqual([true, 3000, true])
      expect(ghCalls().filter((call) => call.args[1].includes("/files?"))).toHaveLength(30)
    },
    { timeout: 30_000 },
  )

  test("reads the list again when the PR moved on while it loaded", async () => {
    fakeGh([headRule("acme/web", 4, SHA_A), filesRule("acme/web", 4, 1, [restFile("first.ts")], 400)])
    const pending = pullRequestFilePatches("acme/web", 4)
    await waitFor(() => ghCalls().some((call) => call.args[1].includes("/files?")))
    // The fake gh read its reply as soon as it logged the call; only the calls after it see the new head.
    await Bun.sleep(100)
    fakeGh([headRule("acme/web", 4, SHA_B), filesRule("acme/web", 4, 1, [restFile("second.ts")])])

    expect(await pending).toEqual({
      ok: true,
      output: "",
      headSha: SHA_B,
      truncated: false,
      files: [expect.objectContaining({ path: "second.ts" })],
    })
  })

  test("gives up when the PR keeps moving", async () => {
    fakeGh([headRule("acme/web", 4, SHA_A), filesRule("acme/web", 4, 1, [], 400)])
    const pending = pullRequestFilePatches("acme/web", 4)
    for (const sha of [SHA_B, SHA_C]) {
      await waitFor(() => ghCalls().some((call) => call.args[1].includes("/files?")))
      await Bun.sleep(100)
      fakeGh([headRule("acme/web", 4, sha), filesRule("acme/web", 4, 1, [], 400)])
    }
    expect(await pending).toEqual({
      ok: false,
      output: "The pull request changed while its files were loading",
      files: [],
      truncated: false,
    })
  })

  test("reports a head it can't read", async () => {
    fakeGh([{ args: [exactly("repos/acme/web/pulls/4")], stderr: LOGGED_OUT, code: 4 }])
    expect(await pullRequestFilePatches("acme/web", 4)).toEqual({
      ok: false,
      output: LOGGED_OUT,
      files: [],
      truncated: false,
    })
    fakeGh([{ args: [exactly("repos/acme/web/pulls/4")], code: 1 }])
    expect(await pullRequestFilePatches("acme/web", 4)).toEqual({
      ok: false,
      output: "Couldn't read the pull request",
      files: [],
      truncated: false,
    })
  })

  test("reports an unexpected reply when gh answers without a commit", async () => {
    fakeGh([{ args: [exactly("repos/acme/web/pulls/4")], stdout: "null\n" }])
    expect(await pullRequestFilePatches("acme/web", 4)).toEqual({
      ok: false,
      output: "Unexpected response from GitHub CLI",
      files: [],
      truncated: false,
    })
    expect(ghCalls()).toHaveLength(1)
  })

  test("reports an unexpected reply when a page of files isn't a JSON list", async () => {
    fakeGh([
      headRule("acme/web", 4, SHA_A),
      { args: [exactly(filesUrl("acme/web", 4, 1))], stdout: "<html>proxy</html>" },
    ])
    expect(await pullRequestFilePatches("acme/web", 4)).toEqual({
      ok: false,
      output: "Unexpected response from GitHub CLI",
      files: [],
      truncated: false,
    })
  })

  test("reports a page that failed", async () => {
    fakeGh([
      headRule("acme/web", 4, SHA_A),
      { args: [exactly(filesUrl("acme/web", 4, 1))], stderr: "HTTP 502", code: 1 },
    ])
    expect(await pullRequestFilePatches("acme/web", 4)).toEqual({
      ok: false,
      output: "HTTP 502",
      files: [],
      truncated: false,
    })
    fakeGh([headRule("acme/web", 4, SHA_A), { args: [exactly(filesUrl("acme/web", 4, 1))], code: 1 }])
    expect((await pullRequestFilePatches("acme/web", 4)).output).toBe("Couldn't load the pull request's files")
  })

  test.each([
    ["acme", 1],
    ["acme/web", -1],
    ["acme/web", 1.5],
  ])("refuses %j #%d without asking gh", async (repo, number) => {
    expect(await pullRequestFilePatches(repo, number)).toEqual({
      ok: false,
      output: "Invalid pull request",
      files: [],
      truncated: false,
    })
    expect(ghCalls()).toEqual([])
  })

  test("githubPrFiles passes the repo and number through", async () => {
    fakeGh([headRule("acme/web", 12, SHA_A), filesRule("acme/web", 12, 1, [restFile("a.ts")])])
    const result = (await host.rpc.githubPrFiles({ repo: "acme/web", number: 12 }, host.signal())) as PrFilePatches
    expect([result.ok, result.headSha, result.files.map((file) => file.path)]).toEqual([true, SHA_A, ["a.ts"]])
  })
})
