import { waitingForViewer } from "../review-threads"
import type { PullRequestDetails, ReviewThread } from "../rpc/github-types"

type Details = NonNullable<PullRequestDetails["pr"]>

// GitHub's clock and this machine's can disagree by a little.
export const STARTED_SKEW_MS = 60_000
export const threadWaitsForViewer = (pr: Details, thread: ReviewThread) =>
  !!pr.viewer &&
  waitingForViewer(
    {
      resolved: thread.resolved,
      comments: thread.comments.map((comment) => ({
        byViewer: comment.author === pr.viewer,
        pending: comment.pending,
      })),
    },
    pr.viewerIsAuthor,
  )

/** Whether anyone but the viewer replied after the last comment of the thread as it was shown. */
export const othersReplied = (viewer: string | undefined, now: ReviewThread, shown: ReviewThread) => {
  const known = new Set(shown.comments.map((comment) => comment.id))
  const last = Math.max(...now.comments.map((comment, index) => (known.has(comment.id) ? index : -1)))
  return now.comments.slice(last + 1).some((comment) => comment.author !== viewer)
}
