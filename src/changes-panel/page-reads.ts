import { NotSent } from "./not-sent"
import type { PageSession } from "./page-channel"

type Method =
  | "attachQuote"
  | "checkShipping"
  | "gitStage"
  | "gitUnstage"
  | "gitRevert"
  | "gitApplyPatch"
  | "gitDraftCommit"
  | "gitCommit"
  | "polishText"
  | "gitChanges"
  | "gitFileDiff"
  | "gitFileImage"
  | "gitCommits"
  | "gitRangeFiles"
  | "githubPrFiles"
  | "lastTurn"
  | "githubViewedFiles"
  | "githubSetViewed"
  | "githubCommentLines"
const MINUTE = 60_000
// A commit and its push each get five minutes on the server, and its checks come on top.
const TIMEOUTS: Partial<Record<Method, number>> = {
  gitCommit: 12 * MINUTE,
  gitDraftCommit: 5 * MINUTE,
  checkShipping: 5 * MINUTE,
  gitStage: 5 * MINUTE,
  gitUnstage: 5 * MINUTE,
  gitRevert: 5 * MINUTE,
  gitApplyPatch: 5 * MINUTE,
  githubCommentLines: 5 * MINUTE,
  // Two images at the size limit take a while to cross to the page.
  gitFileImage: 2 * MINUTE,
}
type Pending = { finish: (error?: string, value?: unknown) => void }

export function pageReads(session: PageSession) {
  let next = 0
  let closed = false
  const pending = new Map<number, Pending>()
  function request(method: Method, input: unknown, signal?: AbortSignal) {
    return new Promise<unknown>((resolve, reject) => {
      if (closed || signal?.aborted) return reject(new NotSent("Changes request cancelled."))
      if (pending.size >= 12) return reject(new NotSent("Too many pending reads."))
      const id = ++next
      const sessionId = session.sessionId
      const abort = () => {
        session.send({ kind: "cancel", sessionId, id })
        finish("Changes request cancelled.")
      }
      const timer = window.setTimeout(abort, TIMEOUTS[method] ?? MINUTE / 2)
      function finish(error?: string, value?: unknown) {
        if (!pending.delete(id)) return
        window.clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        if (error) reject(new Error(error))
        else resolve(value)
      }
      pending.set(id, { finish })
      signal?.addEventListener("abort", abort, { once: true })
      if (session.send({ kind: "read", method, input, sessionId, id })) return
      reject(new NotSent("Changes is unavailable."))
      finish()
    })
  }
  function receive(msg: unknown) {
    if (!msg || typeof msg !== "object" || !("kind" in msg) || msg.kind !== "result") return false
    if (!("id" in msg) || typeof msg.id !== "number" || !("sessionId" in msg) || msg.sessionId !== session.sessionId)
      return true
    const entry = pending.get(msg.id)
    if ("error" in msg && typeof msg.error === "string" && msg.error) entry?.finish(msg.error)
    else if ("value" in msg) entry?.finish(undefined, msg.value)
    return true
  }
  function close() {
    closed = true
    for (const entry of pending.values()) entry.finish("The Changes tab switched.")
  }
  return { request, receive, close }
}
