import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, editor, flatten, host, loadGui, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

test("typing on in All doesn't stop the pull request lists it started loading", async () => {
  const { createPalette } = loadGui("palette.js")
  const { createPrData } = loadGui("pr-data.js")
  const { ctx, state } = host()
  Object.assign(ctx, { FocusChanged: signal() })
  const reply = Promise.withResolvers()
  const rpc = asDesktop(async (method) => {
    if (method === "githubPullRequestList") return reply.promise
    if (method === "sessionTextSearch") return { status: "ok", results: [] }
    return { status: "needs-auth", tickets: [] }
  })
  const data = { rpc, groups: () => ({ groups: [] }), refreshBranches() {} }
  const records = createPrData(ctx, data, () => false)
  const popup = editor()
  const palette = createPalette(ctx, data, { popup }, { records, picker: { searchSprint() {} } })
  state.dialog = "switcher"
  palette.start()
  popup.SetText("cache")
  await timers.settle()
  expect(records.snapshot().listing).toBe(true)
  popup.SetText("cache limits")
  reply.resolve({ status: "ok", prs: [], requested: [] })
  await timers.settle()
  expect(records.snapshot().listing).toBe(false)
})

test("All searches messages again once the local server restarts, whichever server the window uses", async () => {
  const { createPalette } = loadGui("palette.js")
  const { ctx, state } = host()
  ctx.services.Servers.Current = () => "remote"
  const calls = []
  const data = {
    rpc: async (method) => (calls.push(method), { status: "ok", results: [] }),
    groups: () => ({ groups: [] }),
  }
  const records = { readLists() {}, enabled: { Get: () => ({ shown: false }) } }
  const popup = editor()
  state.dialog = "switcher"
  createPalette(ctx, data, { popup }, { records, picker: { searchSprint() {} } }).start()
  popup.SetText("cache")
  await timers.settle()
  expect(calls).toEqual(["sessionTextSearch"])
  ctx.services.Server.OnEvent("server.connected").Fire({})
  await timers.settle()
  expect(calls).toEqual(["sessionTextSearch", "sessionTextSearch"])
})

/** Picks from a PR's menu in All after `change` happened behind it. */
async function pick(choice, change) {
  const { createPalette } = loadGui("palette.js")
  const { ctx, state } = host()
  const { services } = ctx
  const url = "https://github.com/example/demo/pull/7"
  const pr = { repo: "example/demo", number: 7, title: "Cache limits", url, state: "open", branch: "cache", updated: 1 }
  const github = { status: "ok", prs: [pr], requested: [], folders: {} }
  const copied = []
  services.System.CopyText = (text) => copied.push(text)
  const menu = Promise.withResolvers()
  services.Menu.OpenAsync = () => menu.promise
  const data = {
    rpc: async () => ({ status: "ok", results: [] }),
    groups: () => ({ groups: [], pinned: [] }),
    projects: () => [],
    prefs: { options: () => ({ hidden: new Set() }) },
    unread: () => new Set(),
    generation: () => 0,
    git: new Map(),
    prs: new Map(),
  }
  const records = {
    readLists() {},
    enabled: { Get: () => ({ shown: false }) },
    snapshot: () => ({ lists: github, version: 0 }),
  }
  const popup = editor()
  const opened = []
  const tree = { popup, openPr: (ref) => opened.push(ref.number) }
  const reader = { comments: { label: () => "" } }
  const palette = createPalette(ctx, data, tree, { records, reader, picker: { searchSprint() {} } })
  const row = () =>
    flatten(palette.render({ type: "toggle", args: [] }))
      .map(({ args: [props] }) => props)
      .find((props) => props?.onContextMenu && props.label.includes("Cache limits"))
  state.dialog = "switcher"
  palette.start()
  popup.SetText("cache")
  await timers.settle()
  row().onContextMenu({ x: 1, y: 1 })
  await change({ palette, state, services, github })
  await timers.settle()
  palette.render({ type: "toggle", args: [] })
  menu.resolve(choice)
  await timers.settle()
  return { opened, copied, external: state.external, dialog: state.dialog, listed: !!row() }
}
const nothing = { opened: [], copied: [], external: [] }

test("a PR that left All behind its menu still opens and copies, also after a reconnect", async () => {
  const url = "https://github.com/example/demo/pull/7"
  const merged = ({ github }) => (github.prs = [])
  const reconnected = ({ services }) => services.Server.OnEvent("server.connected").Fire({})
  for (const change of [merged, reconnected]) {
    expect(await pick("reader", change)).toMatchObject({ ...nothing, opened: [7], dialog: undefined })
    expect(await pick("copy", change)).toMatchObject({ ...nothing, copied: [url] })
    expect(await pick("open", change)).toMatchObject({ ...nothing, external: [url] })
  }
  expect((await pick("copy", merged)).listed).toBe(false)
})

test("a choice in All made after Sessions closed does nothing, even once it's open again", async () => {
  const close = ({ palette, state }) => {
    palette.stop()
    state.dialog = undefined
  }
  const reopen = (window) => {
    close(window)
    window.state.dialog = "switcher"
    window.palette.start()
  }
  for (const change of [close, reopen])
    for (const choice of ["reader", "copy", "open"]) expect(await pick(choice, change)).toMatchObject(nothing)
})
