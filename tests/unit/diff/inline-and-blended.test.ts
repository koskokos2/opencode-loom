import { describe, expect, test } from "bun:test"
import { blendedPairsOf, inlineDiffsOf, movedBlocksOf, type MovedInfo } from "../../support/seams"
import { linesOf } from "./helpers"

const noMoves = new Map<number, MovedInfo>()
const words = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ")

describe("inlineDiffsOf", () => {
  test("marks only the inserted words when a line grows", () => {
    const map = inlineDiffsOf(linesOf("-const total = sum(items)", "+const total = sum(items, tax)"))
    expect([...map]).toEqual([[1, [[23, 28]]]])
  })

  test("marks the replaced words on both lines", () => {
    const map = inlineDiffsOf(linesOf(" call()", "-foo(alpha, beta)", "+foo(gamma, delta)", " done()"))
    expect(map.get(1)).toEqual([
      [4, 9],
      [11, 15],
    ])
    expect(map.get(2)).toEqual([
      [4, 9],
      [11, 16],
    ])
    expect(map.has(0)).toBe(false)
  })

  test("joins changes separated only by whitespace into one range", () => {
    const map = inlineDiffsOf(linesOf("-return first second", "+return one two"))
    expect(map.get(0)).toEqual([[7, 19]])
    expect(map.get(1)).toEqual([[7, 14]])
  })

  test("marks only the removed words when a line shrinks", () => {
    const map = inlineDiffsOf(linesOf("-retry(request, options)", "+retry(request)"))
    expect([...map]).toEqual([[0, [[13, 22]]]])
  })

  test("pairs deletions and additions in order within each run of changes", () => {
    const map = inlineDiffsOf(
      linesOf("-const a = 1", "-const b = 2", "+const a = 10", "+const b = 20", "+const c = 30", " end"),
    )
    expect([...map.keys()].sort((a, b) => a - b)).toEqual([0, 1, 2, 3])
    expect(map.get(2)).toEqual([[10, 12]])
  })

  test("leaves full-line rewrites, identical lines and empty lines unmarked", () => {
    expect(inlineDiffsOf(linesOf("-import a from 'a'", "+export default 42")).size).toBe(0)
    expect(inlineDiffsOf(linesOf("-same text", "+same text")).size).toBe(0)
    expect(inlineDiffsOf(linesOf("-", "+something")).size).toBe(0)
  })

  test("skips lines longer than 500 characters", () => {
    const long = "x".repeat(496)
    expect(inlineDiffsOf(linesOf(`-${long} old1`, `+${long} new1`)).size).toBe(0)
    expect(inlineDiffsOf(linesOf(`-${"x".repeat(480)} old1`, `+${"x".repeat(480)} new1`)).size).toBe(2)
  })

  test("marks the whole differing middle when the word grid is too large to compare", () => {
    const head = `keep${"Z".repeat(200)} `
    const map = inlineDiffsOf(linesOf(`-${head}${words("a", 35)} end`, `+${head}${words("b", 35)} end`))
    expect(map.get(0)).toEqual([[head.length, head.length + words("a", 35).length]])
    expect(map.get(1)).toEqual([[head.length, head.length + words("b", 35).length]])
  })

  test("skips a run with more than 80 pairs", () => {
    const dels = Array.from({ length: 81 }, (_, i) => `-value ${i} old`)
    const adds = Array.from({ length: 81 }, (_, i) => `+value ${i} new`)
    expect(inlineDiffsOf(linesOf(...dels, ...adds)).size).toBe(0)
    expect(inlineDiffsOf(linesOf(...dels.slice(1), ...adds.slice(1))).size).toBe(160)
  })

  test("stops after 250 pairs in one file", () => {
    const body = Array.from({ length: 300 }, (_, i) => [`-value ${i} old`, `+value ${i} new`, " ctx"]).flat()
    const map = inlineDiffsOf(linesOf(...body))
    expect(map.size).toBe(500)
    expect(map.has(3 * 249)).toBe(true)
    expect(map.has(3 * 250)).toBe(false)
  })
})

describe("blendedPairsOf", () => {
  test("blends a one-line edit into equal, deleted and added pieces", () => {
    const lines = linesOf(" before", "-  const total = sum(items)", "+  const total = sum(items, tax)", " after")
    expect([...blendedPairsOf(lines, noMoves)]).toEqual([
      [
        1,
        {
          delIndex: 1,
          addIndex: 2,
          ops: [
            { kind: "eq", start: 0, end: 25 },
            { kind: "add", start: 25, end: 30 },
            { kind: "eq", start: 30, end: 31 },
          ],
        },
      ],
    ])
  })

  test("joins changes across a single space so the line reads as one replacement", () => {
    const pair = blendedPairsOf(linesOf("-return first second", "+return one two"), noMoves).get(0)
    expect(pair?.ops).toEqual([
      { kind: "eq", start: 0, end: 7 },
      { kind: "del", start: 7, end: 19 },
      { kind: "add", start: 7, end: 14 },
    ])
  })

  test("marks removed words with old-text offsets", () => {
    const pair = blendedPairsOf(linesOf("-retry(request, options)", "+retry(request)"), noMoves).get(0)
    expect(pair?.ops).toEqual([
      { kind: "eq", start: 0, end: 13 },
      { kind: "del", start: 13, end: 22 },
      { kind: "eq", start: 13, end: 14 },
    ])
  })

  test("only blends runs of exactly one deletion followed by one addition", () => {
    expect(blendedPairsOf(linesOf("-let a = 1", "-let b = 2", "+let a = 3"), noMoves).size).toBe(0)
    expect(blendedPairsOf(linesOf("+let a = 3", "-let a = 1"), noMoves).size).toBe(0)
    expect(blendedPairsOf(linesOf("-let a = 1"), noMoves).size).toBe(0)
  })

  test("leaves whitespace-only edits and full rewrites as two lines", () => {
    expect(blendedPairsOf(linesOf("-  run()", "+    run()"), noMoves).size).toBe(0)
    expect(blendedPairsOf(linesOf("-alpha beta gamma", "+one two three"), noMoves).size).toBe(0)
    expect(blendedPairsOf(linesOf("-", "+x"), noMoves).size).toBe(0)
    expect(blendedPairsOf(linesOf(`-${"y".repeat(501)} a`, `+${"y".repeat(501)} b`), noMoves).size).toBe(0)
  })

  test("skips lines that belong to a moved block", () => {
    const lines = linesOf("-let a = 1", "+let a = 2")
    const moved = new Map<number, MovedInfo>([[1, { role: "to", targetIndex: 9, targetLine: 9, isFirst: true }]])
    expect(blendedPairsOf(lines, moved).size).toBe(0)
    expect(blendedPairsOf(lines, movedBlocksOf(lines)).size).toBe(1)
  })

  test("finds each eligible pair in a file", () => {
    const lines = linesOf("-let a = 1", "+let a = 2", " x", " y", "-let b = 1", "+let b = 2")
    expect([...blendedPairsOf(lines, noMoves).keys()]).toEqual([0, 4])
  })

  test("compares the whole middle at once when the word grid is too large", () => {
    const head = `keep${"Z".repeat(200)} `
    const pair = blendedPairsOf(linesOf(`-${head}${words("a", 35)} end`, `+${head}${words("b", 35)} end`), noMoves).get(
      0,
    )
    const oldEnd = head.length + words("a", 35).length
    const newEnd = head.length + words("b", 35).length
    expect(pair?.ops).toEqual([
      { kind: "eq", start: 0, end: head.length },
      { kind: "del", start: head.length, end: oldEnd },
      { kind: "add", start: head.length, end: newEnd },
      { kind: "eq", start: newEnd, end: newEnd + 4 },
    ])
  })
})
