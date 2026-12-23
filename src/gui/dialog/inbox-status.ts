import type { PullRequests } from "../../rpc/github-types"

type Problem = {
  key: "prs.loading" | "prs.loggedOut" | "prs.failed" | "prs.refreshFailed"
  message?: string
  /** The one list that failed, instead of a message. */
  list?: "prs.step.requested"
}
type Reads = {
  prs: PullRequests | undefined
  /** The first read, or a retry after one that failed, is under way. */
  loading: boolean
  /** Neither list is being read. Left out where that isn't known. */
  settled?: boolean
  refreshError?: string
}

/**
 * What the Inbox can't show of the pull requests, as a text key, so that an empty one isn't taken for a clear one.
 * Without gh there is nothing to miss.
 */
export function inboxPrStatus({ prs, loading, settled, refreshError }: Reads): Problem | undefined {
  if (prs?.status === "ok") {
    if (refreshError !== undefined) return { key: "prs.refreshFailed", message: refreshError }
    return settled && !prs.requested ? { key: "prs.failed", list: "prs.step.requested" } : undefined
  }
  if (loading) return { key: "prs.loading" }
  if (prs?.status === "logged-out") return { key: "prs.loggedOut" }
  if (prs?.status === "error") return { key: "prs.failed", message: prs.message?.trim().split("\n")[0] }
  return undefined
}
