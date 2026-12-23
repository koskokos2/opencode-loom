import { listenForChanges, type PageSession } from "./page-channel"
import { pageReads } from "./page-reads"
import { mount } from "./page-render"
import { settled } from "./page-paint"
import { theme } from "./page-controls"
import { useDraft } from "./view/drafts"
import { isBranchPr, isEditor, isLateResult, isPagePr, isPageState, isReveal, isTheme } from "./page-state"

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
  (next, look) => {
    clear()
    if (isTheme(look)) theme(look)
    owner = next
    reads = pageReads(owner)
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
    if (isLateResult(data)) panel?.setLate(data)
    if (data.kind === "useDraft" && "message" in data && typeof data.message === "string" && panel)
      useDraft(owner.directory, data.message)
    if (data.kind === "editor" && "editor" in data && (data.editor === null || isEditor(data.editor)))
      panel?.setEditor(data.editor ?? undefined)
    if (data.kind === "branchPr" && "pr" in data && (data.pr === null || isBranchPr(data.pr)))
      panel?.setBranchPr(data.pr ?? undefined)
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
        panel = mount(owner, reads, data.initial)
        // Desktop shows its own loading message over the page until then.
        const { send } = owner
        settled(() => send({ kind: "drawn" }))
      } catch {
        owner.send({ kind: "failure" })
      }
    }
  },
  () => clear(),
  (active) => panel?.visibility(active),
  clear,
)
