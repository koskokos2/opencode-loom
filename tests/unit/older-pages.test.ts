import { expect, test } from "bun:test"
import { followNewest, type Loaded, type Page, readAgain } from "../../src/pr-panel/older-pages"

type Item = { id: string; url: string; created: number }
const comments = (from: number, to: number): Item[] =>
  Array.from({ length: to - from }, (_, i) => ({ id: `c${from + i}`, url: "#issuecomment-1", created: from + i }))
const reviews = (from: number, to: number): Item[] =>
  Array.from({ length: to - from }, (_, i) => ({ id: `r${from + i}`, url: "#pullrequestreview-1", created: from + i }))
const ids = (items: readonly Item[]) => items.map((item) => item.id)
const loaded = (items: Item[], base: string): Loaded<Item, string> => ({ items, base, spare: [], more: "old" })
/** Pages of ten back from an index, which is the cursor. */
const pages = (all: Item[], reads: string[] = []) => ({
  reads,
  read: async (cursor: string): Promise<Page<Item, string>> => {
    reads.push(cursor)
    const start = Math.max(0, Number(cursor) - 10)
    return { items: all.slice(start, Number(cursor)), ...(start > 0 ? { more: String(start) } : {}) }
  },
})

test("comments the newest page no longer holds join the older ones without a read", () => {
  const next = followNewest(
    loaded(comments(10, 20), "20"),
    { base: "20", items: comments(20, 30) },
    { base: "23", items: comments(23, 33) },
  )
  expect(ids(next.items)).toEqual(ids(comments(10, 23)))
  expect(next).toMatchObject({ base: "23", more: "old" })
})

test("a gap, a deletion or an earlier gap leaves the pages to be read again", () => {
  const before = { base: "20", items: comments(20, 30) }
  const gap = followNewest(loaded(comments(10, 20), "20"), before, { base: "40", items: comments(40, 50) })
  expect(gap.base).toBe("20")
  expect(ids(gap.items)).toEqual(ids(comments(10, 30)))
  const later = followNewest(gap, { base: "40", items: comments(40, 50) }, { base: "41", items: comments(41, 51) })
  expect(later.base).toBe("20")
  const gone = { base: "19", items: [...comments(19, 25), ...comments(26, 30)] }
  expect(followNewest(loaded(comments(10, 20), "20"), before, gone).base).toBe("20")
  const other = { base: "x", items: [...comments(21, 31), ...reviews(90, 95)] }
  const mixed = { base: "20", items: [...comments(20, 30), ...reviews(1, 6)] }
  expect(followNewest(loaded(comments(10, 20), "20"), mixed, other).base).toBe("20")
})

test("reading again covers what was loaded and sets aside what lies beyond it", async () => {
  const github = pages(comments(0, 100))
  const result = await readAgain(comments(70, 83), "83", github.read)
  expect(github.reads).toEqual(["83", "73"])
  expect(ids(result.items)).toEqual(ids(comments(70, 83)))
  expect(ids(result.spare)).toEqual(ids(comments(63, 70)))
  expect(result.more).toBe("63")
})

test("reading again fills a gap, drops deleted comments and stops once past them", async () => {
  const all = comments(0, 100).filter((item) => item.id !== "c70")
  const github = pages(all)
  const result = await readAgain([...comments(70, 75), ...comments(80, 82)], "85", github.read)
  expect(ids(result.items)).toEqual(ids(all.slice(70, 85)))
  expect(ids(result.items)).not.toContain("c70")
  expect(github.reads).toEqual(["85", "75"])
  await expect(readAgain(comments(1, 2), "9", async () => ({ items: [], more: "9" }))).rejects.toThrow("same page")
})
