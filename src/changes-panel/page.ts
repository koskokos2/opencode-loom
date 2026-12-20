import { listenForChanges, type PageSession } from "./page-channel"
import { pageReads } from "./page-reads"
import { mount } from "./page-render"
import { theme } from "./page-controls"
import { isEditor, isPageState, isTheme } from "./page-state"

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
listenForChanges(
  (next) => {
    clear()
    owner = next
    reads = pageReads(owner)
  },
  (data) => {
    if (!reads || reads.receive(data) || !data || typeof data !== "object" || !("kind" in data)) return
    if (data.kind === "working") panel?.working("retryDraft" in data && data.retryDraft === true)
    if (data.kind === "turn") panel?.turn()
    if (data.kind === "changed") panel?.refresh()
    if (data.kind === "editor" && "editor" in data && (data.editor === null || isEditor(data.editor)))
      panel?.setEditor(data.editor ?? undefined)
    if (data.kind === "theme" && "theme" in data && isTheme(data.theme)) theme(data.theme)
    if (data.kind === "render" && "initial" in data && !panel) {
      try {
        if (!isPageState(data.initial)) return void owner.send({ kind: "failure" })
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
