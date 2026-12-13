import type { PrReviewer } from "../rpc/github-types"

/** A line of text on a reviewer's hover card, as a translation key with its values. */
export type CardLine = { key: string; vars?: Record<string, string | number>; count?: number; at?: number }

/** The status line of a reviewer's hover card. A dismissed review gets its own line instead. */
export function reviewerStatus(reviewer: PrReviewer): CardLine {
  if (reviewer.codeOwner && reviewer.state === "pending") {
    const reason = reviewer.codeOwnerReason
    if (reason?.kind === "commented") return { key: "pr.reviewer.codeOwnerCommented", vars: { login: reason.by } }
    if (reason?.kind === "dismissed") return { key: "pr.reviewer.codeOwnerAgain" }
    if (reason?.kind === "draft") return { key: "pr.reviewer.codeOwnerDraft" }
    if (reason?.kind === "needed") return { key: "pr.reviewer.codeOwnerNeeded" }
    return { key: reviewer.team ? "pr.reviewer.teamCodeOwner" : "pr.reviewer.codeOwner" }
  }
  if (reviewer.team && reviewer.state === "pending") return { key: "pr.reviewer.teamPending" }
  return { key: `pr.reviewer.${reviewer.state}`, ...(reviewer.at ? { at: reviewer.at } : {}) }
}

/**
 * Lines under the status: a new request while their review still counts, a code owner review still needed from
 * someone whose status line doesn't say so, and how many changed files an outstanding owner owns.
 */
export function reviewerNotes(reviewer: PrReviewer): CardLine[] {
  return [
    ...(reviewer.uncounted
      ? [{ key: reviewer.state === "changes" ? "pr.reviewer.uncountedChanges" : "pr.reviewer.uncountedApproval" }]
      : []),
    ...(reviewer.rerequested ? [{ key: "pr.reviewer.rerequested" }] : []),
    ...(reviewer.codeOwner && (reviewer.state === "commented" || reviewer.state === "dismissed")
      ? [{ key: "pr.reviewer.codeOwnerNeeded" }]
      : []),
    ...(reviewer.ownedFiles ? [{ key: "pr.reviewer.ownedFiles", count: reviewer.ownedFiles }] : []),
  ]
}

/**
 * The mark in front of a reviewer in the list. An outstanding code owner review shows a lock unless their own review
 * still approves or blocks; a re-requested reviewer otherwise keeps the dismissed mark until they review again.
 */
export function reviewerMark(reviewer: PrReviewer): PrReviewer["state"] | "code-owner" {
  if (reviewer.codeOwner && reviewer.state !== "approved" && reviewer.state !== "changes") return "code-owner"
  return reviewer.state === "pending" && reviewer.dismissed ? "dismissed" : reviewer.state
}
