const { savedValue } = require("./stores")
/** @param {WindowContext} ctx @param {Editor} search @param {TreeData} data */
function searchHistory(ctx, search, data) {
  /** @type {StoreValue<{queries:string[]}>} */
  const history = savedValue(ctx.services.Store, "sidebarSearchHistory", { queries: [] })
  /** @type {TaskHandle|undefined} */
  let timer
  let at = -1
  function cancel() {
    timer?.cancel()
    timer = undefined
  }
  search.Changed.Connect(cancel)
  data.prefs.clear.Changed.Connect(cancel)
  ctx.Disposing.Connect(cancel)
  function opened(keep = false) {
    cancel()
    at = -1
    const query = search.Text().trim()
    if (!query) return
    history.Set({ queries: [query, ...history.Get().queries.filter((q) => q !== query)].slice(0, 100) })
    if (keep) return
    const after = data.prefs.clear.Get().after
    if (after === "open") return search.SetText("")
    const seconds = after === "10s" ? 10 : after === "30s" ? 30 : after === "1m" ? 60 : 0
    function expire() {
      timer = undefined
      if (search.Text().trim() !== query) return
      if (search.Focused()) timer = task.delay(seconds, expire)
      else search.SetText("")
    }
    if (seconds) timer = task.delay(seconds, expire)
  }
  /** @param {number} step */
  function recall(step = 1) {
    const queries = history.Get().queries
    if (queries[at] !== search.Text()) at = -1
    if (!queries.length || (at < 0 && step < 0)) return
    at = Math.min(at + step, queries.length - 1)
    search.SetText(queries[at] || "")
    search.SelectAll()
  }
  async function recent() {
    const queries = history.Get().queries
    if (!queries.length) return ctx.services.Toast.Show({ title: "No recent searches" })
    const choice = await ctx.services.Menu.OpenAsync({
      anchorKey: "loom-filter-options",
      items: [
        { id: "clear", title: "Clear search history" },
        { kind: "separator" },
        ...queries.map((title, i) => ({ id: String(i), title })),
      ],
    })
    if (choice === "clear") return history.Set({ queries: [] })
    if (choice === null || !queries[Number(choice)]) return
    at = Number(choice)
    search.SetText(queries[at])
    search.Focus()
    search.SelectAll()
  }
  return { opened, recall, recent }
}
module.exports = { searchHistory }
