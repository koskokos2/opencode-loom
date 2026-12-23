import { describe, expect, test } from "bun:test"
import {
  alertMarker,
  githubRefs,
  hunkRange,
  relativeTime,
  splitSuggestions,
  suggestionsOf,
  withTimeTags,
} from "../../support/seams"

describe("suggestions", () => {
  test("splits a comment around its suggestion blocks", () => {
    const body = "Use a constant:\r\n```suggestion\r\nconst LIMIT = 10\r\n```\r\nThanks"
    expect(splitSuggestions(body)).toEqual([
      { kind: "markdown", text: "Use a constant:\r" },
      { kind: "suggestion", lines: ["const LIMIT = 10"] },
      { kind: "markdown", text: "Thanks" },
    ])
  })

  test("keeps other code blocks, an empty suggestion deletes lines", () => {
    const body = "````ts\n```suggestion\nnot one\n```\n````\n\n```suggestion\n```"
    expect(suggestionsOf(body)).toEqual([[]])
    expect(splitSuggestions(body)[0]).toEqual({ kind: "markdown", text: "````ts\n```suggestion\nnot one\n```\n````\n" })
  })

  test("a line of inline code in three backticks doesn't open a fence", () => {
    expect(suggestionsOf("```npm i```\n\n```suggestion\nconst LIMIT = 10\n```")).toEqual([["const LIMIT = 10"]])
    // A tilde fence may have backticks on its first line.
    expect(suggestionsOf("~~~ `sh`\n```suggestion\nnot one\n```\n~~~")).toEqual([])
  })

  test("reads the commented lines from the diff hunk", () => {
    const hunk = "@@ -10,4 +10,5 @@ fn()\n a\n-b\n+c\n+d\n e"
    expect(hunkRange(hunk, 11, 12)).toEqual(["c", "d"])
    expect(hunkRange(hunk, 12, 14)).toBeUndefined()
  })
})

describe("GitHub rendering", () => {
  test("finds alert markers", () => {
    expect(alertMarker("[!WARNING]\nBe careful")).toEqual({ kind: "warning", length: 11 })
    expect(alertMarker("[!note]")).toEqual({ kind: "note", length: 7 })
    expect(alertMarker("Just a [!NOTE] quote")).toBeUndefined()
  })

  test("links references, mentions and commits", () => {
    const refs = (text: string) => githubRefs(text, "acme/web").map((ref) => [ref.text, ref.url])
    expect(refs("Fixes #12 and acme/api#3, see a1b2c3d by @jane-doe for @acme/payments")).toEqual([
      ["#12", "https://github.com/acme/web/issues/12"],
      ["acme/api#3", "https://github.com/acme/api/issues/3"],
      ["a1b2c3d", "https://github.com/acme/web/commit/a1b2c3d"],
      ["@jane-doe", "https://github.com/jane-doe"],
      ["@acme/payments", "https://github.com/orgs/acme/teams/payments"],
    ])
    expect(refs("mail me@example.com, 1234567, deadbeef, url/#5, d41d8cd98f00b204e9800998ecf8427e")).toEqual([])
    expect(refs("Thanks @acme/payments.")).toEqual([["@acme/payments", "https://github.com/orgs/acme/teams/payments"]])
    expect(refs("install @types/node")).toEqual([["@types", "https://github.com/types"]])
  })

  test("keeps relative-time dates and words them like GitHub", () => {
    expect(withTimeTags('<relative-time datetime="2026-12-11T09:43:44Z">Dec 11</relative-time>')).toBe(
      '<time datetime="2026-12-11T09:43:44Z">Dec 11</time>',
    )
    const now = Date.parse("2026-12-11T12:00:00Z")
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 hours ago")
    expect(relativeTime(now - 86_400_000, now)).toBe("yesterday")
    expect(relativeTime(now - 10_000, now)).toBe("just now")
  })
})
