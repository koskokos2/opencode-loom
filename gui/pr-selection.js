const { pasted } = require("./pr-dashboard-model")
const { rowAt, rowCursor } = require("./picker-keys")

/** @param {Editor} editor @param {ReturnType<typeof import("./pr-reader").installReader>} reader
 * @param {()=>boolean} visible @param {()=>void} redraw @param {()=>number} now */
function prSelection(editor, reader, visible, redraw, now) {
  const cursor = rowCursor(now)
  let renderedQuery = ""
  /** @type {QueueItem[]} */
  let displayed = []
  const keys = () => displayed.map((row) => row.key)
  function reset() {
    cursor.reset()
    displayed = []
  }
  function currentList() {
    return visible() && renderedQuery === editor.Text().trim().toLowerCase()
  }
  /** @param {QueueItem} row @param {UiEvent} [event] */
  function actions(row, event) {
    if (currentList())
      // The PR can leave the list behind its menu, which changes nothing about opening or copying it.
      void reader.markMenu(row.pr, event, row.tickets, visible)
  }
  editor.Changed.Connect(reset)
  editor.KeyPressed.Connect((key) => {
    if (!currentList()) return
    if (key === "Escape") return editor.SetText("")
    if (!displayed.length) return
    if (key === "mod+." || key === "Shift+Enter") {
      const row = rowAt(displayed, cursor.at())
      return void (row && actions(row))
    }
    if (key !== "ArrowDown" && key !== "ArrowUp") return
    cursor.move(key, keys())
    redraw()
  })
  editor.Submitted.Connect(() => {
    if (!visible()) return
    const listed = currentList() && !cursor.unseen() ? rowAt(displayed, cursor.at())?.pr : undefined
    const ref = pasted(editor.Text()) || listed
    if (ref) reader.open(ref)
  })
  /** @param {string} query @param {{rows:QueueItem[]}[]} clusters */
  function update(query, clusters) {
    // A ticket can collect nonadjacent queue rows. Follow the visible order.
    displayed = clusters.flatMap((cluster) => cluster.rows)
    renderedQuery = query
    cursor.place(keys())
    const highlighted = rowAt(displayed, cursor.at())?.key || ""
    const clusterIndex = clusters.findIndex((cluster) => cluster.rows.some((row) => row.key === highlighted))
    return { highlighted, clusterIndex }
  }
  return { update, reset, actions }
}
module.exports = { prSelection }
