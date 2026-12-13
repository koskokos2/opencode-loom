import { describe, expect, test } from "bun:test"
import { blocksOf, parsePatch, scopesOf, type DiffLine } from "../../support/seams"
import { hunk, linesOf } from "./helpers"

const context = (...texts: string[]) => texts.map((text) => ` ${text}`)
const filler = (count: number, prefix = "line") => Array.from({ length: count }, (_, i) => ` ${prefix} ${i + 1}`)
const innermost = (lines: readonly DiffLine[]) => scopesOf(lines).map((chain) => chain.at(-1)?.text)
const chainTexts = (lines: readonly DiffLine[], index: number) => scopesOf(lines)[index].map((scope) => scope.text)
const refsAt = (lines: readonly DiffLine[], index: number) =>
  scopesOf(lines)[index].map(({ text, index: at }) => ({ text, index: at }))

describe("scopesOf", () => {
  test("lines inside a function belong to it until its closing brace", () => {
    const lines = linesOf(
      ...context("import { sum } from './sum'", "export function total(items: number[]) {", "  const a = 1"),
      "-  return sum(items)",
      "+  return sum(items) + a",
      ...context("}", "const after = 2"),
    )
    expect(innermost(lines)).toEqual([
      undefined,
      "export function total(items: number[])",
      "export function total(items: number[])",
      "export function total(items: number[])",
      "export function total(items: number[])",
      "export function total(items: number[])",
      undefined,
    ])
    expect(refsAt(lines, 2)).toEqual([{ text: "export function total(items: number[])", index: 1 }])
  })

  test("nests class members inside their class, outermost first", () => {
    const lines = linesOf(
      ...context("export class Ledger {", "  private entries = []", "  feeFor(entry: Entry): number {"),
      "+    return entry.amount * 0.01",
      ...context("  }", "  get size() {", "    return this.entries.length", "  }", "}"),
    )
    expect(chainTexts(lines, 3)).toEqual(["export class Ledger", "feeFor(entry: Entry): number"])
    expect(chainTexts(lines, 4)).toEqual(["export class Ledger", "feeFor(entry: Entry): number"])
    expect(chainTexts(lines, 5)).toEqual(["export class Ledger", "get size()"])
    expect(chainTexts(lines, 7)).toEqual(["export class Ledger", "get size()"])
    expect(chainTexts(lines, 8)).toEqual(["export class Ledger"])
  })

  test("lines that share a chain share the same array", () => {
    const scopes = scopesOf(linesOf(...context("function a() {", "  one", "  two", "}")))
    expect(scopes[1]).toBe(scopes[2])
    expect(scopes[0]).toBe(scopes[1])
  })

  test("starts from the hunk header's declaration, which has no line in the patch", () => {
    const lines = parsePatch(
      hunk(
        "@@ -40,3 +40,3 @@ def handle(request):",
        "     data = load()",
        "-    return data",
        "+    return data or {}",
      ),
    )
    expect(refsAt(lines, 0)).toEqual([{ text: "def handle(request):", index: -1 }])
    expect(refsAt(lines, 2)).toEqual([{ text: "def handle(request):", index: -1 }])
  })

  test("a later hunk header replaces the chain built so far", () => {
    const patch = [
      hunk("@@ -1,2 +1,2 @@", " function first() {", "-  a", "+  b"),
      hunk("@@ -50,2 +50,2 @@ function second() {", "-  c", "+  d"),
    ].join("\n")
    expect(innermost(parsePatch(patch))).toEqual([
      "function first()",
      "function first()",
      "function first()",
      "function second()",
      "function second()",
    ])
  })

  test("control flow, comments, deleted lines and deeply nested declarations open no scope", () => {
    const lines = linesOf(
      ...context("if (ready) {", "  // function commented() {", "        function nested() {"),
      "-function removed() {",
      ...context("  value()"),
    )
    expect(innermost(lines)).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  test("recognises declarations across languages", () => {
    const declared = (text: string) => innermost(linesOf(` ${text}`))[0]
    expect(declared("async def fetch(url):")).toBe("async def fetch(url):")
    expect(declared("func (s *Server) Start() error {")).toBe("func (s *Server) Start() error")
    expect(declared("pub(crate) async fn run(&self) {")).toBe("pub(crate) async fn run(&self)")
    expect(declared("impl Display for Money {")).toBe("impl Display for Money")
    expect(declared("public static void main(String[] args) {")).toBe("public static void main(String[] args)")
    expect(declared("## Installation")).toBe("## Installation")
    expect(declared("export const load = async (id) => {")).toBe("export const load = async (id) =>")
    expect(declared("type Props = {")).toBe("type Props =")
    expect(declared("const value = 1")).toBeUndefined()
  })

  test("shortens a long declaration and collapses its whitespace", () => {
    const text = `export function ${"veryLong".repeat(10)}(a:   number) {`
    const label = innermost(linesOf(` ${text}`))[0]!
    expect(label).toHaveLength(62)
    expect(label.endsWith("…")).toBe(true)
    expect(innermost(linesOf(" function   spaced(a,   b) {"))[0]).toBe("function spaced(a, b)")
  })

  test("a parameter list over several lines stays one declaration through its closing parenthesis", () => {
    const lines = linesOf(
      ...context("  render(", "    props: Props,", "    options: Options,", "  ): string {", "    return ''", "  }"),
    )
    expect(innermost(lines)).toEqual(["render(", "render(", "render(", "render(", "render(", "render("])
    expect(refsAt(lines, 4)).toEqual([{ text: "render(", index: 0 }])
  })

  test("an arrow function with parameters over several lines is a declaration", () => {
    const lines = linesOf(...context("const handler = async (", "  event: Event,", ") => {", "  run(event)", "}"))
    expect(innermost(lines).slice(0, 4)).toEqual(Array(4).fill("const handler = async ("))
    expect(innermost(lines)[4]).toBe("const handler = async (")
  })

  test("a call over several lines is not a declaration", () => {
    const lines = linesOf(...context("register(", "  plugin,", ")", "next()"))
    expect(innermost(lines)).toEqual([undefined, undefined, undefined, undefined])
  })
})

describe("blocksOf", () => {
  test("keeps three unchanged lines around a change and folds the rest into gaps", () => {
    const lines = linesOf(...filler(10, "before"), "+added", ...filler(10, "after"))
    expect(blocksOf(lines)).toEqual([
      { kind: "gap", id: 0, from: 0, to: 7 },
      { kind: "lines", from: 7, to: 10 },
      { kind: "lines", from: 10, to: 11 },
      { kind: "lines", from: 11, to: 14 },
      { kind: "gap", id: 1, from: 14, to: 21 },
    ])
  })

  test("a stretch between two changes folds only when longer than both margins and one line", () => {
    const short = linesOf("+a", ...filler(7), "+b")
    const long = linesOf("+a", ...filler(8), "+b")
    expect(blocksOf(short).filter((block) => block.kind === "gap")).toEqual([])
    expect(blocksOf(long)).toEqual([
      { kind: "lines", from: 0, to: 1 },
      { kind: "lines", from: 1, to: 4 },
      { kind: "gap", id: 0, from: 4, to: 6 },
      { kind: "lines", from: 6, to: 9 },
      { kind: "lines", from: 9, to: 10 },
    ])
  })

  test("the margin is configurable", () => {
    const lines = linesOf("-a", "+b", ...filler(5))
    expect(blocksOf(lines, 1)).toEqual([
      { kind: "lines", from: 0, to: 2 },
      { kind: "lines", from: 2, to: 3 },
      { kind: "gap", id: 0, from: 3, to: 7 },
    ])
  })

  test("a file with no changes folds into a single gap", () => {
    expect(blocksOf(linesOf(...filler(5)))).toEqual([{ kind: "gap", id: 0, from: 0, to: 5 }])
    expect(blocksOf(linesOf(...filler(1)))).toEqual([{ kind: "lines", from: 0, to: 1 }])
    expect(blocksOf([])).toEqual([])
  })

  test("names a gap after the declaration enclosing the first line shown below it", () => {
    const lines = linesOf(" export function total(items) {", ...filler(8, "  step"), "+  return 0", " }")
    const gap = blocksOf(lines).find((block) => block.kind === "gap")
    expect(gap).toEqual({ kind: "gap", id: 0, from: 0, to: 6, scope: "export function total(items)" })
  })

  test("a run of changes stops at lines the patch leaves out", () => {
    const patch = [hunk("@@ -1,1 +1,1 @@", "-a", "+b"), hunk("@@ -20,1 +20,1 @@", "-c", "+d")].join("\n")
    expect(blocksOf(parsePatch(patch))).toEqual([
      { kind: "lines", from: 0, to: 2 },
      { kind: "lines", from: 2, to: 4 },
    ])
  })

  test("unchanged lines right after left-out lines keep no leading margin", () => {
    const patch = [hunk("@@ -1,1 +1,1 @@", "-a", "+b"), hunk("@@ -20,6 +20,6 @@", ...filler(5), "-c", "+d")].join("\n")
    expect(blocksOf(parsePatch(patch))).toEqual([
      { kind: "lines", from: 0, to: 2 },
      { kind: "gap", id: 0, from: 2, to: 4 },
      { kind: "lines", from: 4, to: 7 },
      { kind: "lines", from: 7, to: 9 },
    ])
  })
})
