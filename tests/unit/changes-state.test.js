import { expect, test } from "bun:test"
import { changesState } from "../../gui/changes-state"
import { changesRoute } from "../../gui/changes-route"

const first = { sessionId: "first", directory: "checkout", tab: "changes" }
const second = { ...first, sessionId: "other" }
test("thread jumps use only their own PR and session and are consumed once", () => {
  const services = { Sessions: { Routed: () => ({ id: "first", serverId: "local" }) }, Layout: { OpenPanel() {} } }
  const route = changesRoute({ services, Disposing: { Connect() {} } }, () => {})
  const pr = { repo: "Example/Demo", number: 17 }
  const tab = "changes/example/demo/17"
  route.reveal(pr, { path: "file", line: 70, leftSide: true })
  expect(route.takeJump({ ...second, tab })).toBeUndefined()
  expect(route.takeJump({ ...first, tab: tab + "1" })).toBeUndefined()
  expect(route.takeJump({ ...first, tab })).toMatchObject({
    path: "file",
    line: { old: 70 },
    view: "pr:example/demo#17",
  })
  expect(route.takeJump({ ...first, tab })).toBeUndefined()
  route.reveal(pr, { path: "file", line: 70, outdated: true })
  expect(route.takeJump({ ...first, tab }).line).toBeUndefined()
})

function fixture(values = {}) {
  const Store = {
    Value: (name, fallback) => ({
      Version: () => 0,
      Get: () => values[name] ?? fallback,
      Set: (value) => {
        values[name] = value
      },
    }),
  }
  return changesState({ services: { Store } })
}

test("Changes keeps saved fields independent and rejects malformed scales and unrelated settings", () => {
  const values = {
    changesPrefs: { layout: "bad", wrap: true, ignoreWhitespace: "no" },
    changesContext: { lines: -5 },
    changesTree: { width: 1e10 },
    changesModes: { list: [null, { session: "first", mode: "staged", commit: "-bad" }] },
  }
  const saved = structuredClone(values)
  const state = fixture(values)
  expect(state.initial(first)).toMatchObject({
    prefs: { layout: "unified", wrap: true, ignoreWhitespace: false, lines: 3, width: 0 },
    view: { mode: "staged" },
  })
  for (const [field, value] of [
    ["aliases", []],
    ["image", "url"],
    ["width", 10],
    ["lines", 33],
    ["scroll", { view: "pr:other", offset: 1, top: 1 }],
  ]) {
    state.update(first, { field, value })
  }
  expect(values).toEqual(saved)
})

test("Changes scopes modes and scroll by session and checkout, keeping independent positions per comparison", () => {
  const state = fixture()
  state.update(first, { field: "view", value: { session: "other", mode: "all", commit: "all" } })
  const line = { hash: 42, kind: "add", new: 22 }
  for (const [view, top] of [
    ["all", 17],
    ["staged", 100],
    ["all", 412],
  ]) {
    state.update(first, {
      field: "scroll",
      value: { key: "other", view, top, offset: 8, path: "a.ts", line, lineOffset: 2 },
    })
  }
  expect(state.initial(first).spots.map((s) => [s.view, s.top, s.line])).toEqual([
    ["staged", 100, line],
    ["all", 412, line],
  ])
  expect(state.initial(first).view).toEqual({ mode: "all", commit: "all" })
  expect(state.initial(second).view).toBeUndefined()
  expect(state.initial(second).spots).toEqual([])
  expect(state.initial({ ...first, directory: "elsewhere" }).spots).toEqual([])
  const moved = { ...first, directory: "elsewhere" }
  expect(state.initial(moved).view).toBeUndefined()
  state.update(moved, { field: "view", value: { mode: "staged", turn: true } })
  expect(state.initial(first).view).toEqual({ mode: "all", commit: "all" })
  expect(state.initial(moved).view).toMatchObject({ mode: "staged", turn: true })
})

test("PR comparisons cannot overwrite the local mode or another repository's position", () => {
  const state = fixture()
  const pr = { ...first, tab: "changes/example/demo/17" }
  const other = { ...first, tab: "changes/example/second/17" }
  state.update(first, { field: "view", value: { mode: "staged" } })
  state.update(pr, { field: "view", value: { mode: "all" } })
  for (const view of ["staged", "pr:example/demo#17", "pr:example/second#17"]) {
    state.update(pr, { field: "scroll", value: { view, top: 400, offset: 8 } })
  }
  expect(state.initial(first).view.mode).toBe("staged")
  expect(state.initial(first).spots).toEqual([])
  expect(state.initial(other).spots).toEqual([])
  expect(state.initial(pr).spots.map((s) => s.top)).toEqual([400])
})

test("a folder request is consumed once, only in its target session, and creating a session cannot hijack a later route", async () => {
  let routed = { serverId: "local", directory: "checkout", id: "first" }
  const pending = Promise.withResolvers()
  const opens = []
  const services = {
    Dialog: { IsOpen: () => false },
    Sessions: { Routed: () => routed },
    Layout: { OpenPanel: (name, options) => opens.push([name, options.sessionId]) },
    Tabs: { Open: ({ sessionId }) => opens.push(["tab", sessionId]) },
    Server: { RequestAsync: () => pending.promise },
  }
  const route = changesRoute({ services, Disposing: { Connect: () => {} } }, (dir) =>
    dir === "existing" ? "unused" : undefined,
  )
  await route.working("checkout")
  expect(route.take(second)).toBe(false)
  expect(route.take(first)).toBe(true)
  expect(route.take(first)).toBe(false)
  await route.working("checkout", undefined, "draft")
  expect(route.take({ ...first, tab: "changes/example/demo/17" })).toBe(false)
  expect(route.take(second)).toBe(false)
  expect(route.take(first)).toBe("draft")
  expect(route.take(first)).toBe(false)
  await route.working("existing")
  expect(route.take({ ...second, sessionId: "unused", directory: "moved" })).toBe(false)
  const open = route.working("fresh")
  routed = { ...routed, id: "new" }
  pending.resolve({ ok: true, json: { data: { id: "fresh" } } })
  await open
  expect(opens).toEqual([
    ["changes", "first"],
    ["changes", "first"],
    ["tab", "unused"],
    ["changes", "unused"],
  ])
})
