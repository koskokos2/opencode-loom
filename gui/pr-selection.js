const { pasted } = require("./pr-dashboard-model")

/** @param {Editor} editor @param {ReturnType<typeof import("./pr-reader").installReader>} reader
 * @param {()=>boolean} visible @param {()=>void} redraw */
function prSelection(editor, reader, visible, redraw) {
  let selectedKey = ""
  let renderedQuery = ""
  /** @type {QueueItem[]} */
  let displayed = []
  function reset() {
    selectedKey = ""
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
    const index = Math.max(
      0,
      displayed.findIndex((row) => row.key === selectedKey),
    )
    if (key === "mod+." || key === "Shift+Enter") return actions(displayed[index])
    if (key !== "ArrowDown" && key !== "ArrowUp") return
    selectedKey = displayed[(index + (key === "ArrowDown" ? 1 : -1) + displayed.length) % displayed.length].key
    redraw()
  })
  editor.Submitted.Connect(() => {
    if (!visible()) return
    const ref = pasted(editor.Text()) || (currentList() && displayed.find((row) => row.key === selectedKey)?.pr)
    if (ref) reader.open(ref)
  })
  /** @param {string} query @param {{rows:QueueItem[]}[]} clusters */
  function update(query, clusters) {
    // A ticket can collect nonadjacent queue rows. Follow the visible order.
    displayed = clusters.flatMap((cluster) => cluster.rows)
    renderedQuery = query
    if (!displayed.some((row) => row.key === selectedKey)) selectedKey = displayed[0]?.key || ""
    const clusterIndex = clusters.findIndex((cluster) => cluster.rows.some((row) => row.key === selectedKey))
    return { highlighted: selectedKey, clusterIndex }
  }
  return { update, reset, actions }
}
module.exports = { prSelection }
