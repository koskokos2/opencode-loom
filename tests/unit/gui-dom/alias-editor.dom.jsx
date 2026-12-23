import { afterEach, expect, test } from "bun:test"
import { createSignal } from "solid-js"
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
  const [list, setList] = createSignal([alias])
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
  const { SettingsSection } = createAliases(context({ ui, dialogs }), {
    ...{ data: () => ({ location }), list, set: setList, recent: () => [] },
  })
  const hide = show(() => <SettingsSection />)
  const edit = document.querySelector('[aria-label="aliases.edit"]')
  hide()
  document.body.append(edit)
  click(edit)
  const press = (text) =>
    click([...document.querySelectorAll("button")].find((node) => node.textContent.includes(text)))
  return {
    list,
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
