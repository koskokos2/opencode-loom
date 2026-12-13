import { describe, expect, test } from "bun:test"
import { parsePatch, prCommentPosition, type DiffLine } from "../../support/seams"

const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ` line ${from + i}`)

// Line 15 of a 30-line file replaced, shown with the whole file as context.
const replaced = parsePatch(
  ["@@ -1,30 +1,30 @@", ...numbered(1, 14), "-line 15", "+line fifteen", ...numbered(16, 30)].join("\n"),
)
const indexOf = (lines: readonly DiffLine[], match: Partial<DiffLine>) =>
  lines.findIndex((line) => Object.entries(match).every(([key, value]) => line[key as keyof DiffLine] === value))

describe("prCommentPosition", () => {
  test("an added line takes a comment on the new side", () => {
    const add = indexOf(replaced, { kind: "add" })
    expect(prCommentPosition(replaced, add, add)).toEqual({ line: 15, side: "RIGHT" })
  })

  test("a one-line edit selected as removed plus added comments on the added line", () => {
    const del = indexOf(replaced, { kind: "del" })
    expect(prCommentPosition(replaced, del, del + 1)).toEqual({ line: 15, side: "RIGHT" })
  })

  test("a removed line alone takes a comment on the old side", () => {
    const del = indexOf(replaced, { kind: "del" })
    expect(prCommentPosition(replaced, del, del)).toEqual({ line: 15, side: "LEFT" })
  })

  test("unchanged lines count only within three lines of a change", () => {
    const at = (n: number) => indexOf(replaced, { kind: "context", new: n })
    expect(prCommentPosition(replaced, at(12), at(12))).toEqual({ line: 12, side: "RIGHT" })
    expect(prCommentPosition(replaced, at(11), at(11))).toBeUndefined()
    expect(prCommentPosition(replaced, at(18), at(18))).toEqual({ line: 18, side: "RIGHT" })
    expect(prCommentPosition(replaced, at(19), at(19))).toBeUndefined()
  })

  test("a range anchors on its first and last new-file lines", () => {
    const from = indexOf(replaced, { new: 13 })
    const to = indexOf(replaced, { new: 17 })
    expect(prCommentPosition(replaced, from, to)).toEqual({
      line: 17,
      side: "RIGHT",
      startLine: 13,
      startSide: "RIGHT",
    })
  })

  test("a range reaching outside the commentable lines is rejected", () => {
    expect(prCommentPosition(replaced, indexOf(replaced, { new: 10 }), indexOf(replaced, { new: 15 }))).toBeUndefined()
  })

  test("a range of removed lines anchors on the old side", () => {
    const lines = parsePatch(["@@ -1,6 +1,3 @@", " a", "-b", "-c", "-d", " e", " f"].join("\n"))
    expect(prCommentPosition(lines, 1, 3)).toEqual({ line: 4, side: "LEFT", startLine: 2, startSide: "LEFT" })
  })

  test("lines removed at the end of a file sit just after the last new line", () => {
    const lines = parsePatch(["@@ -1,6 +1,4 @@", ...numbered(1, 4), "-line 5", "-line 6"].join("\n"))
    expect(prCommentPosition(lines, 0, 0)).toBeUndefined()
    expect(prCommentPosition(lines, 1, 1)).toEqual({ line: 2, side: "RIGHT" })
    expect(prCommentPosition(lines, 4, 5)).toEqual({ line: 6, side: "LEFT", startLine: 5, startSide: "LEFT" })
  })

  test("a range may cross a short collapsed stretch between two nearby changes", () => {
    const lines = parsePatch(
      ["@@ -1,2 +1,2 @@", " a", "-b", "+B", "@@ -8,3 +8,3 @@", " h", "-i", "+I", " j"].join("\n"),
    )
    expect(prCommentPosition(lines, 2, 5)).toEqual({ line: 9, side: "RIGHT", startLine: 2, startSide: "RIGHT" })
  })

  test("a range across a long collapsed stretch is rejected", () => {
    const lines = parsePatch(
      ["@@ -1,3 +1,3 @@", " a", "-b", "+B", " c", "@@ -20,3 +20,3 @@", " t", "-u", "+U", " v"].join("\n"),
    )
    expect(prCommentPosition(lines, 2, 7)).toBeUndefined()
  })

  test("a range across a stretch with lines far from any change is rejected", () => {
    const lines = parsePatch(["@@ -1,2 +1,2 @@", "-a", "+A", " b", "@@ -9,2 +9,2 @@", " i", "-j", "+J"].join("\n"))
    expect(prCommentPosition(lines, 1, 5)).toBeUndefined()
  })

  test("an empty selection has no position", () => {
    expect(prCommentPosition(replaced, 5, 4)).toBeUndefined()
    expect(prCommentPosition([], 0, 0)).toBeUndefined()
  })

  test("a file of only unchanged lines takes no comments", () => {
    const lines = parsePatch(["@@ -1,2 +1,2 @@", " a", " b"].join("\n"))
    expect(prCommentPosition(lines, 0, 1)).toBeUndefined()
  })
})
