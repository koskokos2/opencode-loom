import { describe, expect, test } from "bun:test"
import { DEFAULT_COMMIT_INSTRUCTIONS, type DraftCommitResult } from "../../support/seams"
import { createRepo } from "../../support/git-fixture"
import { startPlugin } from "../../support/plugin-host"

type Generate = (input: { prompt: string }, options?: { signal?: AbortSignal }) => Promise<unknown>

/** A plugin whose model answers with `reply` and records every prompt and signal it was given. */
const withModel = async (reply: Generate) => {
  const calls: { prompt: string; signal?: AbortSignal }[] = []
  const host = await startPlugin({
    generateText: (input, options) => {
      calls.push({ prompt: input.prompt, signal: options?.signal })
      return reply(input, options)
    },
  })
  return { ...host, calls }
}
const replying = (text: string) => withModel(async () => ({ text }))

describe("drafting a commit message", () => {
  test("asks the model about the staged changes and recent subjects", async () => {
    const repo = createRepo()
    repo.commit("Add widgets", { "widget.ts": "export const widget = 1\n" })
    repo.write("widget.ts", "export const widget = 2\n").git("add", "widget.ts")
    const { rpc, calls, signal } = await replying("Bump the widget")
    const result = (await rpc.gitDraftCommit({ directory: repo.dir }, signal())) as DraftCommitResult
    expect(result).toEqual({ ok: true, message: "Bump the widget", output: "" })
    const [{ prompt }] = calls
    expect(prompt).toStartWith(DEFAULT_COMMIT_INSTRUCTIONS)
    expect(prompt).toContain("\nRecent commit subjects:\nAdd widgets\nInitial")
    expect(prompt).toContain("\nChanged files (staged):\nwidget.ts | 2 +-")
    expect(prompt).toContain("\nDiff:\ndiff --git a/widget.ts b/widget.ts")
    expect(prompt).toContain("+export const widget = 2")
  })

  test("uses custom instructions and describes working-copy changes when nothing is staged", async () => {
    const repo = createRepo()
    repo.write("new.txt", "n\n")
    const { rpc, calls, signal } = await replying("Add a file")
    await rpc.gitDraftCommit({ directory: repo.dir, instructions: "  Write in haiku.  " }, signal())
    expect(calls[0].prompt).toStartWith("Write in haiku.\n")
    expect(calls[0].prompt).toContain("Changed files (working):\nnew file: new.txt")
    expect(calls[0].prompt).not.toContain("Diff:")
  })

  test("blank instructions fall back to the defaults", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n")
    const { rpc, calls, signal } = await replying("Edit")
    await rpc.gitDraftCommit({ directory: repo.dir, instructions: "   " }, signal())
    expect(calls[0].prompt).toStartWith(DEFAULT_COMMIT_INSTRUCTIONS)
  })

  test.each([
    ["a code fence", "```text\nFix the parser\n```", "Fix the parser"],
    ["quotes", `"Fix the parser"`, "Fix the parser"],
    ["backticks and padding", "  `Fix the parser`  \n", "Fix the parser"],
    [
      "a fenced body",
      "```\nFix the parser\n\nIt dropped the last token.\n```",
      "Fix the parser\n\nIt dropped the last token.",
    ],
  ])("strips %s around the model's answer", async (_label, reply, expected) => {
    const repo = createRepo()
    repo.write("README.md", "edited\n")
    const { rpc, signal } = await replying(reply)
    expect(await rpc.gitDraftCommit({ directory: repo.dir }, signal())).toEqual({
      ok: true,
      message: expected,
      output: "",
    })
  })

  test("an empty answer is reported", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n")
    const { rpc, signal } = await replying("```\n```")
    expect(await rpc.gitDraftCommit({ directory: repo.dir }, signal())).toEqual({
      ok: false,
      message: "",
      output: "Model returned an empty commit message.",
    })
  })

  test("a model failure is reported instead of thrown", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n")
    const failing = await withModel(async () => Promise.reject(new Error("No model configured")))
    expect(await failing.rpc.gitDraftCommit({ directory: repo.dir }, failing.signal())).toEqual({
      ok: false,
      message: "",
      output: "No model configured",
    })
    const odd = await withModel(async () => Promise.reject("quota exceeded"))
    expect(await odd.rpc.gitDraftCommit({ directory: repo.dir }, odd.signal())).toEqual({
      ok: false,
      message: "",
      output: "quota exceeded",
    })
  })

  test("a clean checkout has nothing to summarize and the model isn't asked", async () => {
    const { rpc, calls, signal } = await replying("unused")
    expect(await rpc.gitDraftCommit({ directory: createRepo().dir }, signal())).toEqual({
      ok: false,
      message: "",
      output: "No changes to summarize.",
    })
    expect(calls).toEqual([])
  })

  test("a relative folder is refused", async () => {
    const { rpc, signal } = await replying("unused")
    expect(await rpc.gitDraftCommit({ directory: "repo" }, signal())).toEqual({
      ok: false,
      message: "",
      output: "Not an absolute path.",
    })
  })
})

describe("polishing text", () => {
  test("sends the instructions and the text as JSON, and returns the model's answer", async () => {
    const { rpc, calls } = await replying("Polished text.")
    const signal = new AbortController().signal
    const result = await rpc.polishText(
      { text: 'Say "hi"\nthere', kind: "description", instructions: "Fix the grammar." },
      { signal },
    )
    expect(result).toBe("Polished text.")
    expect(calls[0].prompt).toBe(
      [
        "Fix the grammar.",
        "",
        "Edit only the supplied text, which may be a fragment. Return only the edited text, without a wrapper.",
        'Text to edit (JSON string): "Say \\"hi\\"\\nthere"',
      ].join("\n"),
    )
    expect(calls[0].signal).toBe(signal)
  })

  test("commit messages keep their shape", async () => {
    const { rpc, calls, signal } = await replying("Fix parser")
    await rpc.polishText({ text: "fix parser", kind: "commit", instructions: "Tidy." }, signal())
    expect(calls[0].prompt.split("\n")[1]).toBe(
      "Keep the commit subject and body structure. Aim for a subject under 72 characters.",
    )
  })

  test("a blank answer is an error", async () => {
    const { rpc, signal } = await replying(" \n ")
    await expect(rpc.polishText({ text: "x", kind: "commit", instructions: "" }, signal())).rejects.toThrow(
      "Model returned no text.",
    )
  })

  test("a model failure is passed on", async () => {
    const { rpc, signal } = await withModel(async () => Promise.reject(new Error("rate limited")))
    await expect(rpc.polishText({ text: "x", kind: "commit", instructions: "" }, signal())).rejects.toThrow(
      "rate limited",
    )
  })
})
