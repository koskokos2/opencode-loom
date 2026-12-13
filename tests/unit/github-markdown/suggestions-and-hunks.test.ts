import { describe, expect, test } from "bun:test"
import { ALERT_KINDS, hunkLines, hunkRange, relativeTime, splitSuggestions, suggestionsOf } from "../../support/seams"

describe("splitSuggestions", () => {
  test("an unclosed suggestion runs to the end of the comment", () => {
    expect(splitSuggestions("Try:\n```suggestion\nconst a = 1\nconst b = 2")).toEqual([
      { kind: "markdown", text: "Try:" },
      { kind: "suggestion", lines: ["const a = 1", "const b = 2"] },
    ])
  })

  test("recognises tilde fences, indented fences and any letter case", () => {
    expect(suggestionsOf("  ~~~Suggestion\nfixed()\n~~~")).toEqual([["fixed()"]])
  })

  test("a suggestion closes only on a matching fence at least as long", () => {
    expect(suggestionsOf("````suggestion\n```\nstill inside\n~~~~\n````")).toEqual([["```", "still inside", "~~~~"]])
  })

  test("keeps several suggestions apart and drops blank Markdown between them", () => {
    expect(splitSuggestions("```suggestion\na\n```\n\n```suggestion\nb\n```")).toEqual([
      { kind: "suggestion", lines: ["a"] },
      { kind: "suggestion", lines: ["b"] },
    ])
  })

  test("a comment without suggestions is one Markdown part", () => {
    expect(splitSuggestions("Looks good\n```ts\nconst x = 1\n```")).toEqual([
      { kind: "markdown", text: "Looks good\n```ts\nconst x = 1\n```" },
    ])
    expect(splitSuggestions("")).toEqual([])
  })
})

describe("hunkLines", () => {
  test("numbers removed lines on the old side and the rest on the new side", () => {
    expect(hunkLines("@@ -10,3 +20,3 @@ fn()\n a\n-b\n+c\n\\ No newline at end of file\n d")).toEqual([
      { kind: "ctx", num: 20, text: "a" },
      { kind: "del", num: 11, text: "b" },
      { kind: "add", num: 21, text: "c" },
      { kind: "ctx", num: 22, text: "d" },
    ])
  })

  test("ignores lines before the first hunk header", () => {
    expect(hunkLines("diff --git a/x b/x\n+not yet\n@@ -1 +1 @@\n+yes")).toEqual([{ kind: "add", num: 1, text: "yes" }])
  })

  test("hunkRange strips carriage returns from the lines it returns", () => {
    expect(hunkRange("@@ -1,2 +1,2 @@\n a\r\n+b\r", 1, 2)).toEqual(["a", "b"])
  })
})

describe("relativeTime", () => {
  const now = Date.parse("2026-06-15T12:00:00Z")
  test("uses the largest whole unit, in the past and the future", () => {
    expect(relativeTime(now - 2 * 365 * 86_400_000, now)).toBe("2 years ago")
    expect(relativeTime(now - 65 * 86_400_000, now)).toBe("2 months ago")
    expect(relativeTime(now - 14 * 86_400_000, now)).toBe("2 weeks ago")
    expect(relativeTime(now + 2 * 86_400_000, now)).toBe("in 2 days")
    expect(relativeTime(now + 86_400_000, now)).toBe("tomorrow")
    expect(relativeTime(now - 130_000, now)).toBe("2 minutes ago")
    expect(relativeTime(now - 59_000, now)).toBe("just now")
  })
})

test("alert kinds follow GitHub's five alerts", () => {
  expect([...ALERT_KINDS]).toEqual(["note", "tip", "important", "warning", "caution"])
})
