import { describe, expect, test } from "bun:test"
import { blendedPairsOf, movedBlocksOf, parsePatch } from "../support/seams"
import { wholePairs } from "../../src/changes-panel/line-selection"
import { findKept, keepLines } from "../../src/changes-panel/kept-lines"

const added = (...lines: string[]) =>
  parsePatch(`@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`)

describe("a selection over an edit drawn as one row", () => {
  const lines = parsePatch("@@ -1,4 +1,4 @@\n one\n-const value = 1\n+const value = 2\n three\n four\n")
  const pairs = blendedPairsOf(lines, movedBlocksOf(lines))

  test.each([
    [0, 1, { anchor: 0, focus: 2 }],
    [1, 1, { anchor: 1, focus: 2 }],
    [2, 2, { anchor: 1, focus: 2 }],
    [3, 2, { anchor: 3, focus: 1 }],
    [1, 0, { anchor: 2, focus: 0 }],
    [2, 4, { anchor: 1, focus: 4 }],
  ])("from line %d to line %d takes both its lines", (anchor, focus, ends) => {
    expect(wholePairs({ anchor, focus }, pairs)).toEqual(ends)
  })

  test("is left alone when it has the whole edit or none of it", () => {
    for (const [anchor, focus] of [
      [1, 2],
      [2, 1],
      [0, 4],
      [3, 4],
      [0, 0],
    ])
      expect(wholePairs({ anchor, focus }, pairs)).toBeUndefined()
  })
})

describe("finding a comment's lines in a changed diff", () => {
  const find = (before: ReturnType<typeof added>, anchor: number, focus: number, after: ReturnType<typeof added>) =>
    findKept(keepLines({ path: "a.ts", anchor, focus, lines: before }), after)

  test("follows them when lines are added above or right beside them", () => {
    const before = added("a() {", "  one", "}", "b() {", "  two", "}", "end")
    expect(find(before, 5, 5, added("new", "a() {", "  one", "}", "b() {", "  two", "}", "end"))).toBe(6)
    expect(find(before, 4, 4, added("a() {", "  one", "}", "b() {", "  new", "  two", "}", "end"))).toBe(5)
    expect(find(before, 5, 3, added("x", "b() {", "  two", "}", "end"))).toBe(1)
  })

  test("doesn't take the same text somewhere else for them", () => {
    const before = added("a() {", "  one", "}", "b() {", "  two", "}")
    expect(find(before, 5, 5, added("a() {", "  one", "}"))).toBeUndefined()
    expect(find(before, 4, 4, added("a() {", "  one", "}"))).toBeUndefined()
  })

  test("doesn't choose between two places that look the same", () => {
    const block = ["b() {", "  two", "}", "", ""]
    const before = added("start", ...block)
    expect(find(before, 2, 2, added("start", ...block, "x", ...block))).toBeUndefined()
    expect(find(added(...block, ...block), 1, 1, added("x", ...block, ...block, ...block))).toBeUndefined()
  })

  const guarded = (name: string, run = "    run()") => [
    `function ${name}() {`,
    "  try {",
    run,
    "  } catch {",
    "    return null",
    "  }",
    "}",
    "",
  ]

  test("never takes a copy of the block they're in for them", () => {
    const before = added(...guarded("load"), ...guarded("save"))
    expect(find(before, 4, 4, added(...guarded("load", "    go()"), ...guarded("save")))).toBeUndefined()
    expect(find(before, 4, 4, added(...guarded("save")))).toBeUndefined()
    // A copy pasted later, with the original edited or gone.
    const alone = added(...guarded("load"))
    expect(find(alone, 4, 4, added(...guarded("load", "    go()"), ...guarded("save")))).toBeUndefined()
    expect(find(alone, 4, 4, added(...guarded("save")))).toBeUndefined()
    expect(find(alone, 4, 4, added("// new", ...guarded("load")))).toBe(5)
  })

  test("a diff that shows part of the file only keeps them at the same place in it", () => {
    const hunk = (line: number) => parsePatch(`@@ -${line},4 +${line},4 @@\n one\n-old\n+new\n two\n three\n`)
    expect(find(hunk(10), 2, 2, hunk(10))).toBe(2)
    expect(find(hunk(10), 2, 2, hunk(90))).toBeUndefined()
    const above = parsePatch(
      "@@ -1,2 +1,2 @@\n-top\n+first\n line\n@@ -10,4 +10,4 @@\n one\n-old\n+new\n two\n three\n",
    )
    expect(find(hunk(10), 2, 2, above)).toBe(5)
  })

  test("random edits, moves, copies and deletions never put them in another function", () => {
    type Line = { text: string; id: number }
    let seed = 1
    let made = 0
    const random = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      return (seed >>> 8) % below
    }
    const line = (text: string): Line => ({ text, id: ++made })
    const block = () => guarded(`f${++made}`, `    run${random(3)}()`).map(line)
    const starts = (file: Line[]) => file.flatMap(({ text }, i) => (text.startsWith("function") ? [i] : []))
    const change = (file: Line[]) => {
      const at = random(file.length + 1)
      const all = starts(file)
      const from = all[random(all.length || 1)] ?? 0
      const to = all.find((start) => start > from) ?? file.length
      const kind = random(6)
      if (kind === 0) file.splice(at, 1)
      else if (kind === 1) file.splice(at, 0, line(["", "  }", "    return null"][random(3)]))
      else if (kind === 2) file.splice(at, 1, line(`    edited${random(5)}()`))
      else if (kind === 3) file.splice(from, to - from)
      else if (kind === 4) file.splice(random(2) ? from : file.length, 0, ...block())
      else {
        const moved = file.splice(from, to - from)
        const rest = starts(file)
        file.splice(rest[random(rest.length || 1)] ?? 0, 0, ...moved)
      }
    }
    const owner = (file: Line[], index: number) =>
      file
        .slice(0, index + 1)
        .filter(({ text }) => text.startsWith("function"))
        .at(-1)?.text
    let found = 0
    for (let round = 0; round < 3000; round++) {
      seed = round * 7919 + 1
      const file = Array.from({ length: 1 + random(4) }, block).flat()
      const now = [...file]
      for (let i = 0; i <= random(4); i++) change(now)
      if (!now.length) continue
      const picked = random(file.length)
      const place = find(added(...file.map(({ text }) => text)), picked, picked, added(...now.map(({ text }) => text)))
      if (place === undefined) continue
      found++
      expect([round, now[place].text, owner(now, place)]).toEqual([round, file[picked].text, owner(file, picked)])
      const same = now.findIndex(({ id }) => id === file[picked].id)
      if (same !== -1) expect([round, place]).toEqual([round, same])
    }
    expect(found).toBeGreaterThan(500)
  })

  test("an unchanged diff keeps them, however often its text repeats", () => {
    const before = added(...Array.from({ length: 40 }, () => "}"))
    expect(find(before, 21, 21, before)).toBe(21)
  })
})
