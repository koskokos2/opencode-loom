import { expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createInbox } from "../../../src/gui/dialog/inbox"
import { createMessageResults } from "../../../src/gui/dialog/message-results"
import { createMessageSearch } from "../../../src/gui/dialog/message-search"
import { createPalette } from "../../../src/gui/dialog/palette"
import { click, context, show, ui as controls } from "./support"

const ui = {
  ...controls,
  Loader: () => <i />,
  Button: (props) => (
    <button data-button aria-busy={!!props.busy} onClick={() => props.onClick()}>
      {props.children}
    </button>
  ),
}
const ctx = context({
  ui,
  plural: (key, count) => `${key} ${count}`,
  sessions: { current: () => undefined },
  screen: { current: () => undefined },
  add() {},
})
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const text = () => document.body.textContent
const retry = () => document.querySelector("[data-button]")
const busy = () => retry().getAttribute("aria-busy") === "true"

const row = (sessionID, directory = "/work") => ({
  ...{ sessionID, title: `Title ${sessionID}`, directory, updated: 0, archived: false, fork: false },
  matches: [{ kind: "assistant", text: `cache in ${sessionID}` }],
})
const found = (...results) => ({ status: "ok", results })
const failed = { status: "error", message: "Index busy", results: [] }

/** A server whose history searches are answered one at a time, by the test. */
function fakeServer() {
  const events = new Map()
  const searches = []
  const on = (type, run) => {
    events.set(type, (events.get(type) ?? new Set()).add(run))
    return () => events.get(type).delete(run)
  }
  const sessionTextSearch = () => new Promise((done) => searches.push(done))
  const ref = { client: { rpc: () => ({ sessionTextSearch }) }, data: { on } }
  return {
    server: () => ref,
    searches,
    deleted: (sessionID) => events.get("session.deleted")?.forEach((run) => run({ data: { sessionID } })),
    async answer(value) {
      for (let i = 0; i < 100 && !searches.length; i++) await pause(10)
      searches.shift()(value)
      await pause()
    },
  }
}

/** The History tab, which can be closed and opened again. */
function history() {
  const fake = fakeServer()
  const [query, setQuery] = createSignal("cache")
  const Results = createRoot(() =>
    createMessageResults({
      ...{ ctx, ui, server: fake.server, messageCache: new Map() },
      ...{ activeID: () => undefined, menu: () => undefined, labelNow: () => 0, projects: () => [] },
      ...{ messageScope: () => "all", messageSort: () => "best", sidebarProjects: () => [] },
      ...{ markTerms: (value) => value, plainText: (value) => value, ClearSearch: () => null },
      EmptyState: (props) => (
        <p>
          {props.children}
          {props.actions}
        </p>
      ),
    }),
  )
  const open = () => show(() => <Results query={query} set={setQuery} />)
  return { ...fake, open, setQuery }
}
const sessions = () => [...document.querySelectorAll("[data-result]")].map((node) => node.dataset.result)

test("a deleted session leaves History at once, also from an answer already on its way", async () => {
  const { open, answer, deleted } = history()
  const close = open()
  await answer(found(row("a"), row("b")))
  expect(sessions()).toEqual(["a", "b"])
  deleted("a")
  expect(sessions()).toEqual(["b"])
  expect(text()).toContain("messages.count 1")
  close()

  const closeAgain = open()
  expect(sessions()).toEqual(["b"])
  deleted("b")
  await answer(found(row("a"), row("b"), row("c")))
  expect(sessions()).toEqual(["c"])
  closeAgain()
})

test("a session deleted while History is closed isn't shown when it opens again", async () => {
  const { open, answer, deleted } = history()
  const close = open()
  await answer(found(row("a"), row("b")))
  close()
  deleted("a")
  const closeAgain = open()
  expect(sessions()).toEqual(["b"])
  closeAgain()
})

test("Retry in History is busy until the answer, also when it fails again", async () => {
  const { open, answer, searches } = history()
  const close = open()
  await answer(failed)
  for (const value of [failed, found(row("a"))]) {
    expect(busy()).toBe(false)
    click(retry())
    expect(searches).toHaveLength(1)
    expect(text()).toContain("Index busy")
    expect(busy()).toBe(true)
    await answer(value)
  }
  expect(retry()).toBeNull()
  expect(sessions()).toEqual(["a"])
  close()
})

test("typing during a retry drops its answer and leaves no button busy", async () => {
  const { open, answer, searches, setQuery } = history()
  const close = open()
  await answer(failed)
  click(retry())
  setQuery("other")
  while (searches.length < 2) await pause(10)
  await answer(found(row("late")))
  expect(sessions()).toEqual([])
  await answer(failed)
  expect(busy()).toBe(false)
  close()
})

test("search leaves out history from hidden folders, before it takes the first six", async () => {
  const { server, answer } = fakeServer()
  const [hidden, setHidden] = createSignal(["/secret"])
  const folders = {
    value: {
      get hidden() {
        return hidden()
      },
    },
  }
  const Palette = createPalette({
    ...{ ctx, server, dialogQuery: () => "cache", projects: () => [], prs: () => undefined },
    ...{ gitDirectories: () => [], gitStates: () => ({}), sessionsById: () => new Map(), prSegments: () => [] },
    stores: { folders, sprintPrs: { value: { shown: false } } },
  })
  const close = show(() => <Palette />)
  await answer(found(...Array.from({ length: 6 }, (_, i) => row(`secret${i}`, "/secret")), row("open")))
  expect(text()).toContain("Title open")
  expect(text()).not.toContain("secret")
  setHidden(["/secret", "/work"])
  expect(text()).not.toContain("Title open")
  close()
})

test("Retry in the Inbox is busy during its own read and one already running", async () => {
  const [prsLoading, setPrsLoading] = createSignal(false)
  const reply = Promise.withResolvers()
  const { List } = createRoot(() =>
    createInbox({
      ...{ ctx, labelNow: () => 0, activeQuery: () => "", collisions: () => [], gitFailures: () => [] },
      ...{ gitDirectories: () => [], gitStates: () => ({}), allActiveSessions: () => [], server: () => undefined },
      ...{ prs: () => ({ status: "ok", prs: [], requested: [] }), prsRefreshError: () => "HTTP 502" },
      loads: { prsLoading },
      stores: { snoozed: { ready: () => true, value: { list: [] }, set() {} } },
    }),
  )
  const close = show(() => <List onTab={() => {}} loadPrs={() => reply.promise} prsComing={() => true} />)
  expect(busy()).toBe(false)
  setPrsLoading(true)
  expect(busy()).toBe(true)
  setPrsLoading(false)
  click(retry())
  expect(busy()).toBe(true)
  reply.resolve()
  await pause()
  expect(busy()).toBe(false)
  close()
})

test("a session that can't be unarchived from History says so", async () => {
  const { server, answer } = fakeServer()
  const menus = []
  const toasts = []
  const Results = createRoot(() =>
    createMessageResults({
      ...{ ctx: { ...ctx, toast: { show: ({ title }) => toasts.push(title) } }, ui, server, messageCache: new Map() },
      ...{ activeID: () => undefined, menu: () => undefined, labelNow: () => 0, projects: () => [] },
      ...{ messageScope: () => "all", messageSort: () => "best", sidebarProjects: () => [] },
      ...{ markTerms: (value) => value, plainText: (value) => value, sessionsById: () => new Map() },
      EmptyState: (props) => <p>{props.children}</p>,
      openMenu: (_, items) => menus.push(items),
      setArchived: () => Promise.reject(new Error("Disconnected")),
    }),
  )
  const close = show(() => <Results query={() => "cache"} set={() => {}} />)
  await answer(found({ ...row("a"), archived: true }))
  document.querySelector(".wts-text-row").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))
  menus[0].find(({ label }) => label === "messages.unarchive").run()
  await pause()
  expect(toasts).toEqual(["unarchive.failed"])
  close()
})

test("the model picker doesn't open over a session shown since", async () => {
  const state = { shown: "new", ready: false }
  const opened = []
  const run = () => state.ready && !!opened.push(state.shown)
  const { openModelPicker } = createRoot(() =>
    createMessageSearch({
      ctx: { ...ctx, sessions: { current: () => ({ id: state.shown }) }, commands: { run } },
      ...{ ui, server: () => undefined, sessions: () => [], gitDirectories: () => [], newQuery: () => "" },
      ...{ activeQuery: () => "", stores: { popupTabVisibility: { value: { hidden: [] } } } },
      whenRouted: (_, start) => start(),
    }),
  )
  openModelPicker("new")
  await pause(150)
  Object.assign(state, { shown: "other", ready: true })
  await pause(250)
  expect(opened).toEqual([])
  state.shown = "new"
  openModelPicker("new")
  await pause(150)
  expect(opened).toEqual(["new"])
})
