import { afterEach, expect, jest, test } from "bun:test"
import { createStore, reconcile } from "solid-js/store"
import { createAliases } from "../../../src/aliases"
import { click, context, show, ui as controls } from "./support"

const saved = { id: "fast", name: "Fast", providerID: "home", modelID: "small", variant: "max" }
const model = (id, ...variants) => ({
  ...{ id, providerID: "home", name: id, enabled: true, variants: variants.map((name) => ({ id: name })) },
})
const ui = {
  ...controls,
  Dialog: (props) => (
    <div>
      {props.children}
      {props.footer}
    </div>
  ),
  Select: (props) => <output>{props.options.some(({ value }) => value === props.value) && props.value}</output>,
  SettingsRow: (props) => <div>{props.children}</div>,
  SettingsSection: (props) => <div>{props.children}</div>,
}

let close
afterEach(() => close())

/** The editor for a saved alias, over models that can still be loading. */
function editor(models, alias = saved) {
  // As in the app, a change can update a saved alias in place.
  const [store, setStore] = createStore({ list: [{ ...alias }] })
  const list = () => store.list
  const setList = (next) => setStore("list", reconcile(next))
  const toasts = []
  const location = {
    default: () => ({ directory: "/" }),
    model: { list: () => models, sync: async () => {} },
    provider: { list: () => models && [{ id: "home", name: "Home" }], sync: async () => {} },
    integration: { list: () => [], sync: async () => {} },
  }
  const dialogs = {
    open: (content) => {
      close = show(() => content({ close() {} }))
    },
  }
  const { SettingsSection } = createAliases(
    context({ ui, dialogs, toast: { show: ({ title }) => toasts.push(title) } }),
    {
      ...{ data: () => ({ location }), list, set: setList, recent: () => [] },
    },
  )
  const hide = show(() => <SettingsSection />)
  const edit = document.querySelector('[aria-label="aliases.edit"]')
  hide()
  document.body.append(edit)
  click(edit)
  const press = (text) =>
    click([...document.querySelectorAll("button")].find((node) => node.textContent.includes(text)))
  return {
    list,
    setList,
    toasts,
    press,
    level: () => document.querySelector("output")?.textContent,
    rename(name) {
      const input = document.querySelector('[aria-label="aliases.name"]')
      input.value = name
      input.dispatchEvent(new InputEvent("input", { bubbles: true }))
      press("aliases.save")
    },
  }
}

test("renaming an alias keeps its reasoning level when the model doesn't offer it or isn't loaded", () => {
  for (const [models, variant] of [
    [[model("small", "low", "medium")], "max"],
    [undefined, "max"],
    [[model("large")], "max"],
    [[model("small", "low", "medium")], ""],
  ]) {
    const { list, rename } = editor(models, { ...saved, variant })
    rename("Quick")
    expect(list()).toEqual([{ ...saved, name: "Quick", variant }])
    close()
  }
})

test("the level the alias has is shown, and picking a model again takes one it offers", () => {
  const { list, level, press } = editor([model("small", "low", "medium"), model("large", "high")])
  expect(level()).toBe("max")
  press("small")
  expect(level()).toBe("medium")
  press("large")
  press("aliases.save")
  expect(list()).toEqual([{ ...saved, modelID: "large", variant: "high" }])
})

test("an alias changed or deleted in another window isn't overwritten, and the edit stays", () => {
  for (const elsewhere of [[{ ...saved, modelID: "large" }], []]) {
    const { list, setList, toasts, rename } = editor([model("small", "max"), model("large", "max")])
    setList(elsewhere)
    rename("Quick")
    expect(list()).toEqual(elsewhere)
    expect(toasts).toEqual(["aliases.changed"])
    expect(document.querySelector('[aria-label="aliases.name"]').value).toBe("Quick")
    close()
  }
  const other = { ...saved, id: "other", name: "Other" }
  const { list, setList, rename } = editor([model("small", "max")])
  setList([other, saved])
  rename("Quick")
  expect(list()).toEqual([other, { ...saved, name: "Quick" }])
})

/** A window where an alias is applied to a new session, "new". */
function applying() {
  jest.useFakeTimers()
  const state = { shown: "new", ready: true }
  const models = []
  const toasts = []
  const setModel = ({ modelID }) => state.ready && !!models.push([state.shown, modelID])
  const ctx = context({
    sessions: { current: () => state.shown && { id: state.shown } },
    screen: { current: () => state.shown && { composer: { setModel } } },
    toast: { show: ({ title }) => toasts.push(title) },
  })
  const { apply } = createAliases(ctx, { data: () => undefined, list: () => [saved], set() {}, recent: () => [] })
  close = () => jest.useRealTimers()
  apply(saved, "new")
  return { state, models, toasts, pass: (ms) => jest.advanceTimersByTime(ms) }
}

test("an alias goes only to its own session, also after leaving it and coming back", () => {
  const { state, models, toasts, pass } = applying()
  state.ready = false
  pass(1_000)
  Object.assign(state, { shown: "other", ready: true })
  pass(20_000)
  expect([models, toasts]).toEqual([[], []])
  state.shown = undefined
  pass(5_000)
  state.shown = "new"
  pass(1_000)
  expect(models).toEqual([["new", "small"]])
  pass(90_000)
  expect([models.length, toasts]).toEqual([1, []])
  close()
})

test("an alias that couldn't be applied says so once", () => {
  for (const [change, soon] of [
    [{ ready: false }, 5_500],
    [{ shown: "other" }, 61_000],
  ]) {
    const { state, models, toasts, pass } = applying()
    Object.assign(state, change)
    pass(soon)
    expect([models, toasts]).toEqual([[], ["aliases.failed"]])
    Object.assign(state, { shown: "new", ready: true })
    pass(90_000)
    expect([models, toasts.length]).toEqual([[], 1])
    close()
  }
})
