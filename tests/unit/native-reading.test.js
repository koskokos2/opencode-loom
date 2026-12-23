import { expect, test } from "bun:test"
import { historyPages } from "../../gui/pr-history"
import { readingViews, threadState } from "../../gui/pr-reading"
import { scrollMemory, indexOfSpot, validSpot } from "../../gui/pr-scroll"
import { windowRange } from "../../gui/pr-window"

test("a long discussion keeps the visible rows and a bounded buffer, including after a large jump", () => {
  const rows = Array.from({ length: 5001 }, (_, i) => ({ id: String(i) }))
  const heights = new Map(rows.map(({ id }, i) => [id, i % 3 === 0 ? 320 : 51]))
  const start = [0]
  for (const { id } of rows) start.push(start.at(-1) + heights.get(id))
  for (const top of [0, 870, start[2900] + 7, start[5001] - 758, start[5001] + 2000]) {
    const { first, end, before, after } = windowRange(rows, heights, top, 750, 0)
    expect(first).toBeGreaterThanOrEqual(1)
    expect(end - first).toBeLessThan(32)
    expect(before).toBe(start[first] - start[1])
    expect(after).toBe(start.at(-1) - start[end])
    if (first > 1) expect(start[first]).toBeLessThanOrEqual(top)
    if (end < rows.length) expect(start[end]).toBeGreaterThanOrEqual(top + 750)
  }
  for (const index of [1, 4230, 5000]) {
    const { first, end } = windowRange(rows, new Map(), 0, 700, index)
    expect(first).toBeLessThanOrEqual(index)
    expect(end).toBeGreaterThan(index)
    expect(end - first).toBeLessThan(22)
  }
})

test("measured comment heights follow IDs across insertions, including a single tall comment", () => {
  const rows = [{ id: "header" }, ...Array.from({ length: 80 }, (_, i) => ({ id: `c${i}` }))]
  const heights = new Map([["c3", 12000]])
  for (const list of [rows, [rows[0], { id: "older" }, ...rows.slice(1)]]) {
    const { first, end } = windowRange(list, heights, 5400, 700, 0)
    expect(list.slice(first, end)).toEqual([{ id: "c3" }])
  }
})

test("scroll saves only the active PR, keeps other sections and follows the comment across insertions", () => {
  const previous = globalThis.task
  let flush
  try {
    globalThis.task = { delay: () => ({ cancel() {} }) }
    const state = {
      list: [
        { key: "one", pr: "demo", tab: "conversation", spots: [{ tab: "threads", anchor: "a", top: 100, offset: 20 }] },
      ],
    }
    const memory = scrollMemory(
      {
        Disposing: {
          Connect(fn) {
            flush = fn
          },
        },
      },
      { Get: () => state, Set: (value) => Object.assign(state, value) },
    )
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: `item${i}` }))
    const props = memory.position("one", "demo", "conversation", [])(rows)
    props.onScroll({ y: 712 })
    props.onVisibleRows({ last: 14 })
    flush()
    expect(state.list[0].spots).toHaveLength(2)
    const spot = state.list[0].spots.at(-1)
    expect(indexOfSpot(spot, [{ id: "first" }, ...rows])).toBe(14)
    expect(indexOfSpot(spot, rows.slice(0, 2))).toBe(1)
    props.onScroll({ y: 122 })
    state.list[0].pr = "other"
    flush()
    expect(state.list[0].spots.at(-1).top).toBe(712)
    expect(validSpot({ ...spot, top: NaN })).toBe(false)
  } finally {
    globalThis.task = previous
  }
})

const comment = (id, created, author = "other") => ({
  id,
  created,
  author,
  body: id,
  url: `#issuecomment-${id}`,
})
const thread = (id) => ({
  id,
  comments: [comment("first", 1, "viewer"), comment("last", 3)],
  earlier: { count: 1, cursor: id },
})
const pr = {
  id: "pr",
  repo: "example/demo",
  number: 17,
  viewer: "viewer",
  viewerIsAuthor: false,
  conversation: [comment("new", 4)],
  conversationMore: { comments: "start", reviews: "review" },
  threads: [thread("a"), thread("b")],
}
function fixture() {
  const pending = []
  const seen = []
  const pages = historyPages(
    (method, input) => {
      const request = Promise.withResolvers()
      pending.push({ method, input, ...request })
      return request.promise
    },
    () => true,
    (next) => seen.push(next),
  )
  pages.refresh(pr)
  return { pages, pending, seen }
}
test("automatic row measurement on a restored view cannot move its saved anchor", () => {
  let now = 1000
  const ctx = { services: { System: { Now: () => now } }, Disposing: { Connect() {} } }
  const memory = scrollMemory(ctx, {
    Get: () => ({ list: [] }),
    Set: () => {
      throw Error("unexpected write")
    },
  })
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `item${i}` }))
  const props = memory.position("one", "demo", "conversation", [
    { tab: "conversation", top: 750, anchor: "item15", offset: 0 },
  ])(rows)
  expect(props.scrollToIndex).toBe(15)
  now += 100
  props.onVisibleRows({ last: 19 })
  props.onScroll({ y: 900 })
  memory.flush()
})
test("older PR comments survive same-cursor refreshes, keep edits and merge by time", async () => {
  const { pages, pending, seen } = fixture()
  const first = pages.older()
  await pages.older()
  expect(pending).toHaveLength(1)
  expect(pending[0].input).toEqual({ repo: pr.repo, number: 17, cursors: pr.conversationMore })
  const next = { ...pr, conversation: [{ ...comment("new", 4), body: "edited" }] }
  pages.refresh(next)
  pending[0].resolve({ status: "ok", conversation: [comment("new", 4), comment("middle", 3), comment("old", 2)] })
  await first
  expect(seen.at(-1).conversation.map((c) => c.body)).toEqual(["old", "middle", "edited"])
  expect(pages.refresh(next).conversation).toEqual(seen.at(-1).conversation)
  expect(pages.refresh({ ...next, viewer: "another" }).conversation).toEqual(next.conversation)
})
test("thread pages arriving out of order keep the first and latest comments, and discard stale cursors", async () => {
  const { pages, pending, seen } = fixture()
  const a = pages.older("a")
  const b = pages.older("b")
  const reply = { status: "ok", comments: [comment("first", 1), comment("middle", 2), comment("middle", 2)] }
  pending[1].resolve(reply)
  await b
  const next = { ...pr, threads: [{ ...thread("a"), earlier: { count: 2, cursor: "changed" } }, thread("b")] }
  const updated = pages.refresh(next)
  const length = seen.length
  pending[0].resolve(reply)
  await new Promise((done) => setTimeout(done))
  expect(seen).toHaveLength(length)
  // It's read again from where the thread's newest replies now start.
  expect(pending[2].input).toEqual({ threadId: "a", cursor: "changed" })
  pending[2].resolve({ status: "ok", comments: [comment("added", 2), comment("middle", 2)] })
  await a
  expect(seen.at(-1).threads[0].comments.map((c) => c.id)).toEqual(["first", "added", "middle", "last"])
  expect(updated.threads[0]).toEqual(next.threads[0])
  expect(updated.threads[1].comments.map((c) => c.id)).toEqual(["first", "middle", "last"])
  expect(updated.threads[1].earlier).toBeUndefined()
})
test("failed pages allow retry, repeated cursors stop and logout cancels late results", async () => {
  const { pages, pending, seen } = fixture()
  const failed = pages.older()
  pending[0].reject(new Error("offline"))
  await failed
  expect(pages.requests.get("").error).toBe("offline")
  const retry = pages.older()
  pending[1].resolve({ status: "ok", more: pr.conversationMore })
  await retry
  expect(pages.requests.get("").error).toContain("same page")
  const late = pages.older()
  pages.clear()
  pages.refresh(pr)
  const length = seen.length
  pending[2].resolve({ status: "ok", conversation: [comment("late", 1)] })
  await late
  expect(seen).toHaveLength(length)
})
test("thread filters use authorship and published replies and stay visible until a filter changes", () => {
  const others = { id: "other", comments: [comment("one", 1), { ...comment("pending", 2, "viewer"), pending: true }] }
  const data = { ...pr, threads: [thread("a"), others, { ...thread("b"), resolved: true }] }
  const view = threadState(0)
  const rows = view.rows(data)
  const resolved = data.threads[2]
  expect(data.threads.map(view.folded)).toEqual([false, false, true])
  view.fold(resolved)
  expect(view.folded(resolved)).toBe(false)
  // Reopening a thread the reader never toggled unfolds it.
  expect(view.folded({ ...thread("c"), resolved: true })).toBe(true)
  expect(view.folded(thread("c"))).toBe(false)
  expect(rows.counts).toEqual({ you: 1, others: 1, resolved: 1 })
  expect(rows.visible).toHaveLength(2)
  const author = threadState(0).rows({ ...data, viewerIsAuthor: true })
  expect([...author.groups]).toEqual(["you"])
  rows.toggle("others")
  expect(view.rows(data).visible.map((t) => t.id)).toEqual(["a"])
  const changed = { ...data, threads: [{ ...thread("a"), resolved: true }] }
  expect(view.rows(changed).visible).toHaveLength(1)
  view.rows(changed).toggle("others")
  expect(view.rows(changed).visible).toHaveLength(0)
})
test("saved reading tabs keep legacy anchors and isolate dashboard, session and repository", () => {
  const spots = [{ tab: "threads", top: 42, offset: 1, anchor: "a" }]
  let state = { list: [null, { key: "one\nloom:pr/example/demo/17", pr: "Example/Demo#17", tab: "threads", spots }] }
  let version = 0
  const store = {
    Get: () => state,
    Set: (value) => {
      state = value
      version++
    },
    Version: () => version,
  }
  const ctx = {
    id: "loom",
    Disposing: { Connect() {} },
    services: { System: { Now: () => 1 }, Store: { Value: () => store } },
  }
  const view = readingViews(ctx)
  const args = ["one", "pr/example/demo/17", "example/demo#17"]
  expect(view(...args).tab).toBe("Threads")
  view(...args).select("Conversation")
  expect(state.list[0].spots).toEqual(spots)
  expect(readingViews(ctx)(...args).tab).toBe("Conversation")
  expect(view("two", args[1], args[2]).tab).toBe("Threads")
  expect(view("one", "queue", args[2]).tab).toBe("Threads")
  view("one", "queue", args[2]).select("Description")
  view("one", "queue", "example/second#17").select("Checks")
  const reopened = readingViews(ctx)
  expect(reopened("one", "queue", args[2]).tab).toBe("Description")
  expect(reopened("one", "queue", "example/second#17").tab).toBe("Checks")
  expect(reopened(...args).tab).toBe("Conversation")
  expect(view("one", "pr/example/second/17", "example/second#17").tab).toBe("Threads")
})

test("first scroll in a legacy PR preview keeps the other section's anchor after switching repositories", () => {
  const previous = globalThis.task
  try {
    globalThis.task = { delay: () => ({ cancel() {} }) }
    const key = "one\nloom:prs"
    const ref = "example/demo#17"
    const spots = [{ tab: "threads", anchor: "b", top: 125, offset: 0 }]
    let state = { list: [{ key, pr: ref, tab: "conversation", spots }] }
    let version = 0
    const store = {
      Get: () => state,
      Set: (next) => {
        state = next
        version++
      },
      Version: () => version,
    }
    const ctx = {
      id: "loom",
      Disposing: { Connect() {} },
      services: { System: { Now: () => 1 }, Store: { Value: () => store } },
    }
    const read = readingViews(ctx)
    const rows = [{ id: "header" }, { id: "a" }, { id: "b" }]
    const preview = read("one", "queue", ref)
    expect(preview.tab).toBe("Conversation")
    const position = preview.position(rows)
    position.onVisibleRows({ last: 2 })
    position.onScroll({ y: 90 })
    read("one", "queue", "example/second#17").select("Checks")
    const reopened = readingViews(ctx)
    expect(reopened("one", "queue", ref).position(rows).scrollToIndex).toBe(1)
    reopened("one", "queue", ref).select("Threads")
    expect(reopened("one", "queue", ref).position(rows).scrollToIndex).toBe(2)
  } finally {
    globalThis.task = previous
  }
})
