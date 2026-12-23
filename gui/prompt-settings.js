const { savedValue } = require("./stores")
const { scrollFades } = require("./scroll-fades")
const { EDITABLE_PROMPTS } = require("./generated/prompts")
/** @type {Record<string,string>} */
const defaults = require("./generated/settings-text").prompts
const { addSetting } = require("./settings-page")
/** @typedef {import("../src/prompts").PromptKey} Key */
/** @typedef {{key:string,text:string,base?:string}} Edit */
/** @type {Record<Key,string>} */
const names = {
  "changes.explainPrompt": "Explain changes",
  "changes.commitDraftPrompt": "Draft commit message",
  "text.polishPrompt": "Polish writing",
  "pr.askPrompt": "Ask about feedback",
  "pr.fixPrompt": "Fix review feedback",
  "pr.fixCiPrompt": "Fix CI",
  "pr.updateBasePrompt": "Fix conflicts",
  "fix.actionPrompt": "Fix a failed Git action",
  "fix.stashedPrompt": "Recover stashed changes",
  "fix.reapplyPrompt": "Resolve reapply conflicts",
  "git.maintenancePrompt": "Repository maintenance",
}
/** @param {Edit[]} list @param {Key} key @param {string} text */
function updatePrompt(list, key, text) {
  if (text.length > 8000) throw Error("Keep the prompt under 8,001 characters.")
  const next = list.filter((p) => p.key !== key)
  if (text.trim() && text.trim() !== defaults[key].trim()) next.push({ key, text, base: defaults[key] })
  return next
}
/** @param {WindowContext} ctx */
function promptSettings(ctx) {
  const form = scrollFades(ctx)
  const ui = require("@opencode/ui")
  const { Store, Dialog, Toast } = ctx.services
  const prompts = savedValue(Store, "prompts", { list: /** @type {Edit[]} */ ([]) })
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  /** @type {Key} */
  let key = "changes.explainPrompt"
  /** @type {Edit|undefined} */
  let initial
  let editing = false
  /** The edit was left with Escape or a click outside, and is back. */
  let restored = false
  const saved = () => prompts.Get().list.find((p) => p.key === key)
  /** @param {Key} next */
  function select(next) {
    editing = true
    restored = false
    key = next
    initial = saved()
    editor.SetText(initial?.text || defaults[key])
    changed.Fire()
  }
  async function save() {
    if (initial && (!editor.Text().trim() || editor.Text().trim() === defaults[key].trim())) {
      const before = initial
      const confirmed = await Dialog.ConfirmAsync({
        title: `Reset ${names[key]}?`,
        body: "Replace the saved instructions with the current default.",
        confirmLabel: "Reset",
      })
      if (!confirmed || initial !== before) return
    }
    if (JSON.stringify(initial) !== JSON.stringify(saved()))
      return Toast.Error("This prompt changed in another window. Copy your draft, press Cancel and reopen the editor.")
    try {
      prompts.Set({ list: updatePrompt(prompts.Get().list, key, editor.Text()) })
      close()
    } catch (error) {
      Toast.Error(error instanceof Error ? error.message : "Could not save prompt.")
    }
  }
  const edited = () => editor.Text() !== (initial?.text || defaults[key])
  function close() {
    editing = false
    Dialog.Close()
  }
  function open() {
    if (editing && edited()) {
      restored = true
      changed.Fire()
    } else select(key)
    Dialog.Open("agent-prompts")
  }
  function render() {
    changed.Version()
    const spec = EDITABLE_PROMPTS.find((p) => p.key === key)
    const vars = spec?.vars.map((v) => `{{${v}}}`).join(", ")
    return form.frame({ key: "loom-prompt-form", w: "full", h: "full", gap: 8, pad: 16, scrollY: true }, [
      ui.row({ w: "full", ml: -8 }, [
        ui.select({
          key: "loom-prompt-choice",
          label: "Agent prompt",
          value: key,
          options: EDITABLE_PROMPTS.map(({ key: value }) => ({
            value,
            label: names[value] + (prompts.Get().list.some((p) => p.key === value) ? " · Customized" : ""),
          })),
          onChange: ({ value }) => {
            const next = EDITABLE_PROMPTS.find((p) => p.key === value)
            if (!next || next.key === key) return
            if (edited()) return Toast.Error("Save or cancel this edit before changing prompts.")
            select(next.key)
          },
        }),
      ]),
      ui.text(
        key === "text.polishPrompt"
          ? "Only selected text or the field contents are sent."
          : "Loom adds the relevant code, review or Git details when you use this action.",
        { size: 13, wrap: true, w: "full" },
      ),
      ...(vars ? [ui.text("Filled in when used: " + vars, { size: 13, wrap: true, w: "full" })] : []),
      ...(restored && edited()
        ? [ui.text("Your unsaved edit is still here. Save or cancel it.", { size: 13, wrap: true, w: "full" })]
        : []),
      ...(initial && initial.base !== defaults[key]
        ? [
            ui.text("The default changed since your last edit. Reset to preview it before saving.", {
              size: 13,
              color: "status-warning",
              wrap: true,
              w: "full",
            }),
          ]
        : []),
      ui.field({
        key: "loom-prompt-text",
        editor,
        multiline: true,
        w: "full",
        minH: 200,
        grow: 1,
        placeholder: "Use default instructions",
      }),
      ui.row({ gap: 8, w: "full", wrap: true }, [
        ui.row({ ml: -11 }, [
          ui.button({
            key: "loom-prompt-reset",
            text: "Reset to default",
            variant: "ghost-muted",
            onPress: () => editor.SetText(defaults[key]),
          }),
        ]),
        ui.box({ grow: 1 }, []),
        ui.button({ key: "loom-prompt-cancel", text: "Cancel", onPress: close }),
        ui.button({ key: "loom-prompt-save", text: "Save", variant: "neutral", onPress: () => void save() }),
      ]),
    ])
  }
  ctx.AddDialog({ id: "agent-prompts", title: "Agent prompts", size: "large", render })
  ctx.AddCommand({ id: "agent-prompts", title: "Loom: Agent prompts", run: open })
  addSetting(ctx, {
    id: "agent-prompts",
    title: "Agent prompts",
    description: "Edit instructions for Changes, reviews and Git recovery.",
    keywords: "Loom explain draft polish CI conflict",
    render: () => ui.button({ key: "loom-prompts-edit", text: "Edit", size: "small", onPress: open }),
  })
}
module.exports = { promptSettings, updatePrompt }
