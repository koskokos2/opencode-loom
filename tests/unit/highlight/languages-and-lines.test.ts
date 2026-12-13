import { describe, expect, test } from "bun:test"
import { escapeHtml, highlightLines, languageOf, shouldSkipHighlight } from "../../support/seams"

const tok = (role: string, text: string) => `<span style="color:var(--syntax-${role})">${text}</span>`

describe("languageOf", () => {
  test("picks the language from the file extension, ignoring case", () => {
    expect(languageOf("src/app.tsx")).toBe("tsx")
    expect(languageOf("lib/index.MJS")).toBe("mjs")
    expect(languageOf("docs/README.md")).toBe("md")
    expect(languageOf("components/Button.vue")).toBe("vue")
    expect(languageOf("Cargo.toml")).toBe("toml")
    expect(languageOf("stubs/os.pyi")).toBe("python")
    expect(languageOf(".env")).toBe("env")
  })

  test("recognises files known by their whole name", () => {
    expect(languageOf("Dockerfile")).toBe("dockerfile")
    expect(languageOf("tools/Makefile")).toBe("makefile")
    expect(languageOf("Gemfile")).toBe("ruby")
    expect(languageOf("CMakeLists.txt")).toBe("cmake")
  })

  test("has no language for unknown or missing extensions", () => {
    expect(languageOf("LICENSE")).toBeUndefined()
    expect(languageOf("release.tar.gz")).toBeUndefined()
    expect(languageOf("bun.lock")).toBeUndefined()
    expect(languageOf("")).toBeUndefined()
  })

  test("does not read a language from a name without a dot", () => {
    expect(languageOf("scripts/go")).toBeUndefined()
    expect(languageOf("bin/r")).toBeUndefined()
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
      `${tok("keyword", "const ")}${tok("variable", "a ")}${tok("operator", "= ")}${tok("constant", "1")}`,
      `${tok("keyword", "let ")}${tok("variable", "b ")}${tok("operator", "= ")}${tok("constant", "2")}`,
    ])
  })

  test("keeps a token that spans several lines on each of them", () => {
    expect(highlightLines(["const a = 1 /* starts", "  ends */ let b"], "typescript")).toEqual([
      `${tok("keyword", "const ")}${tok("variable", "a ")}${tok("operator", "= ")}${tok("constant", "1 ")}${tok("comment", "/* starts")}`,
      `${tok("comment", "  ends */ ")}${tok("keyword", "let ")}${tok("variable", "b")}`,
    ])
  })

  test("escapes text inside highlighted tokens", () => {
    expect(highlightLines(["x = '<b>'"], "python")).toEqual([
      `${tok("variable", "x ")}${tok("operator", "= ")}${tok("string", "'&lt;b&gt;'")}`,
    ])
  })

  test("falls back to escaped text without a language, for unknown ones and for oversized input", () => {
    const original = console.error
    console.error = () => {}
    try {
      expect(highlightLines(["a < b"], undefined)).toEqual(["a &lt; b"])
      expect(highlightLines(["a < b"], "not-a-language")).toEqual(["a &lt; b"])
    } finally {
      console.error = original
    }
    expect(highlightLines(["const x = '<'", "c".repeat(2_001)], "typescript")[0]).toBe("const x = '&lt;'")
  })

  test("returns nothing for no lines", () => {
    expect(highlightLines([], "typescript")).toEqual([])
  })

  test("keeps empty lines", () => {
    expect(highlightLines(["const a = 1", "", "a"], "typescript")).toEqual([
      `${tok("keyword", "const ")}${tok("variable", "a ")}${tok("operator", "= ")}${tok("constant", "1")}`,
      "",
      tok("variable", "a"),
    ])
  })
})
