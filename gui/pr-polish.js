const ui = require("@opencode/ui")
const { busyButtons } = require("./busy-buttons")
const { savedValue } = require("./stores")
const { prompts: defaults } = require("./generated/settings-text")

// Polish for the PR text fields, as 2.5's polish field: a button inside the
// field (or mod+Shift+E) rewrites the text, Undo restores it and Escape cancels.
// Rune reports selections in byte offsets, so the whole field is polished.
/** @param {WindowContext} ctx @param {Rpc} rpc @param {ReturnType<WindowContext["CreateEditor"]>} editor @param {()=>void} change */
function polishField(ctx, rpc, editor, change) {
  const { Store, Toast } = ctx.services
  const shown = savedValue(Store, "polishButton", { enabled: true })
  const prompts = savedValue(Store, "prompts", { list: /** @type {{key:string,text:string}[]} */ ([]) })
  const buttons = busyButtons(change)
  let busy = false
  let run = 0
  /** @type {{original:string,result:string}|undefined} */
  let undo
  function cancel() {
    run++
    busy = false
    change()
  }
  async function polish() {
    const original = editor.Text()
    if (busy || !original.trim()) return
    const mine = ++run
    busy = true
    undo = undefined
    change()
    const instructions =
      prompts
        .Get()
        .list.find((p) => p.key === "text.polishPrompt")
        ?.text.trim() || defaults["text.polishPrompt"]
    try {
      const text = await rpc("polishText", { text: original, kind: "comment", instructions })
      if (mine !== run || editor.Text() !== original) return
      if (text === original) return void Toast.Show({ title: "Already looks good" })
      editor.SetText(text)
      undo = { original, result: text }
    } catch {
      if (mine === run) Toast.Error("Couldn’t polish text")
    } finally {
      if (mine === run) {
        busy = false
        change()
      }
    }
  }
  function restore() {
    if (undo && editor.Text() === undo.result) editor.SetText(undo.original)
    undo = undefined
    change()
  }
  editor.KeyPressed.Connect((key) => {
    const name = key.toLowerCase()
    if (name === "mod+shift+e") void polish()
    else if (name === "escape" && busy) cancel()
  })
  editor.Changed.Connect(() => {
    if (undo && editor.Text() !== undo.result) {
      undo = undefined
      change()
    }
  })
  return {
    busy: () => busy,
    /** Forget a polish when the field is reused for another draft. */
    reset() {
      run++
      busy = false
      undo = undefined
    },
    keys: () => (busy ? ["mod+Shift+e", "Escape"] : ["mod+Shift+e"]),
    /** @param {UiNode} field */
    wrap(field) {
      const spins = buttons.spins("loom-polish", busy)
      const undoing = !!undo && editor.Text() === undo.result
      if (!busy && !undoing && !shown.Get().enabled) return field
      const label = busy ? "Cancel polishing" : undoing ? "Undo" : "Polish writing (⌘/Ctrl+Shift+E)"
      return ui.box({ w: "full" }, [
        field,
        ui.box({ pin: { right: 20, bottom: 5 } }, [
          ui.frame(
            {
              key: "loom-polish",
              role: "button",
              focusable: true,
              label,
              help: label,
              minW: 24,
              h: 24,
              px: 4,
              radius: 4,
              center: true,
              fill: "bg-base",
              hover: "surface-hover",
              opacity: spins || undoing ? 1 : 0.7,
              onPress: () => (busy ? cancel() : undoing ? restore() : void polish()),
            },
            [
              spins
                ? ui.loader({ size: 14 })
                : undoing
                  ? ui.text("Undo", { size: 11 })
                  : ui.icon("opencode-worktree-sidebar:loom-polish", { size: 14 }),
            ],
          ),
        ]),
      ])
    },
  }
}
module.exports = { polishField }
