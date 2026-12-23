import type { Ui } from "@opencode/plugin/gui"
import { createSignal, Show } from "solid-js"
import { EDITABLE_PROMPTS, type PromptKey } from "../../prompts"
import type { GuiContext } from "../plugin-context"
import { PROMPT_NAMES, PROMPT_WHERE } from "./prompt-labels"

export type PromptEditorDeps = {
  ctx: GuiContext
  customPrompt: (key: PromptKey) => string | undefined
  defaultChanged: (key: PromptKey) => boolean
  defaultPrompt: (key: PromptKey) => string
  setPrompt: (key: PromptKey, text: string | undefined) => void
  ui: Ui
}

export function createPromptEditor(deps: PromptEditorDeps) {
  const { ctx, customPrompt, defaultChanged, defaultPrompt, setPrompt, ui } = deps

  // Starts from the user's version or the default; saving the default text (or nothing) goes back to the default.
  // `from` is the saved version an edit started from.
  const unsavedPrompts = new Map<PromptKey, { text: string; from: string | undefined }>()
  // Escape and a click outside keep the text for the next time; only Cancel and Save are done with it.
  const editPrompt = (key: PromptKey) => {
    const spec = EDITABLE_PROMPTS.find((item) => item.key === key)
    const left = unsavedPrompts.get(key)
    const from = left ? left.from : customPrompt(key)
    const start = from ?? defaultPrompt(key)
    const [text, setText] = createSignal(left?.text ?? start)
    const edit = (value: string) => {
      setText(value)
      if (value === start) unsavedPrompts.delete(key)
      else unsavedPrompts.set(key, { text: value, from })
    }
    const finish = (handle: { close: () => void }) => {
      unsavedPrompts.delete(key)
      handle.close()
    }
    const save = (handle: { close: () => void }) => {
      if (customPrompt(key) !== from) return ctx.toast.show({ variant: "error", title: ctx.t("prompts.changed") })
      setPrompt(key, text())
      finish(handle)
    }
    ctx.dialogs.open((handle) => (
      <ui.Dialog
        title={ctx.t("prompts.editTitle", { name: ctx.t(PROMPT_NAMES[key]) })}
        size="large"
        footer={
          <>
            <ui.Button variant="ghost" onClick={() => edit(defaultPrompt(key))}>
              {ctx.t("prompts.reset")}
            </ui.Button>
            <span class="wts-spacer-flex" />
            <ui.Button variant="ghost" onClick={() => finish(handle)}>
              {ctx.t("prompts.cancel")}
            </ui.Button>
            <ui.Button variant="submit" onClick={() => save(handle)}>
              {ctx.t("prompts.save")}
            </ui.Button>
          </>
        }
      >
        <div class="wts-prompt-editor">
          <p class="wts-prompt-note">{ctx.t(PROMPT_WHERE[key])}</p>
          <Show when={left !== undefined && text() !== start}>
            <p class="wts-prompt-note">{ctx.t("prompts.restored")}</p>
          </Show>
          <Show when={defaultChanged(key)}>
            <p class="wts-prompt-note wts-prompt-outdated">{ctx.t("prompts.defaultChangedNote")}</p>
          </Show>
          <textarea
            class="wts-prompt-input"
            aria-label={ctx.t(PROMPT_NAMES[key])}
            value={text()}
            rows={10}
            autofocus
            onInput={(event) => edit(event.currentTarget.value)}
          />
          <p class="wts-prompt-note">
            {spec?.vars.length
              ? ctx.t("prompts.vars", { vars: spec.vars.map((name) => `{{${name}}}`).join(", ") })
              : ctx.t("prompts.noVars")}{" "}
            {ctx.t(
              key === "text.polishPrompt"
                ? "polish.context"
                : key === "changes.commitDraftPrompt"
                  ? "prompts.commitContext"
                  : key.startsWith("fix.")
                    ? "prompts.fixContext"
                    : "prompts.context",
            )}
          </p>
        </div>
      </ui.Dialog>
    ))
  }

  const resetPrompt = (key: PromptKey) => {
    setPrompt(key, undefined)
    // An unsaved edit outlives a reset made here, which isn't another window's change.
    const left = unsavedPrompts.get(key)
    if (left) left.from = undefined
  }
  return { editPrompt, resetPrompt }
}
