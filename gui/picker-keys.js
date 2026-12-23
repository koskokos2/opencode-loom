// Hand chords to the editor while its field owns focus.
const pickerKeys = ["Tab", "Shift+Tab", "mod+1", "mod+2", "mod+3", "mod+4", "mod+5", "mod+w", "mod+f", "mod+Shift+."]

// Desktop suppresses field KeyPressed during IME preedit, but still dispatches
// global commands. Only delegate bindings the field parser can represent.
/** @param {string|null} label */
function sessionChord(label) {
  if (!label) return
  const mac = /^([⇧⌥]*)⌘([A-Z])$/.exec(label)
  const pc = /^Ctrl\+((?:(?:Shift|Alt)\+)*)([A-Z])$/i.exec(label)
  const match = mac || pc
  if (!match) return
  const mods = match[1]
  const key = match[2].toLowerCase()
  const shift = /⇧|shift/i.test(mods)
  const alt = /⌥|alt/i.test(mods)
  if (!shift && !alt) return
  return `mod+${shift ? "Shift+" : ""}${alt ? "alt+" : ""}${key}`
}

/** @param {WindowContext} ctx */
function sessionKeys(ctx) {
  const chord = sessionChord(ctx.services.Commands.Keybind(ctx.id + ".toggle"))
  return chord ? [chord] : []
}

/** The row an arrow key moves to. Without a highlighted row (-1), it starts from either end.
 * @param {number} cursor @param {string} key @param {number} count */
function step(cursor, key, count) {
  if (key === "ArrowUp") return cursor < 1 ? count - 1 : cursor - 1
  return (cursor + 1) % count
}

/** The highlighted row, if there is one.
 * @template T @param {T[]} rows @param {number} cursor @returns {T|undefined} */
function rowAt(rows, cursor) {
  return cursor < 0 ? undefined : rows[cursor]
}

/** @param {WindowContext} ctx @param {Editor} sidebar @param {Map<string,Editor>} editors
 * @param {()=>string} selected @param {()=>void} open */
function registerSessions(ctx, sidebar, editors, selected, open) {
  // Desktop can leave Focused() true on a field after its dialog closes.
  // Only the editor on the visible surface can receive the delegated chord.
  const current = () => (ctx.services.Dialog.IsOpen("switcher") ? editors.get(selected()) : sidebar)
  ctx.AddCommand({
    id: "toggle",
    title: "Loom: Sessions",
    bind: "mod+shift+e",
    editable: true,
    enabled: () => !ctx.services.Composer.Composing() && !(current()?.Focused() && sessionKeys(ctx).length),
    run: open,
  })
  for (const field of new Set([sidebar, ...editors.values()]))
    field.KeyPressed.Connect((key) => {
      if (key.startsWith("mod+") && sessionKeys(ctx).includes(key)) open()
    })
}

/** @param {WindowContext} ctx @param {boolean} dialog @param {boolean} filter */
function treeKeys(ctx, dialog, filter) {
  return [
    ...sessionKeys(ctx),
    "Shift+Enter",
    "alt+Enter",
    ...(dialog ? [...pickerKeys, "mod+."] : ["alt+ArrowUp", "alt+ArrowDown"]),
    ...(filter ? ["ArrowUp", "ArrowDown", "Escape"] : dialog ? [] : ["ArrowUp"]),
  ]
}
module.exports = { pickerKeys, step, rowAt, treeKeys, sessionKeys, registerSessions, sessionChord }
