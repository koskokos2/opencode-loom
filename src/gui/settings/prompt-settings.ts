import { onCleanup, untrack } from "solid-js"
import { DEFAULT_COMMIT_INSTRUCTIONS, EDITABLE_PROMPTS, type PromptKey } from "../../prompts"
import type { GuiContext, GuiStores } from "../plugin-context"
import { MAX_SESSIONS } from "../session-types"

export type PromptSettingsDeps = {
  ctx: GuiContext
  stores: GuiStores
}

export function createPromptSettings(deps: PromptSettingsDeps) {
  const { ctx, stores } = deps

  const customPrompt = (key: PromptKey) =>
    stores.prompts.value.list.find((item) => item.key === key)?.text.trim() || undefined
  // The built-in text, with placeholders left as {{name}} so the editor shows where values go.
  const defaultPrompt = (key: PromptKey) => {
    if (key === "changes.commitDraftPrompt") return DEFAULT_COMMIT_INSTRUCTIONS
    const spec = EDITABLE_PROMPTS.find((item) => item.key === key)
    return ctx.t(key, Object.fromEntries((spec?.vars ?? []).map((name) => [name, `{{${name}}}`])))
  }
  const setPrompt = (key: PromptKey, text: string | undefined) =>
    stores.prompts.update((draft) => {
      const index = draft.list.findIndex((item) => item.key === key)
      if (index !== -1) draft.list.splice(index, 1)
      if (text?.trim() && text.trim() !== defaultPrompt(key).trim())
        draft.list.push({ key, text, base: defaultPrompt(key) })
      return undefined
    })
  // Edits saved before `base` was recorded were made against an older default, so they count as outdated.
  const defaultChanged = (key: PromptKey) => {
    const saved = stores.prompts.value.list.find((item) => item.key === key)
    return !!saved?.text.trim() && saved.base?.trim() !== defaultPrompt(key).trim()
  }

  // Kept in memory as it changes and saved a second after the last change, so a value updated on every scroll frame
  // isn't written each time. The most recent MAX_SESSIONS entries are kept.
  const savedMemory = <V extends object>(store: {
    readonly value: { readonly list: readonly (V & { readonly key: string })[] }
    set(value: { list: (V & { key: string })[] }): void
  }) => {
    // Values set in this window since the last save. Other windows save to the same store meanwhile, so a save
    // merges into what's stored rather than replacing it.
    const unsaved = new Map<string, V & { key: string }>()
    let list: readonly (V & { readonly key: string })[] | undefined
    let byKey = new Map<string, V>()
    const stored = () => {
      const current = untrack(() => store.value.list)
      if (current !== list) {
        list = current
        byKey = new Map(current.map((item) => [item.key, item]))
      }
      return byKey
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const save = () => {
      timer = undefined
      const kept = untrack(() => store.value.list).filter((item) => !unsaved.has(item.key))
      store.set({ list: [...kept, ...unsaved.values()].slice(-MAX_SESSIONS) })
      unsaved.clear()
    }
    const flush = () => {
      if (!timer) return
      clearTimeout(timer)
      save()
    }
    onCleanup(flush)
    return {
      flush,
      get: (key: string): V | undefined => unsaved.get(key) ?? stored().get(key),
      set: (key: string, value: V) => {
        unsaved.delete(key)
        unsaved.set(key, { ...value, key })
        clearTimeout(timer)
        timer = setTimeout(save, 1_000)
      },
    }
  }
  return { customPrompt, defaultChanged, defaultPrompt, savedMemory, setPrompt }
}
