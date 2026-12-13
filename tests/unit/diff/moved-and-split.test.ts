import { describe, expect, test } from "bun:test"
import { movedBlocksOf, parsePatch, splitRowsOf } from "../../support/seams"
import { linesOf, unstagedScenario } from "./helpers"

const helper = [
  "function formatPrice(amount: number) {",
  "  const rounded = Math.round(amount * 100) / 100",
  "  return `$${rounded.toFixed(2)}`",
  "}",
]

describe("movedBlocksOf", () => {
  test("links a block moved further down a real file to its new place", () => {
    const filler = Array.from({ length: 8 }, (_, i) => `const setting${i} = ${i}`)
    const before = [...helper, ...filler].join("\n") + "\n"
    const after = [...filler, ...helper].join("\n") + "\n"
    const { lines } = unstagedScenario(before, after)
    const moved = movedBlocksOf(lines)
    const from = lines.findIndex((line) => line.kind === "del" && line.text === helper[0])
    const to = lines.findIndex((line) => line.kind === "add" && line.text === helper[0])
    expect(moved.size).toBe(8)
    expect(moved.get(from)).toEqual({ role: "from", targetIndex: to, targetLine: 9, isFirst: true })
    expect(moved.get(to)).toEqual({ role: "to", targetIndex: from, targetLine: 1, isFirst: true })
    expect(moved.get(from + 3)).toEqual({ role: "from", targetIndex: to, targetLine: 9, isFirst: false })
    expect(moved.get(to + 3)).toEqual({ role: "to", targetIndex: from, targetLine: 1, isFirst: false })
  })

  test("ignores indentation when matching moved lines", () => {
    const lines = linesOf(...helper.map((text) => `-${text}`), " ---", ...helper.map((text) => `+    ${text}`))
    const moved = movedBlocksOf(lines)
    expect(moved.get(0)?.role).toBe("from")
    expect(moved.get(5)).toEqual({ role: "to", targetIndex: 0, targetLine: 1, isFirst: true })
  })

  test("only the matching part of a run counts as moved", () => {
    const lines = linesOf(
      "-const unrelated = 1",
      ...helper.map((text) => `-${text}`),
      " ---",
      "+// header",
      ...helper.map((text) => `+${text}`),
    )
    const moved = movedBlocksOf(lines)
    expect(moved.has(0)).toBe(false)
    expect(moved.get(1)).toEqual({ role: "from", targetIndex: 7, targetLine: 3, isFirst: true })
    expect(moved.has(6)).toBe(false)
    expect([...moved.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 7, 8, 9, 10])
  })

  test("needs at least three lines", () => {
    const two = helper.slice(0, 2)
    expect(
      movedBlocksOf(linesOf(...two.map((text) => `-${text}`), " ---", ...two.map((text) => `+${text}`))).size,
    ).toBe(0)
  })

  test("short or trivial lines don't count as a move", () => {
    const braces = ["}", "}", "}", "}"]
    expect(movedBlocksOf(linesOf(...braces.map((t) => `-${t}`), " x", ...braces.map((t) => `+${t}`))).size).toBe(0)
    const short = ["a = 1", "b = 2", "c = 3", "d = 4"]
    expect(movedBlocksOf(linesOf(...short.map((t) => `-${t}`), " x", ...short.map((t) => `+${t}`))).size).toBe(0)
  })

  test("needs both deletions and additions", () => {
    expect(movedBlocksOf(linesOf(...helper.map((text) => `-${text}`))).size).toBe(0)
    expect(movedBlocksOf(linesOf(...helper.map((text) => `+${text}`))).size).toBe(0)
  })

  test("a block copied to two places is matched once", () => {
    const lines = linesOf(
      ...helper.map((t) => `-${t}`),
      " a",
      ...helper.map((t) => `+${t}`),
      " b",
      ...helper.map((t) => `+${t}`),
    )
    const moved = movedBlocksOf(lines)
    expect(moved.size).toBe(8)
    expect(moved.get(0)?.targetIndex).toBe(5)
    expect(moved.has(10)).toBe(false)
  })

  test("a long run can hold several separate moves", () => {
    const other = [
      "export const maxRetries = 5 // attempts",
      "export const backoffMs = 250 // between",
      "export const jitter = true",
    ]
    const lines = linesOf(
      ...helper.map((t) => `-${t}`),
      ...other.map((t) => `-${t}`),
      " ---",
      ...other.map((t) => `+${t}`),
      " ---",
      ...helper.map((t) => `+${t}`),
    )
    const moved = movedBlocksOf(lines)
    expect(moved.get(0)).toMatchObject({ role: "from", targetIndex: 12, isFirst: true })
    expect(moved.get(4)).toMatchObject({ role: "from", targetIndex: 8, isFirst: true })
    expect(moved.size).toBe(14)
  })

  test("gives up on very large diffs", () => {
    const filler = Array.from({ length: 15_001 }, (_, i) => ` line ${i}`)
    expect(movedBlocksOf(linesOf(...helper.map((t) => `-${t}`), ...filler, ...helper.map((t) => `+${t}`))).size).toBe(0)
  })
})

describe("splitRowsOf", () => {
  test("pairs deletions with additions and puts unchanged lines on both sides", () => {
    const lines = linesOf(" a", "-b", "-c", "+B", " d", "+e")
    const rows = splitRowsOf(lines, 0, lines.length)
    expect(rows.map((row) => [row.left?.index, row.right?.index])).toEqual([
      [0, 0],
      [1, 3],
      [2, undefined],
      [4, 4],
      [undefined, 5],
    ])
    expect(rows[1].left?.line).toBe(lines[1])
    expect(rows[1].right?.line).toBe(lines[3])
  })

  test("more additions than deletions leave the left side empty", () => {
    const lines = linesOf("-x", "+y", "+z")
    expect(splitRowsOf(lines, 0, 3).map((row) => [row.left?.index, row.right?.index])).toEqual([
      [0, 1],
      [undefined, 2],
    ])
  })

  test("only lays out the requested slice", () => {
    const lines = parsePatch("@@ -1,4 +1,4 @@\n a\n-b\n+c\n d\n e")
    expect(splitRowsOf(lines, 1, 2).map((row) => [row.left?.index, row.right?.index])).toEqual([[1, undefined]])
    expect(splitRowsOf(lines, 3, 5)).toHaveLength(2)
    expect(splitRowsOf(lines, 2, 2)).toEqual([])
  })
})
