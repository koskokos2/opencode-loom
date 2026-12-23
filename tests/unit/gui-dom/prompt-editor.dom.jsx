import { afterEach, expect, test } from "bun:test"
import { createStore } from "solid-js/store"
import { createPromptEditor } from "../../../src/gui/settings/prompt-editor"
import { createPromptSettings } from "../../../src/gui/settings/prompt-settings"
import { click, context, show, ui as controls } from "./support"

const key = "changes.explainPrompt"
const ui = {
  ...controls,
  Dialog: (props) => (
    <div>
      {props.children}
      {props.footer}
    </div>
  ),
}

let hide = () => {}
afterEach(() => hide())

/** Settings in one window, over saved prompts that another window can change with `elsewhere`. */
function prompts() {
  const [value, setValue] = createStore({ list: [] })
  const toasts = []
  const update = (mutate) => {
    const draft = structuredClone(JSON.parse(JSON.stringify(value)))
    mutate(draft)
    setValue(draft)
  }
  const ctx = context({
    ui,
    toast: { show: ({ title }) => toasts.push(title) },
    dialogs: { open: (content) => (hide = show(() => content({ close: () => hide() }))) },
  })
  const settings = createPromptSettings({ ctx, stores: { prompts: { value, update } } })
  const { editPrompt, resetPrompt } = createPromptEditor({ ...settings, ctx, ui })
  const input = () => document.querySelector("textarea")
  return {
    toasts,
    input,
    open: () => editPrompt(key),
    leave: () => hide(),
    reset: () => resetPrompt(key),
    saved: () => settings.customPrompt(key),
    elsewhere: (text) => settings.setPrompt(key, text),
    type(text) {
      input().value = text
      input().dispatchEvent(new InputEvent("input", { bubbles: true }))
    },
    press: (label) => click([...document.querySelectorAll("button")].find((node) => node.textContent === label)),
  }
}

test("a prompt changed in another window isn't overwritten, and the text stays until Cancel", () => {
  const { open, type, press, elsewhere, leave, saved, toasts, input } = prompts()
  open()
  type("Mine")
  elsewhere("Theirs")
  press("prompts.save")
  expect([saved(), toasts, input().value]).toEqual(["Theirs", ["prompts.changed"], "Mine"])
  // Leaving with Escape and coming back doesn't turn it into an edit of the new version.
  leave()
  open()
  expect(input().value).toBe("Mine")
  press("prompts.save")
  expect([saved(), toasts.length]).toEqual(["Theirs", 2])
  press("prompts.cancel")
  open()
  expect(input().value).toBe("Theirs")
  type("Both")
  press("prompts.save")
  expect([saved(), toasts.length, input()]).toEqual(["Both", 2, null])
})

test("an unsaved edit can still be saved after a reset in the same window", () => {
  const { open, type, press, elsewhere, leave, reset, saved, toasts } = prompts()
  elsewhere("Old")
  open()
  type("Mine")
  leave()
  reset()
  open()
  press("prompts.save")
  expect([saved(), toasts]).toEqual(["Mine", []])
})
