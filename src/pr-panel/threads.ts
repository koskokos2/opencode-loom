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
