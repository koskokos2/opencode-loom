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

/** @param {WindowContext} ctx @param {Editor[]} fields @param {()=>void} open */
function registerSessions(ctx, fields, open) {
  ctx.AddCommand({
    id: "toggle",
    title: "Loom: Sessions",
    bind: "mod+shift+e",
    editable: true,
    enabled: () =>
      !ctx.services.Composer.Composing() && !(fields.some((field) => field.Focused()) && sessionKeys(ctx).length),
    run: open,
  })
  for (const field of fields)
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
module.exports = { pickerKeys, treeKeys, sessionKeys, registerSessions, sessionChord }
