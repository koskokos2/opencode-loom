import type { PageSession } from "./page-channel"

type Method =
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
type Pending = { finish: (error?: string, value?: unknown) => void }

export function pageReads(session: PageSession) {
  let next = 0
  let closed = false
  const pending = new Map<number, Pending>()
  function request(method: Method, input: unknown, signal?: AbortSignal) {
    return new Promise<unknown>((resolve, reject) => {
      if (closed || signal?.aborted) return reject(new Error("Changes request cancelled."))
      if (pending.size >= 12) return reject(new Error("Too many pending reads."))
      const id = ++next
      const sessionId = session.sessionId
      const abort = () => {
        session.send({ kind: "cancel", sessionId, id })
        finish("Changes request cancelled.")
      }
      const timer = window.setTimeout(
        abort,
        [
          "githubCommentLines",
          "checkShipping",
          "gitStage",
          "gitUnstage",
          "gitRevert",
          "gitApplyPatch",
          "gitDraftCommit",
          "gitCommit",
        ].includes(method)
          ? 300000
          : 30000,
      )
      function finish(error?: string, value?: unknown) {
        if (!pending.delete(id)) return
        window.clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        if (error) reject(new Error(error))
        else resolve(value)
      }
      pending.set(id, { finish })
      signal?.addEventListener("abort", abort, { once: true })
      if (!session.send({ kind: "read", method, input, sessionId, id })) finish("Changes is unavailable.")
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
