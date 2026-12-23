import { expect, test } from "bun:test"
import type { DiffLine } from "../../src/diff/parse"
import { highlightPasses } from "../../src/changes-panel/diff-body/highlight-passes"
import { HL_LEAD_LINES, HL_STEP_LEAD_LINES } from "../../src/changes-panel/layout"
import { minimapMarksOf, type RenderRow } from "../../src/changes-panel/rows"
import { highlightDiffSlice, highlightLines, shouldSkipHighlight } from "../../src/highlight"

const code = (count: number, textOf = (i: number) => `const a${i} = 1`): DiffLine[] =>
  Array.from({ length: count }, (_, i) => ({ kind: "context", text: textOf(i), old: i + 1, new: i + 1 }))
const read = (all: DiffLine[], ranges: [number, number][]) => {
  const lines = new Map<number, string>()
  for (const { from, to, wanted } of highlightPasses(all, ranges))
    for (const [index, html] of highlightDiffSlice(all, from, to, "ts", new Map(), undefined, wanted).lines)
      lines.set(index, html)
  return lines
}

test("lines far inside a comment are coloured as the comment", () => {
  const all = code(3000, (i) => (i === 300 ? "/*" : i === 1700 ? "*/" : `const a${i} = 1`))
  const whole = highlightLines(
    all.map((line) => line.text),
    "ts",
  )
  const shown = read(all, [
    [1000, 1100],
    [1650, 1750],
  ])
  expect(shown.size).toBe(200)
  for (const [index, html] of shown) expect(html).toBe(whole[index])
  expect(shown.get(1050)).toContain("--syntax-comment")
})

test("reading starts below lines the patch leaves out", () => {
  const all = code(1000, (i) => (i === 300 ? "/*" : `const a${i} = 1`))
  all[600].skipped = 50
  expect(highlightPasses(all, [[700, 800]])[0].from).toBe(600)
  expect(read(all, [[700, 800]]).get(750)).not.toContain("--syntax-comment")
})

test("reading stays bounded, and near ranges share it", () => {
  const all = code(100_000)
  const passes = highlightPasses(all, [
    [50_000, 50_100],
    [51_000, 51_100],
    [90_000, 90_100],
  ])
  expect(passes.map(({ from, to }) => [from, to])).toEqual([
    [50_000 - HL_LEAD_LINES, 51_100],
    [90_000 - HL_LEAD_LINES, 90_100],
  ])
  const minified = code(1000, () => "x".repeat(110_000))
  expect(highlightPasses(minified, [[500, 501]])[0].from).toBe(499)
  expect(highlightPasses(all, [[0, 10]])[0].from).toBe(0)
})

test("far-apart edits stay within what the highlighter takes, and so keep their colours", () => {
  const sliced = (all: DiffLine[], { from, to }: { from: number; to: number }) =>
    all.slice(from, to).map((line) => line.text)
  const every = (step: number, count: number) =>
    Array.from({ length: Math.floor(count / step) - 1 }, (_, i): [number, number] => [
      (i + 1) * step,
      (i + 1) * step + 90,
    ])
  for (const [all, ranges] of [
    [code(8000), every(700, 8000)],
    [code(3600, () => `const a = "${"word ".repeat(18)}"`), every(900, 3600)],
    [code(100_000), every(1000, 100_000)],
    [code(1500, () => `const a = "${"word ".repeat(60)}"`), [[1000, 1200]]],
  ] as [DiffLine[], [number, number][]][]) {
    const passes = highlightPasses(all, ranges)
    expect(passes.some((pass) => shouldSkipHighlight(sliced(all, pass)))).toBe(false)
    for (const [from, to] of ranges)
      for (const index of [from, to - 1])
        expect(passes.some((pass) => index >= pass.from && index < pass.to && pass.wanted(index))).toBe(true)
    const extra =
      passes.reduce((sum, { from, to }) => sum + to - from, 0) - ranges.reduce((sum, [from, to]) => sum + to - from, 0)
    expect(extra).toBeLessThanOrEqual(HL_STEP_LEAD_LINES)
  }
})

test("the minimap marks every lone change of a long file, and never more than its steps", () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index): RenderRow => ({ kind: "line", index, top: index * 22, height: 22 }))
  const marks = (count: number, changed: (index: number) => boolean) =>
    minimapMarksOf(rows(count), count * 22, (row) => (row.kind === "line" && changed(row.index) ? "a" : undefined))
  expect(marks(2000, (index) => index % 100 === 37)).toHaveLength(20)
  expect(marks(100_000, (index) => index % 5000 === 1234)).toHaveLength(20)
  expect(marks(100_000, () => true)).toHaveLength(1000)
  expect(marks(0, () => true)).toEqual([])
})
