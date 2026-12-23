import { expect, test } from "bun:test"
import { codeBetween, type ShownCode } from "../../src/changes-panel/selected-code"
import type { RenderRow } from "../../src/changes-panel/rows"
import { parsePatch, splitRowsOf } from "../../src/diff/parse"

const at = { top: 0, height: 22 }
const patch = "@@ -1,5 +1,5 @@\n one\n-old\n+\n three\n four\n five\n"
const lines = parsePatch(patch)
const plain = (index: number): RenderRow => ({ kind: "line", index, ...at })
const gap: RenderRow = { kind: "gap", block: { kind: "gap", id: 0, from: 3, to: 5 }, first: 3, hidden: 2, ...at }
const unified: ShownCode = { patch, lines, rows: [plain(0), plain(1), plain(2), gap, plain(5)] }
const split: ShownCode = {
  patch,
  lines,
  rows: splitRowsOf(lines, 0, lines.length).map((row) => ({ kind: "split", ...row, ...at })),
}
const spot = (index: number, chars: number, path = "a") => ({ path, index, chars })

test("a selection is its lines' code, whichever end it was made from", () => {
  const files = [["a", unified]] as const
  for (const [a, b] of [
    [spot(0, 1), spot(5, 2)],
    [spot(5, 2), spot(0, 1)],
  ])
    expect(codeBetween(files, a, b, "right")).toBe("ne\nold\n\nfi")
  expect(codeBetween(files, spot(1, 3), spot(1, 1), "right")).toBe("ld")
})

test("a split view gives one side of it", () => {
  const files = [["a", split]] as const
  expect(codeBetween(files, spot(0, 0), spot(3, 5), "left")).toBe("one\nold\nthree")
  expect(codeBetween(files, spot(0, 0), spot(3, 5), "right")).toBe("one\n\nthree")
})

test("a selection over files goes in their order, and one whose file is gone is none", () => {
  const files = [
    ["a", unified],
    ["b", split],
  ] as const
  expect(codeBetween(files, spot(0, 1, "b"), spot(5, 0), "right")).toBe("five\no")
  expect(codeBetween(files, spot(0, 1, "c"), spot(5, 0), "right")).toBeUndefined()
  // A line folded away since counts from its fold.
  expect(codeBetween(files, spot(4, 1), spot(5, 4), "right")).toBe("five")
})
