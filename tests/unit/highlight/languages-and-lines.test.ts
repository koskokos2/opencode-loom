import { describe, expect, test } from "bun:test"
import { escapeHtml, highlightLines, languageOf, shouldSkipHighlight } from "../../support/seams"

const kw = (text: string) => `<span class="hljs-keyword">${text}</span>`
const num = (text: string) => `<span class="hljs-number">${text}</span>`
const comment = (text: string) => `<span class="hljs-comment">${text}</span>`

describe("languageOf", () => {
  test("picks the language from the file extension, ignoring case", () => {
    expect(languageOf("src/app.tsx")).toBe("typescript")
    expect(languageOf("lib/index.MJS")).toBe("javascript")
    expect(languageOf("docs/README.md")).toBe("markdown")
    expect(languageOf("site/index.html")).toBe("xml")
    expect(languageOf("components/Button.vue")).toBe("xml")
    expect(languageOf("scripts/deploy.zsh")).toBe("bash")
    expect(languageOf("Cargo.toml")).toBe("ini")
    expect(languageOf("include/vector.hpp")).toBe("cpp")
    expect(languageOf("schema.gql")).toBe("graphql")
  })

  test("recognises files known by their whole name", () => {
    expect(languageOf("Dockerfile")).toBe("dockerfile")
    expect(languageOf("tools/Makefile")).toBe("makefile")
    expect(languageOf(".env")).toBe("ini")
  })

  test("has no language for unknown or missing extensions", () => {
    expect(languageOf("LICENSE")).toBeUndefined()
    expect(languageOf("release.tar.gz")).toBeUndefined()
    expect(languageOf("")).toBeUndefined()
  })
})

describe("shouldSkipHighlight", () => {
  test("highlights ordinary files", () => {
    expect(shouldSkipHighlight(["const a = 1", "export default a"])).toBe(false)
    expect(shouldSkipHighlight(Array(5_000).fill("x"))).toBe(false)
    expect(shouldSkipHighlight(["y".repeat(2_000)])).toBe(false)
  })

  test("skips files with too many lines, a very long line, or too much text", () => {
    expect(shouldSkipHighlight(Array(5_001).fill("x"))).toBe(true)
    expect(shouldSkipHighlight(["short", "z".repeat(2_001)])).toBe(true)
    expect(shouldSkipHighlight(Array(200).fill("w".repeat(1_500)))).toBe(true)
  })
})

describe("escapeHtml", () => {
  test("escapes markup characters and leaves quotes alone", () => {
    expect(escapeHtml(`a < b && c > "d" 'e'`)).toBe(`a &lt; b &amp;&amp; c &gt; "d" 'e'`)
  })
})

describe("highlightLines", () => {
  test("returns one highlighted HTML string per line", () => {
    expect(highlightLines(["const a = 1", "let b = 2"], "typescript")).toEqual([
      `${kw("const")} a = ${num("1")}`,
      `${kw("let")} b = ${num("2")}`,
    ])
  })

  test("closes and reopens a token that spans several lines", () => {
    expect(highlightLines(["const a = 1 /* starts", "  ends */ let b"], "typescript")).toEqual([
      `${kw("const")} a = ${num("1")} ${comment("/* starts")}`,
      `${comment("  ends */")} ${kw("let")} b`,
    ])
  })

  test("escapes text inside highlighted tokens", () => {
    expect(highlightLines(["x = '<b>'"], "python")).toEqual([
      `x = <span class="hljs-string">&#x27;&lt;b&gt;&#x27;</span>`,
    ])
  })

  test("falls back to escaped text without a language, for unknown ones and for oversized input", () => {
    const original = console.error
    console.error = () => {}
    try {
      expect(highlightLines(["a < b"], undefined)).toEqual(["a &lt; b"])
      expect(highlightLines(["a < b"], "cobol")).toEqual(["a &lt; b"])
    } finally {
      console.error = original
    }
    expect(highlightLines(["const x = '<'", "c".repeat(2_001)], "typescript")[0]).toBe("const x = '&lt;'")
  })

  test("returns nothing for no lines", () => {
    expect(highlightLines([], "typescript")).toEqual([])
  })

  test("keeps empty lines", () => {
    expect(highlightLines(["const a = 1", "", "a"], "typescript")).toEqual([`${kw("const")} a = ${num("1")}`, "", "a"])
  })
})
