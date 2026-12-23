import type { Accessor } from "solid-js"
import type { ReviewThread } from "../../rpc/github-types"
import type { Older } from "./older"

export type EarlierCommentsDeps = {
  fresh: Accessor<ReadonlySet<string>>
  older: Older
}

export function createEarlierComments({ fresh, older }: EarlierCommentsDeps) {
  const freshIn = (thread: ReviewThread) => thread.comments.filter((comment) => fresh().has(comment.url)).length
  const earlierOf = (thread: ReviewThread) => (thread.earlier ? (older.earlierReplies(thread.id)?.items ?? []) : [])
  /** A thread's comments with the earlier replies loaded so far, as one list so that none is drawn anew when it moves. */
  const commentsOf = (thread: ReviewThread) => {
    const earlier = earlierOf(thread)
    if (earlier.length === 0) return thread.comments
    const ids = new Set(thread.comments.map((comment) => comment.id))
    return [
      ...thread.comments.slice(0, 1),
      ...earlier.filter((comment) => !ids.has(comment.id)),
      ...thread.comments.slice(1),
    ]
  }
  const earlierLeft = (thread: ReviewThread) => (thread.earlier ? thread.earlier.count - earlierOf(thread).length : 0)
  const loadingEarlier = (thread: ReviewThread) => older.loadingEarlier(thread.id)
  const canLoadEarlier = (thread: ReviewThread) => {
    const entry = older.earlierReplies(thread.id)
    return (
      earlierLeft(thread) > 0 && (!entry || !!entry.more || entry.spare.length > 0 || older.loadingEarlier(thread.id))
    )
  }
  const loadEarlier = (thread: ReviewThread) => older.loadEarlier(thread.id)
  return { canLoadEarlier, commentsOf, earlierLeft, freshIn, loadEarlier, loadingEarlier }
}
