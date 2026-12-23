import { afterEach, beforeEach, expect, test } from "bun:test"
import { editor, find, flatten, host, loadGui, signal, tasks, words } from "../support/native-host"

const folder = { path: "/work", name: "work", key: "project\n/work", items: [] }
const draft = { id: "tab", title: "New session", draft: true, active: true, updated: 0 }
const waiting = { id: "waiting", title: "Fix checkout", status: "waiting-question", updated: 2 }
const alias = { id: "fast", name: "Fast", providerID: "sample", modelID: "fast", variant: "" }

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

function sessions({ items = [], stores = {}, git = {}, groups = () => [{ ...folder, items }] } = {}) {
  const { installPicker } = loadGui("picker.js")
  const { installAliases } = require("../../gui/aliases.js")
  const app = host({ stores })
  app.ctx.FocusChanged = signal()
  const slots = new Map()
  app.ctx.AddSlot = (slot) => slots.set(slot.id, slot)
  const children = new Map()
  /** What Desktop lists, where it differs from the sidebar's rows. */
  /** @type {{server:string,rows?:any[]}} */
  const listed = { server: "local" }
  app.ctx.services.Servers = { Current: () => listed.server }
  let generation = 0
  const aliases = installAliases(app.ctx)
  const menus = []
  const reads = []
  const popup = editor()
  const quiet = { Get: () => ({ shown: false }) }
  const tree = {
    popup,
    aliases,
    groupReturned: signal(),
    search: editor(),
    resetPopup: () => {},
    render: () => null,
    git: { failures: new Map(), running: new Map(), reserve: () => () => {}, ...git },
    draft: (group, dialog, ask) => aliases.start(group, dialog, ask),
    sessionMenu: (_, item) => menus.push(item.id),
  }
  const data = {
    groups: () => ({ groups: groups(), pinned: [] }),
    projects: () => [{ name: "work", directories: ["/work"] }],
    index: { list: () => listed.rows ?? [...items, ...[...children.values()].flat()] },
    find: (id) => {
      const item = items.find((entry) => entry.id === id)
      return item && { item, group: folder }
    },
    prefs: { options: () => ({ hidden: new Set() }), branch: quiet, groups: { Get: () => ({ list: [] }) } },
    unread: () => new Set(),
    git: new Map([["/work", { directory: "/work", branch: "main", changes: 0 }]]),
    prs: new Map(),
    agents: { conflicts: () => [], children },
    pins: app.ctx.services.Store.Value("pins", { local: ["one", "two"], global: [] }),
    generation: () => generation,
    onBranchPrs: () => {},
    discover: () => {},
  }
  const prs = {
    reader: { comments: { label: () => "" }, mark: () => null },
    picker: { editor: editor(), show: () => {}, searchSprint: () => {}, render: () => null },
    records: {
      enabled: quiet,
      merges: { list: () => [] },
      onLists: () => {},
      readLists: async () => {},
      opened: () => reads.push(app.state.dialog),
      snapshot: () => ({ version: 0 }),
      changed: signal(),
    },
  }
  const open = installPicker(app.ctx, data, tree, prs)
  const view = () => app.dialogs.get(app.state.dialog).render()
  /** Desktop reports new statuses and redraws. */
  const update = async (change = () => {}) => {
    change()
    generation++
    slots.get("picker-size").render({}, {})
    await timers.settle()
  }
  const event = (name, payload) => app.ctx.services.Server.OnEvent(name).Fire({ data: payload })
  return { ...app, tree, data, pins: data.pins, menus, reads, open, popup, view, update, event, children, listed }
}

test("opening Sessions on any tab asks for current pull requests, and closing it doesn't", () => {
  const { open, reads } = sessions()
  for (const tab of ["all", "new", "messages"]) open(tab)
  open()
  expect(reads).toEqual(["switcher", "switcher", "switcher"])
})

test("a draft found in All opens, but has no session menu", async () => {
  const { open, popup, view, menus } = sessions({ items: [draft, { ...waiting, title: "New checkout" }] })
  open("all")
  popup.SetText("new")
  const row = find(view(), "loom-popup-session-tab")
  row.onContextMenu({ x: 1, y: 1 })
  popup.KeyPressed.Fire("ArrowDown")
  view()
  popup.KeyPressed.Fire("mod+.")
  find(view(), "loom-popup-session-waiting").onContextMenu({ x: 1, y: 1 })
  expect(menus).toEqual(["waiting"])
  expect(row.onPress).toBeFunction()
})

test("dismissing the alias step returns to the New tab and its search", async () => {
  const { open, view, state, dismiss, ctx } = sessions({ stores: { aliases: { list: [alias] } } })
  open("new")
  const search = find(view(), "loom-choice-filter").editor
  search.SetText("wor")
  find(view(), "loom-choice-filter").onSubmit({})
  expect(state.dialog).toBe("choose-alias")
  dismiss()
  await timers.settle()
  expect(state.dialog).toBe("switcher")
  expect(find(view(), "loom-choice-filter").editor.Text()).toBe("wor")

  find(view(), "loom-choice-filter").onSubmit({})
  dismiss()
  state.dialog = "linear"
  await timers.settle()
  expect(state.dialog).toBe("linear")
  expect(ctx.services.Store.Value("rememberAlias").Get()).toEqual({ sidebar: "", popup: "" })
})

test("a palette command reopens a working palette when its alias step is dismissed", async () => {
  const { open, popup, view, state, dismiss } = sessions({ stores: { aliases: { list: [alias] } } })
  open("all")
  popup.SetText("> new work")
  find(view(), "loom-popup-folder-/work").onPress()
  expect(state.dialog).toBe("choose-alias")
  dismiss()
  await timers.settle()
  find(view(), "loom-popup-folder-/work").onPress()
  expect(state.dialog).toBe("choose-alias")
})

test("picking an alias, or starting from the sidebar, doesn't bring Sessions back", async () => {
  const { open, view, state, dismiss, ctx } = sessions({ stores: { aliases: { list: [alias] } } })
  open("new")
  find(view(), "loom-choice-filter").onSubmit({})
  find(view(), "loom-default-model").onPress()
  await timers.settle()
  expect(state.dialog).toBeUndefined()
  expect(state.tabs).toEqual([{ directory: "/work", server: "local" }])

  loadGui("aliases.js").installAliases(ctx).start(folder, false)
  dismiss()
  await timers.settle()
  expect(state.dialog).toBeUndefined()
})

test("Sessions set to open on Inbox shows All while the Inbox is empty", () => {
  const stores = () => ({ popupTab: { open: "active" } })
  const empty = sessions({ stores: stores() })
  empty.open()
  expect(find(empty.view(), "loom-all").selected).toBe(true)
  const busy = sessions({ items: [waiting], stores: stores() })
  busy.open()
  expect(find(busy.view(), "loom-popup-active").selected).toBe(true)
  const asked = sessions({ stores: stores() })
  asked.open("active")
  expect(words(asked.view())).toContain("Nothing needs your attention.")
  const last = sessions({ stores: { popupTab: { open: "last" }, popupLast: { tab: "active" } } })
  last.open()
  expect(find(last.view(), "loom-popup-active").selected).toBe(true)
})

/** A session waiting on a request, snoozed until its next update. */
async function snoozed(server = {}) {
  const item = { ...waiting, status: "waiting-permission" }
  const window = sessions({ items: [item] })
  Object.assign(window.listed, server)
  const { open, view, state } = window
  open("active")
  state.choice = "update"
  flatten(view())
    .map(({ args: [props] }) => props)
    .find((props) => props?.key?.startsWith("loom-later-"))
    .onPress({})
  await timers.settle()
  const shown = () => words(view()).includes(item.title)
  await window.update()
  expect(shown()).toBe(false)
  return { ...window, item, shown }
}

test("a snoozed request stays snoozed while it is pending, also after the window refocuses", async () => {
  const { ctx, item, shown, update } = await snoozed()
  await update(() => (item.updated = 50))
  expect(shown()).toBe(false)
  // A reconnecting window can show the old status, then busy, until its requests load.
  ctx.services.Server.Connected.Fire(true)
  await update()
  await update(() => (item.status = "busy"))
  await update(() => (item.status = "waiting-permission"))
  expect(shown()).toBe(false)
  ctx.services.System.Now = () => 60_000
  await update()
  await update(() => (item.status = "busy"))
  await update(() => (item.status = "waiting-permission"))
  expect(shown()).toBe(true)
})

test("a later request from a snoozed session shows, even with Sessions closed throughout", async () => {
  const { item, shown, update, state, open } = await snoozed()
  state.dialog = undefined
  await update(() => (item.status = "busy"))
  await update(() => (item.status = "waiting-permission"))
  open("active")
  expect(shown()).toBe(true)
})

test("an answer or another request ends the snooze when the status never changes", async () => {
  for (const [name, payload] of [
    ["permission.replied", { sessionID: "waiting", requestID: "first" }],
    ["permission.asked", { sessionID: "waiting", id: "second" }],
    ["form.created", { form: { sessionID: "waiting", id: "second" } }],
    ["session.execution.", { sessionID: "waiting" }],
  ]) {
    const { shown, update, event } = await snoozed()
    event(name, { ...payload, sessionID: "another", form: undefined })
    await update()
    expect(shown()).toBe(false)
    event(name, payload)
    await update()
    expect(shown()).toBe(true)
  }
})

test("a request Desktop approves on its own leaves the snoozed one alone", async () => {
  const { shown, update, event } = await snoozed()
  event("permission.asked", { sessionID: "waiting", id: "second" })
  event("permission.replied", { sessionID: "waiting", requestID: "second" })
  await update()
  expect(shown()).toBe(false)
})

test("a subagent's own request shows despite its session being snoozed", async () => {
  const { children, shown, update } = await snoozed()
  await update(() => children.set("waiting", [{ id: "child", status: "waiting-permission" }]))
  expect(shown()).toBe(true)
})

/** Moves the window to a server and lets its statuses load. */
async function moveTo({ ctx, listed, update }, server, rows) {
  await update(() => Object.assign(listed, { server, rows }))
  const now = ctx.services.System.Now() + 60_000
  ctx.services.System.Now = () => now
  await update()
}

test("moving the window to another server and back neither ends nor keeps a snooze", async () => {
  const window = await snoozed()
  const { item, shown, update, event } = window
  // Away, Desktop reports the session as busy. The sidebar's rows follow once they have read its requests.
  const busy = [{ ...item, status: "busy" }]
  item.status = "busy"
  await moveTo(window, "remote", busy)
  await update(() => (item.status = "waiting-permission"))
  expect(shown()).toBe(false)
  await moveTo(window, "local")
  expect(shown()).toBe(false)

  await moveTo(window, "remote", busy)
  event("permission.replied", { sessionID: "waiting", requestID: "first" })
  await moveTo(window, "local")
  expect(shown()).toBe(true)
})

test("a snooze outlasts a restart of the local server while the window is on another one", async () => {
  const rows = [{ ...waiting, status: "busy" }]
  const window = await snoozed({ server: "remote", rows })
  const { ctx, item, shown, update } = window
  await moveTo(window, "remote", rows)
  // The row loses its request until the restarted server's requests load.
  ctx.services.Server.OnEvent("server.connected").Fire({})
  await update(() => (item.status = "busy"))
  await update(() => (item.status = "waiting-permission"))
  expect(shown()).toBe(false)
})

test("a session snoozed from another server shows its next request", async () => {
  const rows = [{ ...waiting, status: "busy" }]
  const window = await snoozed({ server: "remote", rows })
  const { item, shown, update } = window
  await moveTo(window, "remote", rows)
  await update(() => (item.updated = 50))
  expect(shown()).toBe(false)
  await update(() => (item.status = "busy"))
  await update(() => (item.status = "waiting-permission"))
  expect(shown()).toBe(true)

  // A request from a subagent Desktop doesn't list, while its session keeps waiting.
  const { ctx, event, ...next } = await snoozed({ server: "remote", rows })
  ctx.services.Server.RequestAsync = async (_, path) => ({
    ok: true,
    json: { data: { parentID: path.endsWith("/deep") ? "child" : "waiting" } },
  })
  event("session.execution.", { sessionID: "deep" })
  await next.update()
  expect(next.shown()).toBe(false)
  event("permission.asked", { sessionID: "deep", id: "second" })
  await next.update()
  expect(next.shown()).toBe(true)
})

test("a refused command says why and leaves the palette working", async () => {
  const errors = []
  const requests = []
  let busy = true
  const { open, popup, view, state, ctx } = sessions({
    git: {
      request: () => {
        requests.push("push")
        state.dialog = undefined
      },
      trees: { run: () => requests.push("worktree") },
      reserve: () => {
        if (busy) throw new Error("Another Git action is running in this folder.")
        return () => {}
      },
    },
  })
  ctx.services.Toast.Error = (text) => errors.push(text)
  open("all")
  popup.SetText("> work")
  find(view(), "loom-popup-push-/work").onPress()
  await timers.settle()
  expect(errors).toEqual(["Another Git action is running in this folder."])

  busy = false
  state.live = false
  find(view(), "loom-popup-worktree-create-/work").onPress()
  await timers.settle()
  expect(errors.at(-1)).toContain("disconnected")
  expect(requests).toEqual([])

  // One that gives up for a reason of its own.
  state.live = true
  find(view(), "loom-popup-worktree-create-/work").onPress()
  await timers.settle()
  expect(requests).toEqual(["worktree"])
  expect(errors.at(-1)).toContain("New worktree · work")

  popup.SetText("> push")
  find(view(), "loom-popup-push-/work").onPress()
  await timers.settle()
  expect(requests).toEqual(["worktree", "push"])
  expect(errors).toHaveLength(3)
})

test("closing a draft or unpinning from Sessions brings the keyboard back to its search", async () => {
  const { open, popup, ctx, state, pins } = sessions()
  const { Tabs } = ctx.services
  const show = async (...ids) => {
    Tabs.List = () => ids.map((id) => ({ id, kind: id === "session" ? "session" : "draft", server: "local" }))
    Tabs.Changed.Fire()
    await timers.settle()
  }
  let focused = false
  let taken = 0
  popup.Focused = () => focused
  popup.Focus = () => {
    // Desktop can still take the first one away.
    focused = !!taken++
  }
  await show("a", "b", "session")
  open("all")
  await timers.settle()
  const lose = async (change) => {
    focused = false
    taken = 0
    await change()
    await timers.settle()
    return focused
  }
  const unpin = (...local) => pins.Set({ local, global: [] })
  expect(await lose(() => show("b", "session"))).toBe(true)
  expect(await lose(() => unpin("two"))).toBe(true)
  // Pinning, or a session tab that Loom closes by itself, removes nothing that was pressed here.
  expect(await lose(() => unpin("two", "three"))).toBe(false)
  expect(await lose(() => show("b"))).toBe(false)
  // While another window is in use, the change is that window's.
  ctx.FocusChanged.Fire(false)
  expect(await lose(() => unpin("two"))).toBe(false)
  ctx.FocusChanged.Fire(true)
  // Opening the row's menu leaves the keyboard to it, and to Move and Fork after it.
  for (const key of ["mod+.", "Shift+Enter"]) {
    unpin("two", "three")
    expect(
      await lose(() => {
        unpin("two")
        popup.KeyPressed.Fire(key)
      }),
    ).toBe(false)
  }
  // Opening a tab, or closing one without Sessions, leaves the keyboard alone.
  expect(await lose(() => show("b", "c"))).toBe(false)
  state.dialog = undefined
  expect(await lose(() => show("c"))).toBe(false)
})

test("a group edited from Sessions returns to its tab with the search focused", async () => {
  const { open, tree, state, view } = sessions()
  open("new")
  await timers.settle()
  const focused = []
  find(view(), "loom-choice-filter").editor.Focus = () => focused.push(state.dialog)
  state.dialog = undefined
  tree.groupReturned.Fire()
  await timers.settle()
  expect(focused).toEqual(["switcher"])
})

test("aliases work from a window on another server, whose models say nothing about this one's", async () => {
  const { open, view, state, listed, ctx } = sessions({ stores: { aliases: { list: [alias] } } })
  listed.server = "elsewhere"
  ctx.services.Models.List = () => [{ providerId: "other", modelId: "model" }]
  open("new")
  find(view(), "loom-choice-filter").onSubmit({})
  expect(words(view()).join(" ")).not.toContain("Unavailable")
  find(view(), "Fast").onPress()
  expect(state.tabs).toEqual([{ directory: "/work", server: "local" }])

  state.dialog = undefined
  listed.server = "local"
  open("new")
  find(view(), "loom-choice-filter").onSubmit({})
  expect(words(view()).join(" ")).toContain("Unavailable")
})

/** Three folders with a waiting session each, which can be reordered or removed while Sessions is open. */
function movable() {
  const names = { now: ["one", "two", "three"] }
  const opened = []
  const window = sessions({
    groups: () =>
      names.now.map((name) => ({
        ...{ path: "/" + name, name, key: "project\n/" + name },
        items: [{ ...waiting, id: name, title: "Task " + name }],
      })),
  })
  window.data.rpc = async () => ({ status: "ok", results: [] })
  window.tree.draft = (group) => opened.push(group.name)
  window.tree.select = (row) => opened.push(row.item.id)
  const nodes = () => flatten(window.view()).map(({ args: [props] }) => props)
  return {
    ...window,
    opened,
    names,
    press: (key) => {
      window.view()
      nodes()
        .find((props) => props?.editor)
        .editor.KeyPressed.Fire(key)
    },
    submit: () =>
      nodes()
        .find((props) => props?.editor)
        .onSubmit({}),
    selected: () =>
      nodes().find((props) => props?.selected && /-(one|two|three)$|\/(one|two|three)$/.test(props.key))?.key,
  }
}

test.each(["new", "active", "all"])(
  "the row picked in %s stays picked, and Enter does nothing once it's gone",
  async (tab) => {
    const window = movable()
    const { open, popup, names, press, submit, selected, opened } = window
    open(tab)
    if (tab === "all") popup.SetText("task")
    press("ArrowDown")
    const picked = selected()
    const name = picked.match(/\w+$/)[0]
    const rest = names.now.filter((other) => other !== name)
    await window.update(() => (names.now = [...rest, name]))
    expect(selected()).toBe(picked)
    await window.update(() => (names.now = rest))
    expect(selected()).toBeUndefined()
    submit()
    press("mod+.")
    expect(opened).toEqual([])
    await window.update(() => (names.now = [...rest, name]))
    expect(selected()).toBe(picked)
    submit()
    expect(opened).toEqual([name])

    open(tab)
    if (tab === "all") popup.SetText("task")
    press("ArrowDown")
    const gone = selected().match(/\w+$/)[0]
    await window.update(() => (names.now = names.now.filter((other) => other !== gone)))
    press("ArrowUp")
    const last = selected()
    press("ArrowDown")
    expect(selected()).not.toBe(last)
    expect(selected()).toBeDefined()
  },
)

/** The names listed, in order. */
const listed = ({ view }) =>
  flatten(view()).flatMap(
    ({ args: [props] }) => /^loom-(?:choice|popup)-(?:session-)?\/?(one|two|three)$/.exec(props?.key)?.[1] ?? [],
  )

test.each(["new", "active", "all"])(
  "in %s the arrows go on from the place of a picked row that's gone, until the person lists something else",
  async (tab) => {
    const window = movable()
    const { open, popup, names, press, selected } = window
    const show = () => {
      open(tab)
      if (tab === "all") popup.SetText("task")
    }
    for (const [arrow, place] of [
      ["ArrowDown", 1],
      ["ArrowUp", 0],
    ]) {
      names.now = ["one", "two", "three"]
      show()
      press("ArrowDown")
      const gone = listed(window)[1]
      await window.update(() => (names.now = names.now.filter((name) => name !== gone)))
      expect(selected()).toBeUndefined()
      press(arrow)
      expect(selected()).toEndWith(listed(window)[place])
    }
    const field = () => flatten(window.view()).find(({ args: [props] }) => props?.editor).args[0].editor
    const left = listed(window)[1]
    press("ArrowDown")
    await window.update(() => (names.now = names.now.filter((name) => name !== left)))
    field().SetText("o")
    expect(selected()).toEndWith(listed(window)[0])
  },
)

test.each(["new", "active", "all"])(
  "in %s Enter waits a moment when the first row replaced another by itself",
  async (tab) => {
    const window = movable()
    const { open, popup, names, submit, selected, opened } = window
    let now = 1000
    window.ctx.services.System.Now = () => now
    open(tab)
    if (tab === "all") popup.SetText("task")
    const [first, second] = listed(window)
    await window.update(() => (names.now = names.now.filter((name) => name !== first)))
    expect(selected()).toEndWith(second)
    submit()
    expect(opened).toEqual([])
    now += 400
    submit()
    expect(opened).toEqual([second])
  },
)

test("another tab starts on its first row again", () => {
  const window = movable()
  window.open("new")
  window.press("ArrowDown")
  window.press("Shift+Tab")
  window.press("Tab")
  expect(window.selected()).toEndWith(listed(window)[0])
})

test("a row picked in search stays picked when the server reconnects", async () => {
  const { open, popup, emit, press, selected } = movable()
  open("all")
  popup.SetText("task")
  press("ArrowDown")
  const picked = selected()
  // A new event stream, as after the server restarted.
  emit("server.connected")
  expect(selected()).toBe(picked)
})

test("search shows six sessions from history that aren't in hidden folders", async () => {
  const { open, popup, data, view } = sessions()
  const hit = (sessionID, directory) => ({
    ...{ sessionID, directory, title: "Found " + sessionID, updated: 1 },
    matches: [{ kind: "user", text: "cache" }],
  })
  const results = [...Array.from({ length: 6 }, (_, i) => hit("secret" + i, "/hidden")), hit("open", "/work")]
  data.rpc = async () => ({ status: "ok", results })
  let hidden = new Set(["/hidden"])
  data.prefs.options = () => ({ hidden })
  open("all")
  popup.SetText("cache")
  await timers.settle()
  const found = () => words(view()).filter((text) => text.startsWith("Found"))
  expect(found()).toEqual(["Found open"])
  hidden = new Set()
  expect(found()).toHaveLength(6)
})

test("the alias step keeps the picked alias when aliases change in another window", () => {
  const list = ["one", "two", "three"].map((id) => ({ ...alias, id, name: id }))
  const { ctx, tree, view, state } = sessions({ stores: { aliases: { list } } })
  const { Store } = ctx.services
  const saved = Store.Value("aliases")
  tree.aliases.start(folder, false)
  const search = () => find(view(), "loom-alias-search").editor.KeyPressed
  const selected = () => list.find(({ id }) => find(view(), "loom-alias-" + id)?.selected)?.id
  expect(selected()).toBe("one")
  search().Fire("ArrowDown")
  saved.Set({ list: [list[2], list[0], list[1]] })
  expect(selected()).toBe("two")
  saved.Set({ list: [list[2], list[0]] })
  expect(selected()).toBeUndefined()
  search().Fire("Enter")
  expect(state.dialog).toBe("choose-alias")
  search().Fire("ArrowDown")
  expect(find(view(), "loom-default-model").selected).toBe(true)
  search().Fire("ArrowUp")
  expect(selected()).toBe("one")
  search().Fire("Enter")
  expect(state.dialog).toBeUndefined()
})

test("the alias step's arrows go on from the place of an alias that's gone, past unavailable ones", () => {
  const list = ["one", "two", "off", "three"].map((id) => ({ ...alias, id, name: id }))
  list[2].modelID = "missing"
  const { ctx, tree, view, state } = sessions({ stores: { aliases: { list } } })
  let now = 1000
  ctx.services.System.Now = () => now
  const saved = ctx.services.Store.Value("aliases")
  const search = () => find(view(), "loom-alias-search").editor
  const selected = () => list.find(({ id }) => find(view(), "loom-alias-" + id)?.selected)?.id
  for (const [arrow, next] of [
    ["ArrowDown", "three"],
    ["ArrowUp", "one"],
  ]) {
    saved.Set({ list })
    tree.aliases.start(folder, false)
    search().KeyPressed.Fire("ArrowDown")
    saved.Set({ list: list.filter(({ id }) => id !== "two") })
    expect(selected()).toBeUndefined()
    search().KeyPressed.Fire(arrow)
    expect(selected()).toBe(next)
  }
  search().SetText("o")
  expect(selected()).toBe("one")
  saved.Set({ list: list.slice(1) })
  expect(selected()).toBe("two")
  search().KeyPressed.Fire("Enter")
  expect(state.dialog).toBe("choose-alias")
  now += 400
  search().KeyPressed.Fire("Enter")
  expect(state.dialog).toBeUndefined()
})
