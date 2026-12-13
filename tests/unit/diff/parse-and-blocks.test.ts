import { describe, expect, test } from "bun:test"
import { blocksOf, parsePatch } from "../../support/seams"

const sections = [
  "@@ -10,4 +10,5 @@ function a() {",
  " one",
  " two",
  "+added",
  " three",
  " four",
  "@@ -40,3 +41,2 @@ function b() {",
  " five",
  "-removed",
  " six",
].join("\n")

describe("parsePatch", () => {
  test("counts the unchanged lines a patch leaves out before each section", () => {
    const lines = parsePatch(sections)
    expect(lines[0]).toMatchObject({ text: "one", old: 10, new: 10, skipped: 9 })
    expect(lines[5]).toMatchObject({ text: "five", old: 40, new: 41, skipped: 26 })
    expect(lines.filter((line) => line.skipped).length).toBe(2)
  })

  test("a whole-file patch leaves nothing out", () => {
    const added = parsePatch("@@ -0,0 +1,2 @@\n+a\n+b")
    const deleted = parsePatch("@@ -1,2 +0,0 @@\n-a\n-b")
    expect(added.some((line) => line.skipped)).toBe(false)
    expect(deleted.some((line) => line.skipped)).toBe(false)
  })

  test("a section with no new lines is placed by its old lines", () => {
    const lines = parsePatch("@@ -1,1 +1,1 @@\n-a\n+b\n@@ -8,2 +7,0 @@\n-c\n-d")
    expect(lines[2]).toMatchObject({ kind: "del", old: 8, skipped: 6 })
  })
})

describe("blocksOf", () => {
  test("no gap spans lines the patch leaves out", () => {
    const context = (from: number, count: number) => Array.from({ length: count }, (_, i) => ` line ${from + i}`)
    const patch = ["@@ -1,10 +1,10 @@", ...context(1, 10), "@@ -50,10 +50,10 @@", ...context(50, 10)].join("\n")
    const lines = parsePatch(patch)
    for (const block of blocksOf(lines, 3)) {
      if (block.kind !== "gap") continue
      expect(lines.slice(block.from + 1, block.to).some((line) => line.skipped)).toBe(false)
    }
  })
})
