import { afterEach, beforeEach, expect, test } from "bun:test"
import { find, flatten, host, loadGui, signal, tasks, words } from "../support/native-host"

const row = (number) => ({
  id: `pr${number}`,
  repo: "example/demo",
  number,
  title: `Change ${number}`,
  url: `https://github.com/example/demo/pull/${number}`,
  state: "open",
  branch: "topic",
  updated: 500,
  headSha: "a",
})
const ticket = { id: "DEMO-1", title: "Cache", url: "https://linear.app/demo/issue/DEMO-1" }

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

/** The PRs tab and the Pull requests panel over the real lists. */
function lists() {
  const { createPrData } = loadGui("pr-data.js")
  const { createPrPicker } = require("../../gui/picker-prs.js")
  const { installDashboard } = require("../../gui/pr-dashboard.js")
  const app = host({ routed: { id: "here", serverId: "local", directory: "/work" } })
  const { ctx, state } = app
  ctx.FocusChanged = signal()
  const env = {
    now: 100_000,
    rows: [row(1)],
    held: [],
    hold: false,
    fail: "",
    notice: undefined,
    focused: [],
    picker: undefined,
  }
  ctx.services.System.Now = () => env.now
  ctx.services.Layout.PanelState = () => "visible"
  const create = ctx.CreateEditor
  ctx.CreateEditor = () => {
    const field = create()
    field.Focus = () => env.focused.push(field)
    return field
  }
  async function rpc(method, input) {
    if (method === "linearAvailable") return { available: false }
    if (env.hold) await new Promise((done) => env.held.push(done))
    if (env.fail && method !== "githubPullRequest") return { status: "error", message: env.fail, prs: [], tickets: [] }
    if (method === "linearSprintPrs") return { status: "ok", tickets: [{ ...ticket, prs: env.rows }] }
    if (method === "githubPullRequestStatuses")
      return { status: "ok", statuses: Object.fromEntries(input.ids.map((id) => [id, { checks: "SUCCESS" }])) }
    return { status: "ok", prs: env.rows, requested: [], notice: env.notice }
  }
  rpc.lastPrRead = () => env.now
  const data = {
    rpc,
    groups: () => ({ groups: [] }),
    generation: () => 0,
    prefs: { options: () => ({ hidden: new Set() }) },
    prs: new Map(),
    refreshBranches: () => {},
  }
  const reader = { comments: { label: () => "" }, poll() {}, revisit() {}, leavePreview() {} }
  let watching = () => false
  const records = createPrData(ctx, data, () => watching())
  let panel
  const panels = { register: (value) => (panel = value), shortcut: () => [], exit() {}, toggle() {} }
  const { carry } = installDashboard(ctx, data, panels, records, () => {}, reader)
  const picker = createPrPicker(ctx, data, records, reader, carry, () => {})
  watching = picker.watching
  const release = async () => {
    env.hold = false
    for (const done of env.held.splice(0)) done()
    await timers.settle()
  }
  return {
    ...app,
    env,
    records,
    picker,
    panel,
    release,
    async open() {
      state.dialog = "switcher"
      picker.show(true)
      panel.focus()
      await timers.settle()
    },
    /** What each surface draws around its rows, from top to bottom. */
    layouts: () =>
      [picker.render(), panel.render({ active: true, sessionId: "here", width: 400 })].map((view) =>
        flatten(view)
          .filter(({ type }) => type === "virtualList" || type === "text")
          .map(({ type, args: [content] }) => (type === "text" ? content : "rows"))
          // Ages change with the clock.
          .filter((text) => !/^\d+m$/.test(text)),
      ),
    texts: () => [picker.render(), panel.render({ active: true, sessionId: "here", width: 400 })].map((v) => words(v)),
    refresh: () => find(picker.render(), "loom-popup-refresh"),
    panelRefresh: () => find(panel.render({ active: true, sessionId: "here", width: 400 }), "loom-pr-refresh"),
  }
}

test("a read nobody asked for draws nothing around the rows, and changes them once", async () => {
  const view = lists()
  await view.open()
  const before = view.layouts()
  expect(before[0]).toContain("rows")
  const { env, records } = view
  env.now += 300_000
  env.hold = true
  records.branchesRead([row(1)])
  expect(records.snapshot().listing).toBe(true)
  expect(view.layouts()).toEqual(before)
  expect(view.refresh().disabled).toBe(true)

  env.rows = [{ ...row(1), headSha: "b" }, row(2)]
  for (const done of env.held.splice(0)) done()
  await timers.settle()
  expect(records.snapshot().pendingStatuses).toBe(2)
  expect(view.layouts()).toEqual(before)
  await view.release()
  expect(records.snapshot().lists.prs).toMatchObject([{ checks: "SUCCESS" }, { checks: "SUCCESS" }])
})

test("a read nobody asked for still brings its rows and its error when the checks can't be read", async () => {
  const view = lists()
  await view.open()
  const { env, records } = view
  env.now += 300_000
  env.hold = true
  env.rows = [row(1), row(2)]
  records.branchesRead([row(1)])
  for (const done of env.held.splice(0)) done()
  await timers.settle()
  env.fail = "Rate limited"
  await view.release()
  expect(records.snapshot().lists.prs).toHaveLength(2)
  for (const text of view.texts()) expect(text.join("\n")).toContain("Rate limited")
})

test("an error stays while an unasked read runs", async () => {
  const view = lists()
  await view.open()
  const { env, records } = view
  env.now += 300_000
  env.fail = "HTTP 502"
  records.branchesRead([row(1)])
  await timers.settle()
  const failed = view.layouts()
  for (const drawn of failed) expect(drawn).toContain("HTTP 502")
  env.now += 300_000
  env.hold = true
  records.branchesRead([row(1)])
  expect(view.layouts()).toEqual(failed)
  env.fail = ""
  await view.release()
  for (const drawn of view.layouts()) expect(drawn).not.toContain("HTTP 502")
})

test("Refresh and the first load say what they're doing", async () => {
  const view = lists()
  const { env } = view
  env.hold = true
  await view.open()
  for (const text of view.texts()) expect(text).toContain("Loading pull requests")
  for (const done of env.held.splice(0)) done()
  await timers.settle()
  for (const text of view.texts()) expect(text).toContain("Checking reviews and builds for 1 PRs")
  await view.release()
  const settled = view.layouts()

  for (const button of ["refresh", "panelRefresh"]) {
    env.hold = true
    view[button]().onPress()
    for (const text of view.texts()) expect(text).toContain("Loading pull requests")
    await timers.settle()
    await view.release()
    await timers.settle()
    expect(view.layouts()).toEqual(settled)
  }
})

test("a Sprint read is announced only when asked for, also while Linear is still answering", async () => {
  const view = lists()
  const { env, records, picker } = view
  await view.open()
  find(picker.render(), "loom-popup-source-sprint").onPress()
  await timers.settle()
  const sprint = () => view.layouts()[0]
  const before = sprint()
  expect(before).toContain("rows")
  env.now += 300_000
  env.hold = true
  void records.readSprint()
  expect(records.snapshot().loading).toBe(true)
  expect(sprint()).toEqual(before)
  await view.release()

  env.hold = true
  view.refresh().onPress()
  expect(sprint()).not.toEqual(before)
  await view.release()
  expect(sprint()).toEqual(before)
  env.now += 300_000
  env.hold = true
  void records.readSprint()
  expect(sprint()).toEqual(before)
  await view.release()
})

test("the search has the keyboard as soon as Refresh is pressed, and isn't given it again later", async () => {
  const view = lists()
  await view.open()
  const { env, picker } = view
  env.focused.length = 0
  env.hold = true
  view.refresh().onPress()
  expect(env.focused).toEqual([picker.editor])
  await view.release()
  expect(env.focused).toHaveLength(1)
})

test("repositories GitHub left out are named over the rows, without reading again or moving anything", async () => {
  const view = lists()
  const { env, records } = view
  env.notice = "Some repositories couldn't be read: acme."
  await view.open()
  const drawn = view.layouts()
  for (const layout of drawn) {
    expect(layout).toContain("rows")
    expect(layout.filter((text) => text === env.notice)).toHaveLength(1)
  }
  const { prStatus } = require("../../gui/inbox-status.js")
  expect(prStatus(records.snapshot())).toEqual({ message: env.notice, notice: true })

  env.hold = true
  void records.readLists()
  expect(records.snapshot().listing).toBe(false)
  env.now += 300_000
  records.branchesRead([row(1)])
  expect(records.snapshot().listing).toBe(true)
  expect(view.layouts()).toEqual(drawn)
  env.notice = undefined
  await view.release()
  for (const layout of view.layouts()) expect(layout.join()).not.toContain("couldn't be read")
})

test("repositories GitHub left out aren't an error: an empty list still says so, and there is nothing to retry", async () => {
  const view = lists()
  const { env, records } = view
  env.notice = "Some repositories couldn't be read: acme."
  env.rows = []
  await view.open()
  for (const text of view.texts()) {
    expect(text).toContain(env.notice)
    expect(text).toContain("No open pull requests")
  }
  expect(records.snapshot().listError).toBe("")
  const { prStatus, prStatusRow } = require("../../gui/inbox-status.js")
  const buttons = { button: (props) => ({ type: "button", ...props }) }
  const status = () => JSON.stringify(prStatusRow(prStatus(records.snapshot()), false, () => {}, buttons))
  expect(status()).toContain("acme")
  expect(status()).not.toContain("Retry")

  env.fail = "HTTP 502"
  env.now += 300_000
  await records.readLists()
  expect(status()).toContain("HTTP 502")
  expect(status()).toContain("Retry")
  for (const text of view.texts()) expect(text).not.toContain(env.notice)
})
