import { describe, expect, test } from "bun:test"
import {
  addIndentGuides,
  blendedPairsOf,
  blendHtmlPair,
  highlightDiffSlice,
  highlightLines,
  markHtmlRanges,
  parsePatch,
  plainBlendedLine,
  plainDiffLine,
  type BlendOp,
  type MovedInfo,
} from "../../support/seams"

const tok = (role: string, text: string) => `<span style="color:var(--syntax-${role})">${text}</span>`
const constA = `${tok("keyword", "const ")}${tok("variable", "a ")}${tok("operator", "= ")}`
const letB = `${tok("keyword", "let ")}${tok("variable", "b ")}${tok("operator", "= ")}`
const guide = '<span class="wcp-ig">  </span>'
const tabGuide = '<span class="wcp-ig">\t</span>'
const del = (html: string) => `<del class="wcp-wd-del wcp-wd-strike">${html}</del>`
const add = (html: string) => `<mark class="wcp-wd-add">${html}</mark>`

describe("addIndentGuides", () => {
  test("wraps each two-space indent step", () => {
    expect(addIndentGuides("    return x", "    return x")).toBe(`${guide}${guide}return x`)
  })

  test("an odd space is left as plain text", () => {
    expect(addIndentGuides("   x", "   x")).toBe(`${guide} x`)
  })

  test("wraps each tab", () => {
    expect(addIndentGuides("\t\tx", "\t\tx")).toBe(`${tabGuide}${tabGuide}x`)
  })

  test("keeps syntax tags that sit inside the indent", () => {
    expect(addIndentGuides(tok("comment", "    // note"), "    // note")).toBe(
      tok("comment", `${guide}${guide}// note`),
    )
  })

  test("leaves lines with less than one indent step unchanged", () => {
    expect(addIndentGuides("x", "x")).toBe("x")
    expect(addIndentGuides(" x", " x")).toBe(" x")
  })

  test("counts an escaped character as one", () => {
    expect(addIndentGuides("  &lt;div&gt;", "  <div>")).toBe(`${guide}&lt;div&gt;`)
  })
})

describe("markHtmlRanges", () => {
  test("wraps the given character ranges", () => {
    expect(markHtmlRanges("let x = 1", [[4, 5]], "hit")).toBe('let <mark class="hit">x</mark> = 1')
  })

  test("closes a mark before a syntax tag and reopens it after", () => {
    const html = `${tok("keyword", "const")} a = ${tok("constant", "10")}`
    expect(markHtmlRanges(html, [[3, 12]], "hit")).toBe(
      `${tok("keyword", 'con<mark class="hit">st</mark>')}<mark class="hit"> a = </mark>` +
        tok("constant", '<mark class="hit">10</mark>'),
    )
  })

  test("counts an escaped character as one", () => {
    expect(markHtmlRanges("a &lt; b", [[2, 3]], "hit")).toBe('a <mark class="hit">&lt;</mark> b')
  })

  test("shows the characters of a whitespace-only range", () => {
    expect(markHtmlRanges("a \tb", [[1, 3]], "hit", "a \tb")).toBe(
      'a<mark class="hit"><span class="wcp-ws-sp"> </span><span class="wcp-ws-tab">\t</span></mark>b',
    )
    expect(markHtmlRanges("a \tb", [[1, 3]], "hit")).toBe('a<mark class="hit"> \t</mark>b')
  })

  test("handles several ranges and ranges running to the end", () => {
    expect(
      markHtmlRanges(
        "abcdef",
        [
          [0, 1],
          [3, 6],
        ],
        "hit",
      ),
    ).toBe('<mark class="hit">a</mark>bc<mark class="hit">def</mark>')
  })

  test("returns the HTML unchanged without ranges or text", () => {
    expect(markHtmlRanges("abc", [], "hit")).toBe("abc")
    expect(markHtmlRanges("", [[0, 1]], "hit")).toBe("")
  })
})

describe("plainDiffLine", () => {
  test("escapes the text and marks changed words in the line's colour", () => {
    expect(plainDiffLine({ kind: "del", text: "  a < b" }, [[4, 5]])).toBe(
      `${guide}a <mark class="wcp-wd-del">&lt;</mark> b`,
    )
    expect(plainDiffLine({ kind: "add", text: "a > b" }, [[2, 3]])).toBe('a <mark class="wcp-wd-add">&gt;</mark> b')
  })

  test("without ranges it only escapes and adds indent guides", () => {
    expect(plainDiffLine({ kind: "context", text: "  <p>" }, undefined)).toBe(`${guide}&lt;p&gt;`)
    expect(plainDiffLine({ kind: "context", text: "x" }, [])).toBe("x")
  })
})

describe("blended lines", () => {
  const noMoves = new Map<number, MovedInfo>()
  const opsOf = (oldText: string, newText: string) =>
    blendedPairsOf(parsePatch(`@@ -1,1 +1,1 @@\n-${oldText}\n+${newText}`), noMoves).get(0)!.ops

  test("shows removed text struck through next to the added text", () => {
    expect(
      plainBlendedLine("return first second", "return one two", opsOf("return first second", "return one two")),
    ).toBe(`return ${del("first second")}${add("one two")}`)
  })

  test("escapes the text of every piece and adds indent guides", () => {
    const ops = opsOf("  if (a < b) go()", "  if (a <= b) go()")
    expect(plainBlendedLine("  if (a < b) go()", "  if (a <= b) go()", ops)).toBe(
      `${guide}if (a ${del("&lt;")}${add("&lt;=")} b) go()`,
    )
  })

  test("shows the characters of whitespace-only pieces", () => {
    const ops: BlendOp[] = [
      { kind: "eq", start: 0, end: 1 },
      { kind: "del", start: 1, end: 3 },
      { kind: "add", start: 1, end: 2 },
      { kind: "eq", start: 2, end: 3 },
    ]
    expect(plainBlendedLine("a \tb", "a b", ops)).toBe(
      `a${del('<span class="wcp-ws-sp"> </span><span class="wcp-ws-tab">\t</span>')}${add('<span class="wcp-ws-sp"> </span>')}b`,
    )
  })

  test("keeps syntax colours from both sides", () => {
    const [oldHtml, newHtml] = [
      highlightLines(["const a = 1"], "typescript")[0],
      highlightLines(["const a = 2"], "typescript")[0],
    ]
    const ops: BlendOp[] = [
      { kind: "eq", start: 0, end: 10 },
      { kind: "del", start: 10, end: 11 },
      { kind: "add", start: 10, end: 11 },
    ]
    expect(blendHtmlPair(oldHtml, newHtml, "const a = 1", "const a = 2", ops)).toBe(
      `${constA}${del(tok("constant", "1"))}${add(tok("constant", "2"))}`,
    )
  })

  test("closes syntax tags cut by a piece and ignores other tags", () => {
    const ops: BlendOp[] = [
      { kind: "eq", start: 0, end: 2 },
      { kind: "add", start: 2, end: 4 },
    ]
    expect(blendHtmlPair("", '<span class="s">ab<b>cd</b></span>', "", "abcd", ops)).toBe(
      `<span class="s">ab</span>${add('<span class="s">cd</span>')}`,
    )
  })

  test("an empty piece produces no text", () => {
    expect(blendHtmlPair("a", "a", "a", "a", [{ kind: "eq", start: 1, end: 1 }])).toBe("")
  })
})

describe("highlightDiffSlice", () => {
  const lines = parsePatch(
    ["@@ -1,3 +1,3 @@", " const a = 1", "-  let b = 2", "+  let b = 3", " export { a }"].join("\n"),
  )
  const inline = new Map([
    [1, [[10, 11]] as const],
    [2, [[10, 11]] as const],
  ])

  test("highlights each side separately and marks changed words", () => {
    const { lines: html, blended } = highlightDiffSlice(lines, 0, 4, "typescript", inline)
    expect([...html]).toEqual([
      [0, `${constA}${tok("constant", "1")}`],
      [1, `${tok("constant", guide)}${letB}${tok("constant", '<mark class="wcp-wd-del">2</mark>')}`],
      [2, `${tok("constant", guide)}${letB}${tok("constant", '<mark class="wcp-wd-add">3</mark>')}`],
      [3, `${tok("keyword", "export ")}${tok("punctuation", "{ ")}${tok("variable", "a ")}${tok("punctuation", "}")}`],
    ])
    expect(blended.size).toBe(0)
  })

  test("builds the blended line for a pair inside the slice", () => {
    const pairs = blendedPairsOf(lines, new Map())
    const { blended } = highlightDiffSlice(lines, 0, 4, "typescript", new Map(), pairs)
    expect([...blended]).toEqual([
      [1, `${tok("constant", guide)}${letB}${del(tok("constant", "2"))}${add(tok("constant", "3"))}`],
    ])
  })

  test("skips a blended pair whose lines fall outside the slice", () => {
    const pairs = blendedPairsOf(lines, new Map())
    expect(highlightDiffSlice(lines, 1, 2, "typescript", new Map(), pairs).blended.size).toBe(0)
  })

  test("only covers the requested slice", () => {
    expect([...highlightDiffSlice(lines, 2, 4, undefined, new Map()).lines.keys()]).toEqual([2, 3])
    const empty = highlightDiffSlice(lines, 3, 3, "typescript", inline)
    expect(empty.lines.size).toBe(0)
    expect(empty.blended.size).toBe(0)
  })

  test("escapes text without a language", () => {
    const html = highlightDiffSlice(parsePatch("@@ -1,1 +1,1 @@\n-a<b\n+a>b"), 0, 2, undefined, new Map()).lines
    expect([...html.values()]).toEqual(["a&lt;b", "a&gt;b"])
  })
})
