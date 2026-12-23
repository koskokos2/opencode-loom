import { afterEach, beforeEach, expect, test } from "bun:test"
import { createRoot, createSignal, Show } from "solid-js"
import { createInbox } from "../../../src/gui/dialog/inbox"
import { createMessageResults } from "../../../src/gui/dialog/message-results"
import { createPalette } from "../../../src/gui/dialog/palette"
import { createPopup } from "../../../src/gui/dialog/popup"
import { createPrStep } from "../../../src/gui/dialog/pr-step"
import { createRowHighlight } from "../../../src/gui/dialog/row-highlight"
import { createPrList } from "../../../src/gui/prs/pr-list"
import { context, show, ui as controls } from "./support"

// The page has no layout, so every row counts as shown.
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return this.parentNode
  },
})
HTMLElement.prototype.scrollIntoView = () => {}
/** What lies under the pointer, asked anew each time. */
let under = () => null
document.elementFromPoint = () => under()

const frame = () => new Promise((resolve) => setTimeout(resolve, 60))
const ui = {
  ...controls,
  Dialog: (props) => <div role="dialog">{props.children}</div>,
  Loader: () => <i />,
}
const rows = () => [...document.querySelectorAll(".wts-list .wts-row")]
const rowOf = (text) => rows().find((row) => row.textContent.includes(text))
const picked = () => document.querySelector("[data-wts-highlight]")?.textContent
const key = (name, held) =>
  document
    .querySelector(".wts-search input")
    .dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...held }))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const pointer = (type, element, at = 1) =>
  element.dispatchEvent(
    new (type === "pointermove" ? PointerEvent : MouseEvent)(type, {
      ...{ bubbles: true, cancelable: true, composed: true, detail: 1, clientX: at, clientY: at },
    }),
  )

let opened, menus, done
beforeEach(() => {
  under = () => null
  opened = []
  menus = []
})
afterEach(() => done())

/** The pop-up on one tab, with three folders, three pull requests to review and three notices. */
async function popup(tab, { sessions, parts } = {}) {
  let close = () => {}
  const names = (list) => list.map((name) => ({ name }))
  const [folders, setFolders] = createSignal(["/a", "/b", "/c"])
  const [states, setStates] = createSignal({})
  const [prs, setPrs] = createSignal(names(["one", "two", "three"]))
  const [notices, setNotices] = createSignal(names(["first", "second", "third"]))
  const [segment, setSegment] = createSignal("requested")
  const [query, setQuery] = createSignal("")
  const [messages, setMessages] = createSignal(false)
  const [scope, setScope] = createSignal("all")
  const pull = (name, number) => ({
    ...{ repo: "o/r", number, title: name, branch: name, url: name, updated: 0, state: "open", draft: false },
  })
  const numbers = { one: 1, two: 2, three: 3, mine: 4 }
  const listed = () => ({
    status: "ok",
    repos: ["o/r"],
    prs: [pull("mine", 4)],
    requested: prs().map(({ name }) => pull(name, numbers[name])),
  })
  const ctx = context({
    ui,
    plural: (name, count) => `${name} ${count}`,
    sessions: { current: () => undefined },
    system: { openExternal: (url) => opened.push(url) },
    add() {},
    dialogs: {
      open(content) {
        close = show(() => content({ close: () => close() }))
        return { close: () => close() }
      },
    },
  })
  const stores = {
    folders: { value: { hidden: [] } },
    sprintPrs: { value: { shown: false } },
    snoozed: { ready: () => true, value: { list: [] }, set() {} },
    popupTab: { value: { open: "last" } },
    popupLast: { value: { tab } },
    popupHints: { value: { uses: 9 }, set() {} },
  }
  const nothing = {
    ...{ ctx, ui, stores, gitDirectories: folders, gitStates: states, labelNow: () => 0, server: () => undefined },
    currentDialog: () => ({ close() {} }),
    openMenu: (event, items) => menus.push([event.currentTarget.textContent, items]),
  }
  createRoot(() => {
    const inbox = createInbox({
      ...nothing,
      ...{ activeQuery: query, setActiveQuery: setQuery, gitFailures: () => [], allActiveSessions: () => [] },
      ...{ prs: () => ({ status: "ok", prs: [], requested: [] }), branchPr: () => undefined },
      collisions: () =>
        notices().map(({ name }) => ({
          ...{ key: name, version: "", title: name, detail: "", group: "ready", open: () => opened.push(name) },
        })),
    })
    const Palette = createPalette({
      ...nothing,
      ...{ dialogQuery: query, projects: () => [], prs: () => undefined, sessionsById: () => new Map(), inbox },
      ...{ branchPr: () => undefined, folderMenu: () => ["entry"], prSegments: () => [] },
      showChanges: ({ directory }) => opened.push(directory),
    })
    const PrList = createPrList({
      ...nothing,
      ...{ prs: listed, prQuery: query, setPrQuery: setQuery, prView: segment, setPrFilter: setSegment },
      ...{ prSegments: () => ["mine", "requested"], prsLoadedAt: () => 0, prsLoading: () => false },
      ...{ prsRefreshError: () => undefined, sprintTickets: () => [], sprint: () => undefined },
      ...{ watchPrLists() {}, pastedLink: () => undefined, RefreshButton: () => null, PrUpdated: () => null },
      ...{ ReviewPrMark: () => null, PrMark: () => null, listedBranchPr: (pr) => ({ pr }), prSummary: () => "" },
      openPr: (pr) => opened.push(pr.title),
      openRequestedPr: (pr) => opened.push(pr.title),
    })
    const known = {
      ...{ ctx, ui, stores, inbox, Palette, PrList, prView: segment, setPrFilter: setSegment },
      ...{ dialogQuery: query, setDialogQuery: setQuery, visibleTabs: () => ["all", "active", "prs", "messages"] },
      ...{
        dialogTab: () => tab,
        dialogSelection: () => ({ tab }),
        gitDirectories: () => [],
        prSegments: () => ["mine", "requested"],
      },
      ...{ makeSearch: () => ({ messages }), messageScope: scope },
      ...{ tabQuery: () => [query, setQuery], SearchContext: { Provider: (props) => props.children } },
      Tree: (props) => (
        <>
          <div class="wts-search">
            <input value={query()} onInput={(event) => setQuery(event.target.value)} />
          </div>
          <Show when={sessions && !query()} fallback={<props.Results />}>
            <div class="wts-list">
              {sessions.map((name) => (
                <button class="wts-row wts-session-row" data-wts-key={name} onClick={() => opened.push(name)}>
                  {name}
                </button>
              ))}
            </div>
          </Show>
        </>
      ),
      ...parts?.({ ...nothing, query, setQuery, scope }),
    }
    createPopup(() => new Proxy(known, { get: (all, name) => all[name] ?? (() => undefined) })).openDialog()
  })
  done = () => close()
  await frame()
  return {
    ...{ setFolders, setStates, setQuery, setMessages, setScope },
    setPrs: (list) => setPrs(names(list)),
    setNotices: (list) => setNotices(names(list)),
  }
}

test("a picked folder in search survives a git check and Enter opens it", async () => {
  const { setStates } = await popup("all")
  key("ArrowDown")
  key("ArrowDown")
  expect(picked()).toBe("c")
  setStates({ "/a": { directory: "/a", changes: 1 } })
  key("Enter")
  expect(opened).toEqual(["/c"])
})

test("the pick follows its item when the Inbox and Review requested reorder", async () => {
  const inbox = await popup("active")
  key("ArrowDown")
  inbox.setNotices(["third", "second", "first"])
  await frame()
  expect(picked()).toContain("second")
  key("Enter")
  expect(opened).toEqual(["second"])
  done()

  const list = await popup("prs")
  key("ArrowDown")
  list.setPrs(["two", "three", "one"])
  await frame()
  expect(picked()).toContain("two")
  key("Enter")
  expect(opened).toEqual(["second", "two"])
})

test("Enter opens nothing once the picked item is gone, until another row is picked or it returns", async () => {
  const { setNotices } = await popup("active")
  key("ArrowDown")
  setNotices(["first", "third"])
  key("Enter")
  await frame()
  key("Enter")
  expect(opened).toEqual([])
  expect(picked()).toBeUndefined()
  setNotices(["first", "second", "third"])
  await frame()
  expect(picked()).toContain("second")
  setNotices(["first", "third"])
  await frame()
  key("ArrowDown")
  key("Enter")
  expect(opened).toEqual(["third"])
})

test("the arrows go on from the place of a picked row that's gone", async () => {
  const { setNotices } = await popup("active")
  key("ArrowDown")
  setNotices(["first", "third"])
  await frame()
  key("ArrowUp")
  expect(picked()).toContain("first")
  setNotices(["first", "second", "third"])
  await frame()
  key("End")
  setNotices(["first", "second"])
  await frame()
  key("ArrowDown")
  expect(picked()).toContain("first")
})

test.each([
  ["Esc", () => key("Escape")],
  ["the clear button", ({ setQuery }) => setQuery("")],
])("%s goes back to the first row after another was picked", async (_, clear) => {
  const view = await popup("all", { sessions: ["one", "two"] })
  expect(picked()).toBe("one")
  view.setQuery("a")
  await frame()
  key("ArrowDown")
  clear(view)
  await frame()
  expect(picked()).toBe("one")
  key("Enter")
  expect(opened).toEqual(["one"])
})

test("switching to messages, another project or a pasted link picks the first row again", async () => {
  const view = await popup("all")
  for (const change of [() => view.setMessages(true), () => view.setScope("app"), () => view.setQuery("/")]) {
    key("ArrowDown")
    expect(picked()).toBe("b")
    change()
    await frame()
    expect(picked()).not.toBe("b")
    expect(picked()).toBeDefined()
  }
})

test("Enter waits a moment when the first row replaced another by itself, but not after typing", async () => {
  const { setNotices, setQuery } = await popup("active")
  setNotices(["second", "third"])
  await frame()
  expect(picked()).toContain("second")
  key("Enter")
  expect(opened).toEqual([])
  setQuery("third")
  key("Enter")
  expect(opened).toEqual(["third"])
  setQuery("")
  await frame()
  setNotices(["third"])
  await wait(480)
  key("Enter")
  expect(opened).toEqual(["third", "third"])
})

test("Enter opens the first answer to the person's own search at once", async () => {
  done = () => {}
  const list = (busy, ...names) =>
    `<div class="wts-list" aria-busy="${busy}">${names.map((name) => `<button class="wts-row" data-wts-key="${name}"></button>`).join("")}</div>`
  document.body.innerHTML = `<main>${list(true, "old")}</main>`
  const root = document.querySelector("main")
  const row = createRowHighlight(
    () => root,
    () => {},
  )
  row.restart()
  await frame()
  root.innerHTML = list(false, "new")
  row.listChanged()
  await frame()
  expect([row.current().dataset.wtsKey, row.unseen()]).toEqual(["new", false])
  root.innerHTML = list(false, "newer")
  row.listChanged()
  await frame()
  expect([row.current().dataset.wtsKey, row.unseen()]).toEqual(["newer", true])
})

test("typing moves the highlight to the first match, also when it arrives later", async () => {
  const { setNotices } = await popup("active")
  key("ArrowDown")
  key("ArrowDown")
  const input = document.querySelector(".wts-search input")
  input.value = "s"
  input.dispatchEvent(new InputEvent("input", { bubbles: true }))
  await frame()
  expect(picked()).toContain("first")
  setNotices(["second", "first"])
  await frame()
  expect(picked()).toContain("second")
})

test("another list in the same tab starts on its first row", async () => {
  await popup("prs")
  pointer("pointermove", rowOf("two"))
  expect(picked()).toContain("two")
  pointer("click", document.querySelector('[role="radio"]'))
  await frame()
  expect(picked()).toContain("mine")
})

test("a click or right-click lands on the item that was under the pointer or on none", async () => {
  const { setFolders } = await popup("all")
  under = () => rows()[0]
  pointer("pointermove", rowOf("a"), 5)
  setFolders(["/b", "/a", "/c"])
  await frame()
  pointer("contextmenu", rowOf("b"), 5)
  pointer("click", rowOf("b"), 5)
  expect([menus, opened]).toEqual([[], []])
  pointer("pointermove", rowOf("b"), 6)
  pointer("contextmenu", rowOf("b"), 6)
  pointer("click", rowOf("b"), 6)
  expect(menus.map(([title]) => title)).toEqual(["b"])
  expect(opened).toEqual(["/b"])
})

test("a click counts again a moment after the rows changed", async () => {
  const { setNotices } = await popup("active")
  under = () => rows()[0]
  pointer("pointermove", rowOf("first"))
  setNotices(["second", "first", "third"])
  await wait(450)
  pointer("click", rowOf("second"))
  expect(opened).toEqual(["second"])
})

test("a click after scrolling counts, whatever else changes in the list", async () => {
  const { setNotices } = await popup("active")
  under = () => rows()[0]
  pointer("pointermove", rowOf("first"))
  under = () => rows()[1]
  document.querySelector(".wts-list").dispatchEvent(new Event("scroll"))
  setNotices(["first", "second", "fourth"])
  await frame()
  pointer("click", rowOf("second"))
  expect(opened).toEqual(["second"])
})

const field = (query, setQuery) => (
  <div class="wts-search">
    <input value={query()} onInput={(event) => setQuery(event.target.value)} />
  </div>
)
/** Searches answered by the test: a text's rows, or a failure without any. */
function searches() {
  const asked = new Map()
  const sent = async (text) => {
    while (!asked.has(text)) await wait(10)
  }
  return {
    sent,
    ask: (text) => new Promise((resolve) => asked.set(text, resolve)),
    async answer(text, toReply, ...names) {
      await sent(text)
      asked.get(text)(toReply(names))
      await frame()
    },
  }
}
const historyReply = (names) => ({
  status: names.length ? "ok" : "error",
  results: names.map((name) => ({
    ...{ sessionID: name, title: name, directory: "/a", updated: 0, archived: false, fork: false },
    matches: [{ kind: "assistant", text: name }],
  })),
})
const reviewReply = (names) => ({
  status: names.length ? "ok" : "error",
  items: names.map((name, number) => ({
    ...{ repo: "o/r", number, title: name, url: name, author: "me", updated: 0 },
    state: name.startsWith("merged") ? "merged" : "open",
  })),
})
const delayed = {
  History: {
    ...{ tab: "messages", reply: historyReply },
    parts:
      (ask) =>
      ({ query, setQuery, scope, ...shared }) => {
        const rpc = { sessionTextSearch: ({ query: text }) => ask(text) }
        const Results = createMessageResults({
          ...{ ...shared, messageCache: new Map(), messageScope: scope, messageSort: () => "best" },
          ...{ server: () => ({ client: { rpc: () => rpc }, data: { on: () => () => {} } }) },
          ...{ activeID: () => undefined, menu: () => undefined, projects: () => [], sidebarProjects: () => [] },
          ...{ markTerms: (value) => value, plainText: (value) => value, ClearSearch: () => null },
          EmptyState: (props) => <p class="wts-empty-message">{props.children}</p>,
          openSession: (id) => opened.push(id),
        })
        const MessageSearch = () => (
          <>
            {field(query, setQuery)}
            <Results query={query} set={setQuery} />
          </>
        )
        return { MessageSearch }
      },
  },
  "Review a pull request": {
    ...{ tab: "all", reply: reviewReply },
    parts: (ask) => (shared) => {
      const [held, setNoCheckoutKey] = createSignal(false)
      const step = {
        folder: "a",
        search: ask,
        resolve: ({ pr, noCheckout }) => opened.push(pr.title, ...(noCheckout ? ["no checkout"] : [])),
      }
      const PrStep = createPrStep({
        ...{
          ...shared,
          gitRpc: () => undefined,
          noCheckoutKey: held,
          wantsNoCheckout: (event) => !!event && (event.altKey || event.shiftKey),
        },
        ...{ ClearSearch: () => null, NoCheckoutToggle: () => null, PrUpdated: () => null, ReviewPrMark: () => null },
        ...{ setPrStep() {}, backFromPrStep() {} },
        ui: {
          ...{ ...ui, IconButton: () => null },
          TextInput: (props) => <input value={props.value} onInput={(event) => props.onInput(event.target.value)} />,
        },
        EmptyState: (props) => <p class="wts-empty-message">{props.children}</p>,
      })
      return { PrStep, prStep: () => step, setNoCheckoutKey }
    },
  },
}
const type = (text) => {
  const input = document.querySelector(".wts-search input")
  input.value = text
  input.dispatchEvent(new InputEvent("input", { bubbles: true }))
}

for (const [name, { tab, reply, parts }] of Object.entries(delayed)) {
  /** The list showing the answer to one search, with the next one typed but not answered. */
  const searchAgain = async () => {
    const { ask, answer, sent } = searches()
    await popup(tab, { parts: parts(ask) })
    type("old")
    await answer("old", reply, "stale", "older")
    type("new")
    return Object.assign((...names) => answer("new", reply, ...names), { sent: () => sent("new") })
  }

  test(`${name}: Enter before the answer opens the first new row, never one of the last search`, async () => {
    const answer = await searchAgain()
    expect(rows()[0].textContent).toContain("stale")
    key("Enter")
    await frame()
    expect(opened).toEqual([])
    await answer("merged or fresh", "fresh")
    expect(opened).toEqual([name === "History" ? "merged or fresh" : "fresh"])
  })

  test(`${name}: Enter waits for the answer to a first search too`, async () => {
    const { ask, answer } = searches()
    await popup(tab, { parts: parts(ask) })
    type("new")
    key("Enter")
    await answer("new", reply, "fresh")
    expect(opened).toEqual(["fresh"])
  })

  test.each([
    ["typing", () => type("newer")],
    ["an arrow", () => key("ArrowDown")],
    ["the pointer", () => pointer("pointermove", rows()[1])],
    ["a click elsewhere", () => pointer("click", document.querySelector(".wts-search"))],
    ["closing", () => done()],
  ])(`${name}: %s drops the waiting Enter`, async (_, leave) => {
    const answer = await searchAgain()
    key("Enter")
    await answer.sent()
    leave()
    await answer("fresh")
    expect(opened).toEqual([])
  })

  test(`${name}: a failed search drops the waiting Enter, and a row picked meanwhile opens at once`, async () => {
    const answer = await searchAgain()
    key("ArrowDown")
    key("Enter")
    expect(opened).toEqual(["older"])
    key("ArrowUp")
    type("new ")
    type("new")
    key("Enter")
    await answer()
    expect(opened).toEqual(["older"])
  })
}

test.each([
  ["Shift", { shiftKey: true }],
  ["Alt", { altKey: true }],
])("a waiting Enter opens without checkout when %s was held, also once it's released", async (name, held) => {
  const { reply, parts } = delayed["Review a pull request"]
  const { ask, answer } = searches()
  await popup("all", { parts: parts(ask) })
  type("new")
  key(name, held)
  key("Enter", held)
  document.dispatchEvent(new KeyboardEvent("keyup", { key: name }))
  // Enter is still down, and repeats without the modifier.
  key("Enter", { repeat: true })
  await answer("new", reply, "fresh")
  expect(opened).toEqual(["fresh", "no checkout"])
})

test("a waiting plain Enter checks out, and a later one replaces it", async () => {
  const { reply, parts } = delayed["Review a pull request"]
  const { ask, answer } = searches()
  await popup("all", { parts: parts(ask) })
  type("new")
  key("Enter", { shiftKey: true })
  key("Enter")
  await answer("new", reply, "fresh")
  expect(opened).toEqual(["fresh"])
})
