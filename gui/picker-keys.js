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

/** How long Enter may still have been meant for the first row that another one just replaced. */
const LATE_MS = 400

/** The highlighted row of one list in Sessions: the first, until the arrows pick one. A picked row that's gone leaves
 * nothing highlighted, and the next arrow goes on from its place.
 * @param {()=>number} now */
function rowCursor(now) {
  let key = ""
  let index = 0
  let picked = false
  let gone = false
  let replacedAt = -Infinity
  return {
    /** The person changed what is listed, so the first row is highlighted again. */
    reset() {
      key = ""
      index = 0
      picked = gone = false
      replacedAt = -Infinity
    },
    /** Finds the row again in the keys now listed. @param {string[]} keys */
    place(keys) {
      if (picked) {
        const at = keys.indexOf(key)
        gone = at < 0
        index = gone ? Math.min(index, keys.length) : at
      } else if (keys.length) {
        if (key && key !== keys[0]) replacedAt = now()
        key = keys[0]
      }
    },
    /** @param {string} arrow @param {string[]} keys */
    move(arrow, keys) {
      const from = gone && arrow === "ArrowDown" ? index - 1 : index
      index = (from + (arrow === "ArrowDown" ? 1 : -1) + keys.length) % keys.length
      key = keys[index]
      picked = true
      gone = false
    },
    /** The highlighted row's index, or -1 without one. */
    at: () => (gone ? -1 : index),
    picked: () => picked,
    /** Whether the first row has only just replaced another, too recently to have been seen. */
    unseen: () => !picked && now() - replacedAt < LATE_MS,
  }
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
module.exports = { pickerKeys, step, rowAt, rowCursor, treeKeys, sessionKeys, registerSessions, sessionChord }
