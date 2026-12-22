import { listenForChanges, type PageSession } from "./page-channel"
import { pageReads } from "./page-reads"
import { mount } from "./page-render"
import { theme, translate } from "./page-controls"
import { prOfChangesTab } from "./pr-ref"
import { isEditor, isPagePr, isPageState, isReveal, isTheme } from "./page-state"

let owner: PageSession
let reads: ReturnType<typeof pageReads> | undefined
let panel: ReturnType<typeof mount> | undefined
function clear() {
  panel?.dispose()
  panel = undefined
  reads?.close()
  reads = undefined
  document.body.replaceChildren()
}
/** Shown while the host reads a PR and looks for a clone, before it sends the view. */
function fetching(number: number) {
  const empty = document.createElement("div")
  empty.className = "wcp-empty wcp-empty-state"
  empty.setAttribute("role", "status")
  const label = document.createElement("span")
  label.className = "wcp-loading"
  const spinner = document.createElement("span")
  spinner.className = "wts-spinner"
  spinner.ariaHidden = "true"
  label.append(spinner, translate("changes.previewFetching", { number }))
  empty.append(label)
  const root = document.createElement("div")
  root.className = "wcp"
  root.append(empty)
  document.body.append(root)
}
listenForChanges(
  (next, look) => {
    clear()
    if (isTheme(look)) theme(look)
    owner = next
    reads = pageReads(owner)
    const pr = prOfChangesTab(owner.tab)
    if (pr) fetching(pr.number)
  },
  (data) => {
    if (!reads || reads.receive(data) || !data || typeof data !== "object" || !("kind" in data)) return
    if (data.kind === "working") panel?.working("retryDraft" in data && data.retryDraft === true)
    if (data.kind === "turn") panel?.turn()
    if (data.kind === "prUpdate" && "id" in data && typeof data.id === "number" && "pr" in data && isPagePr(data.pr))
      panel?.pr?.offer(data.id, data.pr)
    if (data.kind === "prFailed") panel?.pr?.fail()
    if (data.kind === "prBehind" && "behind" in data && typeof data.behind === "number")
      panel?.pr?.setBehind(data.behind)
    if (data.kind === "reveal" && "spot" in data && isReveal(data.spot)) panel?.reveal(data.spot)
    if (data.kind === "changed") panel?.refresh()
    if (data.kind === "editor" && "editor" in data && (data.editor === null || isEditor(data.editor)))
      panel?.setEditor(data.editor ?? undefined)
    if (data.kind === "theme" && "theme" in data && isTheme(data.theme)) theme(data.theme)
    if (
      data.kind === "toastAction" &&
      "id" in data &&
      typeof data.id === "string" &&
      "index" in data &&
      typeof data.index === "number"
    )
      panel?.toastAction(data.id, data.index)
    if (data.kind === "render" && "initial" in data && !panel) {
      try {
        if (!isPageState(data.initial)) return void owner.send({ kind: "failure" })
        document.body.replaceChildren()
        panel = mount(owner, reads, data.initial)
      } catch {
        owner.send({ kind: "failure" })
      }
    }
  },
  () => clear(),
  (active) => panel?.visibility(active),
  clear,
)
