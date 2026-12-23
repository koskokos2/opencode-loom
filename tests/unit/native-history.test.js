import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, find, flatten, host, loadGui, tasks, words } from "../support/native-host"

const hit = (sessionID, time, text = "deploy") => ({
  sessionID,
  directory: "/work",
  title: sessionID,
  updated: time,
  matches: [{ kind: "assistant", text, time, session: sessionID, messageID: "message-" + sessionID }],
})
const old = hit("Old", 1)
const recent = hit("Recent", 9)

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

function history(answer) {
  const { createHistory } = loadGui("history.js")
  const app = host()
  const calls = []
  const data = {
    projects: () => [{ id: "project", name: "Project", canonical: "/work", directories: ["/work"] }],
    groups: () => ({ groups: [], pinned: [] }),
    index: { refresh: () => {} },
    rpc: async (method, input, directory) => {
      calls.push([method, input.query, directory])
      if (method === "sessionTextRead")
        return {
          status: "ok",
          messages: [{ messageID: "message-Old", kind: "assistant", text: "**Deploy** it", time: 5 }],
        }
      return answer(input)
    },
  }
  const view = createHistory(app.ctx, data, {})
  app.state.dialog = "switcher"
  view.start()
  const render = () => view.render({ type: "toggle", args: [] })
  return {
    ...app,
    ...view,
    calls,
    render,
    row: (id) => find(render(), "loom-history-" + id),
    selected: () => ["Old", "Recent"].find((id) => find(render(), "loom-history-" + id)?.selected),
    submit: () => find(render(), "loom-history-filter").onSubmit(),
    search: async (text) => {
      view.editor.SetText(text)
      await timers.settle()
    },
  }
}
const both = () => ({ status: "ok", results: [old, recent] })

test("results stay until the next ones arrive, and a click on one still opens it", async () => {
  const view = history(({ query }) => ({ status: "ok", results: query === "deploy" ? [old] : [recent] }))
  await view.search("deploy")
  view.editor.SetText("deployed")
  expect(words(view.render())).not.toContain("Searching")
  const click = view.row("Old").onPress
  await timers.settle()
  expect(view.row("Old")).toBeUndefined()
  expect(view.row("Recent")).toBeDefined()
  click()
  expect(view.state.tabs).toEqual([{ sessionId: "Old", server: "local" }])
})

test("a slow reply never replaces a newer one", async () => {
  const replies = new Map()
  const view = history(({ query }) => new Promise((resolve) => replies.set(query, resolve)))
  await view.search("old")
  await view.search("new")
  replies.get("new")({ status: "ok", results: [recent] })
  await timers.settle()
  replies.get("old")({ status: "ok", results: [old] })
  await timers.settle()
  expect(view.row("Recent")).toBeDefined()
  expect(view.row("Old")).toBeUndefined()
})

test("Enter waits for the results of the latest text, but opens a row chosen with the arrows", async () => {
  const answer = ({ query }) => ({ status: "ok", results: query === "deploy" ? [old, recent] : [recent] })
  const typed = history(answer)
  await typed.search("deploy")
  typed.editor.SetText("deployed")
  typed.submit()
  expect(typed.state.tabs).toEqual([])
  await timers.settle()
  expect(typed.state.tabs).toEqual([{ sessionId: "Recent", server: "local" }])

  const chosen = history(answer)
  await chosen.search("deploy")
  chosen.editor.SetText("deployed")
  chosen.editor.KeyPressed.Fire("ArrowDown")
  chosen.editor.KeyPressed.Fire("ArrowDown")
  chosen.submit()
  expect(chosen.state.tabs).toEqual([{ sessionId: "Old", server: "local" }])
})

test("a session archived elsewhere keeps the highlight and the open preview", async () => {
  let results = [recent, old]
  const view = history(() => ({ status: "ok", results }))
  await view.search("deploy")
  view.editor.KeyPressed.Fire("ArrowDown")
  view.editor.KeyPressed.Fire("ArrowRight")
  await timers.settle()
  expect(view.selected()).toBe("Old")
  results = [old, recent]
  view.emit("session.archived")
  expect(find(view.render(), "loom-history-preview-Old")).toBeDefined()
  await timers.settle()
  expect(view.selected()).toBe("Old")
  expect(find(view.render(), "loom-history-preview-Old")).toBeDefined()
  results = [recent]
  view.emit("session.deleted")
  await timers.settle()
  expect(find(view.render(), "loom-history-preview-Old")).toBeUndefined()
  expect(view.selected()).toBeUndefined()
  view.submit()
  expect(view.state.tabs).toEqual([])
  view.editor.KeyPressed.Fire("ArrowDown")
  expect(view.selected()).toBe("Recent")
})

test("without moving, the highlight goes to the first result when that one is deleted", async () => {
  let results = [recent, old]
  const view = history(() => ({ status: "ok", results }))
  await view.search("deploy")
  results = [old]
  view.emit("session.deleted")
  await timers.settle()
  expect(view.selected()).toBe("Old")
})

test("Enter waits a moment after another first result took its place by itself, but not after a search", async () => {
  let results = [recent, old]
  const view = history(() => ({ status: "ok", results }))
  let now = 1000
  view.ctx.services.System.Now = () => now
  await view.search("deploy")
  results = [old, recent]
  view.emit("session.archived")
  await timers.settle()
  expect(view.selected()).toBe("Old")
  view.submit()
  expect(view.state.tabs).toEqual([])
  results = [recent]
  await view.search("deployed")
  view.submit()
  expect(view.state.tabs).toEqual([{ sessionId: "Recent", server: "local" }])

  results = [recent, old]
  const later = history(() => ({ status: "ok", results }))
  later.ctx.services.System.Now = () => now
  await later.search("deploy")
  results = [old]
  later.emit("session.deleted")
  await timers.settle()
  now += 400
  later.submit()
  expect(later.state.tabs).toEqual([{ sessionId: "Old", server: "local" }])
})

test("the arrows go on from the place of a deleted result, and sorting starts at the top", async () => {
  const third = hit("Third", 5)
  let results = [recent, old, third]
  const view = history(() => ({ status: "ok", results }))
  await view.search("deploy")
  view.editor.KeyPressed.Fire("ArrowDown")
  results = [recent, third]
  view.emit("session.deleted")
  await timers.settle()
  view.editor.KeyPressed.Fire("ArrowDown")
  expect(view.row("Third").selected).toBe(true)
  find(view.render(), "loom-history-sort").onPress()
  expect(view.selected()).toBe("Recent")
})

test("sorting reorders the loaded results without another search", async () => {
  const view = history(both)
  await view.search("deploy")
  const order = () =>
    flatten(view.render()).flatMap(({ args: [props] }) => /^loom-history-(Old|Recent)$/.exec(props?.key)?.[1] || [])
  const asked = view.calls.length
  find(view.render(), "loom-history-sort").onPress()
  expect(order()).toEqual(["Recent", "Old"])
  find(view.render(), "loom-history-relevance").onPress()
  expect(order()).toEqual(["Old", "Recent"])
  expect(view.calls).toHaveLength(asked)
})

test("a preview reads from the project that was searched, not the one being switched to", async () => {
  const view = history(both)
  await view.search("deploy")
  view.editor.KeyPressed.Fire("alt+p")
  view.editor.KeyPressed.Fire("ArrowRight")
  expect(view.calls.at(-1)).toEqual(["sessionTextRead", undefined, undefined])
  await timers.settle()
  view.editor.KeyPressed.Fire("ArrowLeft")
  view.editor.KeyPressed.Fire("ArrowRight")
  expect(view.calls.at(-1)).toEqual(["sessionTextRead", undefined, "/work"])
})

test("returning to History drops results for other text and any preview", async () => {
  const view = history(both)
  await view.search("deploy")
  view.editor.KeyPressed.Fire("ArrowRight")
  view.stop()
  view.start()
  expect(find(view.render(), "loom-history-preview-Old")).toBeUndefined()
  expect(view.row("Old")).toBeDefined()
  view.stop()
  view.editor.SetText("other")
  view.start()
  expect(view.row("Old")).toBeUndefined()
})

test.each([
  ["a lost reply", () => Promise.reject(new Error("offline")), "Could not search history. Check the Loom server."],
  ["a server error", () => ({ status: "error", message: "Index is locked", results: [] }), "Index is locked"],
])("%s offers a retry", async (_, fail, message) => {
  let broken = true
  const view = history((input) => (broken && input.query ? fail() : both()))
  await view.search("deploy")
  expect(words(view.render())).toContain(message)
  view.submit()
  broken = false
  find(view.render(), "loom-history-retry").onPress()
  await timers.settle()
  expect(view.row("Old")).toBeDefined()
  expect(find(view.render(), "loom-history-retry")).toBeUndefined()
  expect(view.state.tabs).toEqual([])
})

test("excerpts and previews read as text, mark the search and say who wrote them", async () => {
  const child = hit("Old", 3, "## Plan\n- Run `deployed` **now**")
  child.matches[0].subagent = true
  const view = history(() => ({ status: "ok", results: [child] }))
  await view.search("deploy")
  const rich = () => flatten(view.render()).flatMap(({ type, args }) => (type === "rich" ? [args[0]] : []))
  expect(words(view.render())).toContain("Agent · Subagent · at 3: Plan\nRun deployed now")
  expect(rich()[0].filter((part) => part.text)).toEqual([{ text: "deploy", weight: "semibold", color: "text-strong" }])
  view.editor.KeyPressed.Fire("ArrowRight")
  await timers.settle()
  expect(words(view.render())).toContain("Agent · Subagent · at 5: Deploy it")
})

test("marks cover word starts only, whatever the search or text holds", () => {
  const { markTerms, plainText } = loadGui("history-preview.js")
  const marked = (text, query) => markTerms(text, query).flatMap((part) => part.text ?? [])
  const joined = (text, query) =>
    markTerms(text, query)
      .map((part) => part.text ?? part)
      .join("")
  expect(marked("redeploy, Deployed (deploy)", "deploy")).toEqual(["Deploy", "deploy"])
  expect(marked("a cat ate A", "a")).toEqual(["a", "A"])
  expect(marked("$1 .* {1} [x](y)", ".* $1 (")).toEqual(["1", "1"])
  expect(marked("🚢deploy Überprüfung 東京都", "deploy über 東京")).toEqual(["deploy", "Über", "東京"])
  expect(marked("anything", "  ")).toEqual([])
  const long = "deploy ".repeat(5000)
  expect(markTerms(long, "deploy").length).toBeLessThan(500)
  for (const [text, query] of [
    [long, "deploy"],
    ["🚢 İstanbul i̇", "i̇stanbul"],
    ["", "deploy"],
  ])
    expect(joined(text, query)).toBe(text)
  expect(plainText("```")).toBe("```")
  expect(plainText("See [docs](https://example.com) for `x`")).toBe("See docs for x")
})

test("Enter during a search opens the first result, and what opening it starts still runs", async () => {
  const reply = Promise.withResolvers()
  const view = history(asDesktop(() => reply.promise))
  const { Tabs } = view.ctx.services
  const open = Tabs.Open
  let followed = 0
  Tabs.Open = (target) => {
    task.delay(0.3, () => followed++)
    return open(target)
  }
  await view.search("deploy")
  view.submit()
  reply.resolve(both())
  await timers.settle()
  expect(view.state.tabs).toHaveLength(1)
  expect(followed).toBe(1)
})

test("a local server that restarts is searched again, whichever server the window uses", async () => {
  let results = [old]
  const view = history(() => ({ status: "ok", results }))
  const { Server, Servers } = view.ctx.services
  Servers.Current = () => "remote"
  await view.search("deploy")
  results = [recent]
  Server.Connected.Fire(true)
  await timers.settle()
  expect(view.row("Recent")).toBeUndefined()
  Server.OnEvent("server.connected").Fire({})
  await timers.settle()
  expect(view.row("Recent")).toBeDefined()
})

/** Picks from the Old session's menu after `change` happened behind it. */
async function pick(choice, change, options = {}) {
  let results = [old, recent]
  const view = history(() => ({ status: "ok", results }))
  const { services } = view.ctx
  Object.assign(services.Composer, options.composer)
  const said = []
  services.Toast.Show = ({ title }) => said.push(title)
  const menu = Promise.withResolvers()
  services.Menu.OpenAsync = () => menu.promise
  await view.search("deploy")
  view.row("Old").onContextMenu({ x: 1, y: 1 })
  await change(view, (next) => (results = next))
  await timers.settle()
  menu.resolve(choice)
  await timers.settle()
  return { said, tabs: view.state.tabs, reads: view.calls.filter(([method]) => method === "sessionTextRead").length }
}
const leave = (view, answer) => {
  answer([recent])
  view.emit("session.archived")
}

test("a session that left the results behind its menu still opens, but has no preview to show", async () => {
  expect((await pick("open", leave)).tabs).toEqual([{ sessionId: "Old", server: "local" }])
  const dropped = await pick("open", (view) => {
    view.state.live = false
    view.ctx.services.Server.OnEvent("server.connected").Fire({})
  })
  expect(dropped.tabs).toHaveLength(1)
  expect(await pick("preview", leave)).toEqual({
    said: ["This session is no longer in the results."],
    tabs: [],
    reads: 0,
  })
  expect((await pick("preview", () => {})).reads).toBe(1)
})

test("a choice for a session deleted behind its menu says so", async () => {
  const remove = (view, answer) => {
    answer([recent])
    view.ctx.services.Server.OnEvent("session.deleted").Fire({ data: { sessionID: "Old" } })
  }
  for (const choice of ["open", "archive"])
    expect(await pick(choice, remove)).toEqual({ said: ["This session was deleted."], tabs: [], reads: 0 })
  expect((await pick(null, remove)).said).toEqual([])
})

test("a reference says so when another session opened behind the menu", async () => {
  const inserted = []
  const composer = { Active: () => true, InsertText: (text) => inserted.push(text), Focus: () => {} }
  const moved = await pick("reference", (view) => (view.state.routed = { id: "Other", serverId: "local" }), {
    composer,
  })
  expect([moved.said, inserted]).toEqual([["The current session changed, so nothing was referenced."], []])
  await pick("reference", leave, { composer })
  expect(inserted).toHaveLength(1)
})

test("a choice made after Sessions closed does nothing, even once it's open again", async () => {
  const close = (view) => {
    view.stop()
    view.state.dialog = undefined
  }
  const reopen = (view) => {
    close(view)
    view.state.dialog = "switcher"
    view.start()
  }
  for (const change of [close, reopen])
    for (const choice of ["open", "preview", "archive"])
      expect(await pick(choice, change)).toEqual({ said: [], tabs: [], reads: 0 })
})
