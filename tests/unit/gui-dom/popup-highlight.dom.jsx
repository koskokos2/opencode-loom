import { afterEach, beforeEach, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createInbox } from "../../../src/gui/dialog/inbox"
import { createPalette } from "../../../src/gui/dialog/palette"
import { createPopup } from "../../../src/gui/dialog/popup"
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

const frame = () => new Promise((resolve) => setTimeout(resolve, 60))
const ui = {
  ...controls,
  Dialog: (props) => <div role="dialog">{props.children}</div>,
  Loader: () => <i />,
}
const rows = () => [...document.querySelectorAll(".wts-list .wts-row")]
const rowOf = (text) => rows().find((row) => row.textContent.includes(text))
const picked = () => document.querySelector("[data-wts-highlight]")?.textContent
const key = (name) =>
  document
    .querySelector(".wts-search input")
    .dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }))
const pointer = (type, element, at = 1) =>
  element.dispatchEvent(
    new (type === "pointermove" ? PointerEvent : MouseEvent)(type, {
      ...{ bubbles: true, cancelable: true, composed: true, detail: 1, clientX: at, clientY: at },
    }),
  )

let opened, menus, done
beforeEach(() => {
  opened = []
  menus = []
})
afterEach(() => done())

/** The pop-up on one tab, with three folders, three pull requests to review and three notices. */
async function popup(tab) {
  let close = () => {}
  const names = (list) => list.map((name) => ({ name }))
  const [folders, setFolders] = createSignal(["/a", "/b", "/c"])
  const [states, setStates] = createSignal({})
  const [prs, setPrs] = createSignal(names(["one", "two", "three"]))
  const [notices, setNotices] = createSignal(names(["first", "second", "third"]))
  const [segment, setSegment] = createSignal("requested")
  const [query, setQuery] = createSignal("")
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
      ...{ dialogQuery: query, setDialogQuery: setQuery, visibleTabs: () => ["all", "active", "prs"] },
      ...{
        dialogTab: () => tab,
        dialogSelection: () => ({ tab }),
        gitDirectories: () => [],
        prSegments: () => ["mine"],
      },
      ...{ tabQuery: () => [query, setQuery], SearchContext: { Provider: (props) => props.children } },
      Tree: (props) => (
        <>
          <div class="wts-search">
            <input value={query()} onInput={(event) => setQuery(event.target.value)} />
          </div>
          <props.Results />
        </>
      ),
    }
    createPopup(() => new Proxy(known, { get: (all, name) => all[name] ?? (() => undefined) })).openDialog()
  })
  done = () => close()
  await frame()
  return { setFolders, setStates, setPrs: (list) => setPrs(names(list)), setNotices: (list) => setNotices(names(list)) }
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
  expect(opened).toEqual(["first"])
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
  pointer("pointermove", rowOf("first"))
  setNotices(["second", "first", "third"])
  await new Promise((resolve) => setTimeout(resolve, 450))
  pointer("click", rowOf("second"))
  expect(opened).toEqual(["second"])
})
