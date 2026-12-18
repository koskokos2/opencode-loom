import { listenForChanges, type PageSession } from "../../src/changes-panel/page-channel"
import { pageReads } from "../../src/changes-panel/page-reads"
import { mount } from "../../src/changes-panel/page-render"
import { isPageState } from "../../src/changes-panel/page-state"

let session: PageSession
let sequence = 0
const identify = () => ({ sequence: ++sequence, width: window.innerWidth })
let reads: ReturnType<typeof pageReads> | undefined
let panel: ReturnType<typeof mount> | undefined
function report() {
  const diff = document.querySelector(".wcp-lines")
  if (!diff?.textContent.includes("safe <em>plain text</em>")) return false
  if (diff.querySelector("em") || !document.querySelector('[data-path="a-<sample>.txt"]')) return false
  const scroller = document.querySelector(".wcp-diff")
  if (!scroller || scroller.clientWidth < 200 || scroller.clientHeight < 100 || diff.clientWidth < 200) return false
  requestAnimationFrame(() => {
    scroller.scrollTop = 240
    let wheel = false
    let keyboard = false
    function reportInput() {
      session.send({ kind: "input", wheel, keyboard, top: scroller?.scrollTop })
    }
    scroller.addEventListener(
      "wheel",
      () => {
        wheel = true
        window.setTimeout(reportInput, 500)
      },
      { once: true },
    )
    window.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        keyboard = true
        reportInput()
      }
    })
    session.send({ kind: "rendered", top: scroller.scrollTop, ...identify() })
  })
  return true
}
listenForChanges(
  (next) => {
    panel?.dispose()
    reads?.close()
    session = next
    reads = pageReads(session)
  },
  (data) => {
    if (!reads || reads.receive(data)) return
    if (data === "reload") {
      window.location.reload()
      return
    }
    if (data && typeof data === "object" && "initial" in data) {
      try {
        if (!isPageState(data.initial)) throw new Error("Invalid renderer settings")
        panel = mount(session, reads, data.initial)
        const observer = new MutationObserver(() => {
          if (report()) observer.disconnect()
        })
        observer.observe(document.body, { childList: true, subtree: true })
        if (report()) observer.disconnect()
      } catch (e) {
        session.send({ kind: "failure", message: String(e) })
      }
      return
    }
    session.send({ data, top: document.querySelector(".wcp-diff")?.scrollTop, ...identify() })
  },
  (message) => {
    document.body.textContent = message
  },
  (active) => panel?.visibility(active),
)
