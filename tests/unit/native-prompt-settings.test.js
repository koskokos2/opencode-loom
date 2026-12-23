import { afterEach, beforeEach, expect, test } from "bun:test"
import { find, host, loadGui, tasks, words } from "../support/native-host"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

function prompts() {
  const { promptSettings } = loadGui("prompt-settings.js")
  const app = host()
  let open
  app.ctx.AddCommand = ({ run }) => (open = run)
  const errors = []
  app.ctx.services.Toast.Error = (message) => errors.push(message)
  promptSettings(app.ctx)
  const view = () => app.dialogs.get("agent-prompts").render()
  const text = () => find(view(), "loom-prompt-text").editor
  return { ...app, open: () => open(), errors, view, text, saved: app.ctx.services.Store.Value("prompts") }
}
const note = "Your unsaved edit is still here. Save or cancel it."

test("leaving the prompt editor with Escape keeps an unsaved edit", () => {
  const { open, text, view, dismiss, saved, state } = prompts()
  open()
  const original = text().Text()
  text().SetText("Explain it to a newcomer")
  dismiss()
  open()
  expect(text().Text()).toBe("Explain it to a newcomer")
  expect(words(view())).toContain(note)
  find(view(), "loom-prompt-save").onPress()
  expect(state.dialog).toBeUndefined()
  expect(saved.Get().list).toMatchObject([{ text: "Explain it to a newcomer" }])
  open()
  expect(words(view())).not.toContain(note)

  text().SetText("Something else")
  find(view(), "loom-prompt-cancel").onPress()
  open()
  expect(text().Text()).toBe("Explain it to a newcomer")
  expect(text().Text()).not.toBe(original)
})

test("a prompt changed elsewhere is picked up, and Cancel gets out of a conflict", () => {
  const { open, text, view, dismiss, saved, errors } = prompts()
  open()
  dismiss()
  const other = { key: "changes.explainPrompt", text: "From another window" }
  saved.Set({ list: [other] })
  open()
  expect(text().Text()).toBe(other.text)
  text().SetText("Mine")
  dismiss()
  saved.Set({ list: [{ ...other, text: "Changed again" }] })
  open()
  expect(text().Text()).toBe("Mine")
  find(view(), "loom-prompt-save").onPress()
  expect(errors).toHaveLength(1)
  expect(saved.Get().list).toMatchObject([{ text: "Changed again" }])
  find(view(), "loom-prompt-cancel").onPress()
  open()
  expect(text().Text()).toBe("Changed again")
})
