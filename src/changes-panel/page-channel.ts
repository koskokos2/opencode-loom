import { createChannel } from "./channel"

type Page = Window & { opencode?: { postMessage: (data: unknown) => void } }
type Peer = ReturnType<typeof createChannel>
export type PageSession = { sessionId: string; tab: string; directory: string; send: Peer["send"] }

/** Accept only a new host binding or a frame for the current one. */
export function listenForChanges(
  onBind: (session: PageSession) => void,
  receive: (data: unknown) => void,
  fail: (message: string) => void,
) {
  let scope = 0
  let peer: Peer | undefined
  function post(data: unknown) {
    const host = (window as Page).opencode
    if (!host) return false
    host.postMessage(data)
    return true
  }
  function listen(event: Event) {
    if (!(event instanceof CustomEvent)) return
    const msg: unknown = event.detail
    if (!msg || typeof msg !== "object" || !("v" in msg) || msg.v !== 1 || !("kind" in msg)) return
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
    if (!post({ v: 1, kind: "ready", scope: msg.scope }) || msg.scope === scope) return
    scope = msg.scope
    peer?.close()
    peer = createChannel(scope, {
      post,
      receive,
      fail,
      delay: (ms, fn) => {
        const timer = window.setTimeout(fn, ms)
        return () => window.clearTimeout(timer)
      },
    })
    onBind({ sessionId: msg.sessionId, tab: msg.tab, directory: msg.directory, send: peer.send })
  }
  window.addEventListener("opencode:message", listen)
  return () => {
    window.removeEventListener("opencode:message", listen)
    peer?.close()
  }
}
