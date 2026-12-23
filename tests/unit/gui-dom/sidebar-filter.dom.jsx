import { expect, test } from "bun:test"
import { createSidebarFilter } from "../../../src/gui/sidebar/sidebar-filter"
import { click, context, show } from "./support"

function open(options) {
  const calls = []
  const store = (name) => ({
    value: { changes: false, ahead: false },
    set: (value) => calls.push([name, value]),
    update: (change) => change({}) ?? calls.push([name]),
  })
  const SidebarFilter = createSidebarFilter({
    ctx: context(),
    ui: context().ui,
    FILTER_MENU_WIDTH: 224,
    flatOf: () => [],
    groupsFor: () => [],
    hideIdle: () => false,
    hideIdleFolders: () => false,
    idleAfterDays: () => 0,
    idleFolder: () => false,
    idleFoldersHint: () => "",
    idleSession: () => false,
    resetSidebarFilter: () => calls.push(["reset"]),
    sessions: () => [],
    sidebarFiltered: () => true,
    stores: {
      idleSessions: store("idle"),
      idleAfter: store("after"),
      idleFolders: store("folders"),
      idleFolderIgnore: store("ignore"),
    },
  })
  const dispose = show(() => <SidebarFilter />)
  const button = document.querySelector('[aria-label="filter.title"]')
  click(button, options)
  return { button, calls, dispose, menu: () => document.querySelector('[role="menu"]') }
}
const escape = () =>
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))

test("the filter opened from the keyboard takes focus, and gives it back on Escape", () => {
  const { button, menu, dispose } = open({ keyboard: true })
  expect(document.activeElement.getAttribute("role")).toBe("menuitemcheckbox")
  expect(menu().contains(document.activeElement)).toBe(true)
  escape()
  expect(!!menu()).toBe(false)
  expect(document.activeElement === button).toBe(true)
  dispose()
})

test("a choice from the keyboard takes effect and returns to the button", () => {
  for (const [selector, change] of [
    ['[role="menuitemcheckbox"]', "idle"],
    ['[role="radio"]', "after"],
    [".wcp-filter-reset", "reset"],
  ]) {
    const { button, menu, calls, dispose } = open({ keyboard: true })
    click(menu().querySelector(selector), { keyboard: true })
    expect(calls[0][0]).toBe(change)
    expect(!!menu()).toBe(false)
    expect(document.activeElement === button).toBe(true)
    dispose()
  }
})

test("with the mouse, focus stays on the button and choices leave the menu open", () => {
  const { button, menu, calls, dispose } = open()
  expect(document.activeElement === button).toBe(true)
  click(menu().querySelector('[role="menuitemcheckbox"]'))
  expect(calls).toHaveLength(1)
  expect(!!menu()).toBe(true)
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
  expect(!!menu()).toBe(false)
  expect(document.activeElement === button).toBe(false)
  dispose()
})
