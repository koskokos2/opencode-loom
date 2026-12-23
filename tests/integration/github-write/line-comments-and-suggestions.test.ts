import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { fakeGh, ghCalls, type GhRule } from "../../support/fake-gh"
import { commentPullRequestLines, commitSuggestion, type GitResult } from "../../support/seams"
import { call, fields, SHA, typedFields, usePlugin } from "./helpers"

const host = usePlugin()

describe("commenting on lines of a pull request's diff", () => {
  const position = { repo: "acme/web", number: 7, commitId: SHA, path: "src/app.ts", body: "Why this?" }

  test("comments on one new-file line and returns the comment's link", async () => {
    fakeGh([
      {
        args: ["repos/acme/web/pulls/7/comments"],
        json: { id: 5, html_url: "https://github.com/acme/web/pull/7#discussion_r5" },
      },
    ])
    const result = await call<GitResult & { url?: string }>(host, "githubCommentLines", {
      ...position,
      body: "  Why this?\n",
      line: 12,
      side: "RIGHT",
    })
    expect(result).toEqual({ ok: true, output: "", url: "https://github.com/acme/web/pull/7#discussion_r5" })
    const [sent] = ghCalls()
    expect(sent.args.slice(0, 2)).toEqual(["api", "repos/acme/web/pulls/7/comments"])
    expect(fields(sent)).toEqual({ body: "Why this?", commit_id: SHA, path: "src/app.ts", line: "12", side: "RIGHT" })
    // The line goes as a number, so GitHub doesn't reject it as a string.
    expect(typedFields(sent)).toEqual(["line"])
  })

  test("comments on a range, starting on the same side by default", async () => {
    fakeGh([{ args: ["api"], json: {} }])
    expect(await commentPullRequestLines({ ...position, line: 20, startLine: 15, side: "LEFT" })).toEqual({
      ok: true,
      output: "",
    })
    const [sent] = ghCalls()
    expect(fields(sent)).toMatchObject({ line: "20", side: "LEFT", start_line: "15", start_side: "LEFT" })
    expect(typedFields(sent)).toEqual(["line", "start_line"])
  })

  test("comments on a range that starts on the other side", async () => {
    fakeGh([{ args: ["api"], json: {} }])
    await commentPullRequestLines({ ...position, line: 4, side: "RIGHT", startLine: 3, startSide: "LEFT" })
    expect(fields(ghCalls()[0])).toMatchObject({ line: "4", side: "RIGHT", start_line: "3", start_side: "LEFT" })
  })

  test.each([
    ["the same line", 9],
    ["zero", 0],
    ["a fractional line", 2.5],
  ])("treats a range starting on %s as a single line", async (_name, startLine) => {
    fakeGh([{ args: ["api"], json: {} }])
    await commentPullRequestLines({ ...position, line: 9, side: "RIGHT", startLine, startSide: "LEFT" })
    expect(Object.keys(fields(ghCalls()[0]))).toEqual(["body", "commit_id", "path", "line", "side"])
  })

  test("succeeds without a link when GitHub's reply isn't JSON", async () => {
    fakeGh([{ args: ["api"], stdout: "created" }])
    expect(await commentPullRequestLines({ ...position, line: 1, side: "RIGHT" })).toEqual({ ok: true, output: "" })
  })

  test("succeeds without a link when the reply has none", async () => {
    fakeGh([{ args: ["api"], json: { id: 5 } }])
    expect(await commentPullRequestLines({ ...position, line: 1, side: "RIGHT" })).toEqual({ ok: true, output: "" })
  })

  test("reports GitHub's refusal of a line outside the diff", async () => {
    fakeGh([
      {
        args: ["api"],
        code: 1,
        stdout: '{"message":"Validation Failed"}',
        stderr: "gh: Validation Failed (HTTP 422)\nline must be part of the diff",
      },
    ])
    expect(await commentPullRequestLines({ ...position, line: 999, side: "RIGHT" })).toEqual({
      ok: false,
      output: 'gh: Validation Failed (HTTP 422)\nline must be part of the diff\n{"message":"Validation Failed"}',
    })
  })

  test("falls back to a generic message when gh fails silently", async () => {
    fakeGh([{ args: ["api"], code: 1 }])
    expect(await commentPullRequestLines({ ...position, line: 1, side: "RIGHT" })).toEqual({
      ok: false,
      output: "Couldn't post comment",
    })
  })

  test.each([
    ["a repo without an owner", { repo: "web" }, "Invalid pull request"],
    ["a zero PR number", { number: 0 }, "Invalid pull request"],
    ["a short commit", { commitId: SHA.slice(0, 7) }, "Invalid comment position"],
    ["an uppercase commit", { commitId: SHA.toUpperCase() }, "Invalid comment position"],
    ["an empty path", { path: "" }, "Invalid comment position"],
    ["line zero", { line: 0 }, "Invalid comment position"],
    ["a fractional line", { line: 1.5 }, "Invalid comment position"],
    ["a blank body", { body: " \n" }, "Comment cannot be empty"],
  ])("refuses %s without calling gh", async (_name, change, output) => {
    fakeGh([])
    expect(await commentPullRequestLines({ ...position, line: 3, side: "RIGHT", ...change })).toEqual({
      ok: false,
      output,
    })
    expect(ghCalls()).toEqual([])
  })
})

const FILE = "one\ntwo\nthree\nfour\n"
const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64")
const contents = (text: string, extra: Record<string, unknown> = {}): GhRule => ({
  args: ["/^repos\\/acme\\/web\\/contents\\//"],
  json: { type: "file", encoding: "base64", content: base64(text), sha: "blob-1", ...extra },
})
const suggestion = {
  repo: "acme/web",
  branch: "feature/login",
  path: "src/app.ts",
  startLine: 2,
  endLine: 3,
  original: ["two", "three"],
  replacement: ["2", "3", "3.5"],
  message: "Apply suggestion from review",
}

/** Commits `input` and returns the result, the `PUT` call, and the fields it sent. */
async function commitAndCapture(input: Parameters<typeof commitSuggestion>[0], file = FILE) {
  fakeGh([{ args: ["PUT"], json: { commit: { sha: "c1" } } }, contents(file)])
  const result = await call(host, "githubCommitSuggestion", input)
  const put = ghCalls().find((c) => c.args.includes("PUT"))!
  // `gh` can't follow a renamed repository's redirect with a body from `--input`.
  expect(put.args).not.toContain("--input")
  const { message, content, sha, branch } = fields(put)
  const path = content.slice(1)
  const request = { message, content: put.input!, sha, branch }
  return { result, request, path, put }
}

describe("committing a review suggestion", () => {
  test("replaces the suggested lines on the PR's branch and keeps the rest of the file", async () => {
    const { result, request, path, put } = await commitAndCapture(suggestion)
    expect(result).toEqual({ ok: true, output: "" })
    expect(ghCalls()[0].args).toEqual(["api", "repos/acme/web/contents/src/app.ts?ref=feature%2Flogin"])
    expect(put.args.slice(0, 4)).toEqual(["api", "-X", "PUT", "repos/acme/web/contents/src/app.ts"])
    expect({ ...request, content: Buffer.from(request.content, "base64").toString("utf8") }).toEqual({
      message: "Apply suggestion from review",
      content: "one\n2\n3\n3.5\nfour\n",
      sha: "blob-1",
      branch: "feature/login",
    })
    expect(existsSync(path)).toBe(false)
  })

  test("keeps Windows line endings and can remove lines", async () => {
    const { request } = await commitAndCapture(
      { ...suggestion, startLine: 1, endLine: 1, original: ["one"], replacement: [] },
      "one\r\ntwo\r\n",
    )
    expect(Buffer.from(request.content, "base64").toString("utf8")).toBe("two\r\n")
  })

  test("writes nothing to a file that isn't UTF-8", async () => {
    const latin1 = Buffer.from("caf\xe9\ntwo\nthree\n", "latin1").toString("base64")
    fakeGh([contents("", { content: latin1 })])
    const result = await commitSuggestion(suggestion)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("isn't UTF-8")
    expect(ghCalls()).toHaveLength(1)
  })

  test("keeps a byte order mark, and text that really contains a replacement character", async () => {
    for (const mark of ["", "\uFEFF"]) {
      const { result, request } = await commitAndCapture(
        { ...suggestion, startLine: 1, endLine: 1, original: [`${mark}one`], replacement: ["1"] },
        "\uFEFFone\n\uFFFD caf\u00e9\n",
      )
      expect(result).toEqual({ ok: true, output: "" })
      expect(Buffer.from(request.content, "base64")).toEqual(Buffer.from("\uFEFF1\n\uFFFD caf\u00e9\n"))
    }
  })

  test("encodes each part of the path in the URL", async () => {
    fakeGh([contents("a b\n")])
    await commitSuggestion({ ...suggestion, path: "docs/read me#1.md", startLine: 1, endLine: 1, original: ["x"] })
    expect(ghCalls()[0].args[1]).toBe("repos/acme/web/contents/docs/read%20me%231.md?ref=feature%2Flogin")
  })

  test("commits to a branch whose name needs escaping", async () => {
    const { result, request } = await commitAndCapture({ ...suggestion, branch: "deps/@scope/fix#12" })
    expect(result).toEqual({ ok: true, output: "" })
    expect(ghCalls()[0].args[1]).toBe("repos/acme/web/contents/src/app.ts?ref=deps%2F%40scope%2Ffix%2312")
    expect(request.branch).toBe("deps/@scope/fix#12")
  })

  test("writes nothing when the lines changed since the suggestion was made", async () => {
    fakeGh([contents("one\nTWO\nthree\n")])
    expect(await commitSuggestion(suggestion)).toEqual({
      ok: false,
      output: "The code changed since the suggestion was made, so it can't be committed as is",
    })
    expect(ghCalls()).toHaveLength(1)
  })

  test("writes nothing when the file is now shorter than the suggestion", async () => {
    fakeGh([contents("one\ntwo")])
    expect((await commitSuggestion(suggestion)).output).toBe(
      "The code changed since the suggestion was made, so it can't be committed as is",
    )
  })

  test.each([
    ["a directory", [{ name: "a" }]],
    ["a symlink", { type: "symlink", target: "x", sha: "s" }],
    ["a file without text", { type: "file", encoding: "none", content: "", sha: "s" }],
    ["a file without a blob sha", { type: "file", encoding: "base64", content: base64(FILE) }],
  ])("refuses when GitHub returns %s", async (_name, reply) => {
    fakeGh([{ args: ["/contents/"], json: reply }])
    expect(await commitSuggestion(suggestion)).toEqual({
      ok: false,
      output: "GitHub didn't return the file's text, so the suggestion can't be committed there",
    })
  })

  test("refuses when the file reply isn't JSON", async () => {
    fakeGh([{ args: ["/contents/"], stdout: "oops" }])
    expect((await commitSuggestion(suggestion)).ok).toBe(false)
    expect(ghCalls()).toHaveLength(1)
  })

  test("reports a file it can't read", async () => {
    fakeGh([{ args: ["/contents/"], code: 1, stderr: "HTTP 404: Not Found" }])
    expect(await commitSuggestion(suggestion)).toEqual({ ok: false, output: "HTTP 404: Not Found" })
  })

  test("falls back to a generic message when the read fails silently", async () => {
    fakeGh([{ args: ["/contents/"], code: 1 }])
    expect(await commitSuggestion(suggestion)).toEqual({ ok: false, output: "Couldn't read the file on GitHub" })
  })

  test("reports a refused commit", async () => {
    fakeGh([{ args: ["PUT"], code: 1, stderr: "HTTP 409: is at blob-2 but expected blob-1" }, contents(FILE)])
    expect(await commitSuggestion(suggestion)).toEqual({
      ok: false,
      output: "HTTP 409: is at blob-2 but expected blob-1",
    })
  })

  test("falls back to a generic message when the commit fails silently", async () => {
    fakeGh([{ args: ["PUT"], code: 1 }, contents(FILE)])
    expect(await commitSuggestion(suggestion)).toEqual({ ok: false, output: "Couldn't commit the suggestion" })
  })

  test.each([
    ["a repo without an owner", { repo: "web" }],
    ["a branch starting with a dash", { branch: "-x" }],
    ["a branch with '..'", { branch: "a..b" }],
    ["a branch with a space", { branch: "a b" }],
    ["an empty path", { path: "" }],
    ["a path with '..'", { path: "src/../secret" }],
    ["a path with '.'", { path: "./src/app.ts" }],
    ["a path with an empty part", { path: "src//app.ts" }],
    ["a start line of zero", { startLine: 0, endLine: 1, original: ["one", "two"] }],
    ["an end before the start", { startLine: 3, endLine: 2 }],
    ["a fractional line", { startLine: 1.5 }],
    ["original lines that don't fit the range", { original: ["two"] }],
    ["a blank message", { message: "  " }],
  ])("refuses %s without calling gh", async (_name, change) => {
    fakeGh([])
    expect(await commitSuggestion({ ...suggestion, ...change })).toEqual({ ok: false, output: "Invalid suggestion" })
    expect(ghCalls()).toEqual([])
  })
})
