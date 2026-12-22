import { createChannel } from "./channel"

type Page = Window & { opencode?: { postMessage: (data: unknown) => void } }
type Peer = ReturnType<typeof createChannel>
export type PageSession = { sessionId: string; tab: string; directory: string; send: Peer["send"] }

/** Accept only a new host binding or a frame for the current one. */
export function listenForChanges(
  onBind: (session: PageSession, theme: unknown) => void,
  receive: (data: unknown) => void,
  fail: (message: string) => void,
  visibility?: (visible: boolean) => void,
  unbind?: () => void,
) {
  let scope = 0
  let paused = false
  let peer: Peer | undefined
  function post(data: unknown) {
    const host = (window as Page).opencode
    if (!host) return false
    host.postMessage(data)
    return true
  }
  function offline() {
    if (scope) post({ v: 1, kind: "offline", scope })
  }
  // Desktop reveals the page on "ready". Wait for the cleared, themed page to
  // reach the screen first. A hidden page may get no frames, so don't rely on them.
  function painted(done: () => void) {
    let waiting = true
    const finish = () => {
      if (!waiting) return
      waiting = false
      window.clearTimeout(timer)
      done()
    }
    const timer = window.setTimeout(finish, 100)
    requestAnimationFrame(() => requestAnimationFrame(finish))
  }
  function listen(event: Event) {
    if (!(event instanceof CustomEvent)) return
    const msg: unknown = event.detail
    if (!msg || typeof msg !== "object" || !("v" in msg) || msg.v !== 1 || !("kind" in msg)) return
    if (msg.kind === "unbind" && "scope" in msg && msg.scope === scope && peer) {
      peer.close()
      peer = undefined
      unbind?.()
      return
    }
    if (
      msg.kind === "visibility" &&
      "scope" in msg &&
      msg.scope === scope &&
      "visible" in msg &&
      typeof msg.visible === "boolean"
    ) {
      paused = !msg.visible
      visibility?.(msg.visible)
      return
    }
    if (msg.kind !== "bind") return peer?.receive(msg)
    if (
      !("scope" in msg) ||
      typeof msg.scope !== "number" ||
      !Number.isSafeInteger(msg.scope) ||
      msg.scope <= 0 ||
      msg.scope < scope ||
      !("sessionId" in msg) ||
      typeof msg.sessionId !== "string" ||
      !("directory" in msg) ||
      typeof msg.directory !== "string" ||
      !("tab" in msg) ||
      typeof msg.tab !== "string"
    )
      return
    if (msg.scope === scope) {
      if (peer) post({ v: 1, kind: "ready", scope })
      return
    }
    scope = msg.scope
    paused = false
    peer?.close()
    peer = createChannel(scope, {
      post,
      receive,
      fail: (error) => {
        offline()
        fail(error)
      },
      delay: (ms, fn) => {
        const tick = () => {
          if (paused) timer = window.setTimeout(tick, ms)
          else fn()
        }
        let timer = window.setTimeout(tick, ms)
        return () => window.clearTimeout(timer)
      },
    })
    onBind(
      { sessionId: msg.sessionId, tab: msg.tab, directory: msg.directory, send: peer.send },
      "theme" in msg ? msg.theme : undefined,
    )
    const bound = peer
    painted(() => {
      if (peer === bound) post({ v: 1, kind: "ready", scope })
    })
  }
  window.addEventListener("opencode:message", listen)
  window.addEventListener("pagehide", offline)
  return () => {
    window.removeEventListener("pagehide", offline)
    window.removeEventListener("opencode:message", listen)
    peer?.close()
  }
}
