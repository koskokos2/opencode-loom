/**
 * Whether an open review thread is waiting for the viewer: someone else had the last word, and it's the viewer's PR or
 * they've commented in the thread. A thread someone replied to but never resolved stops counting once the viewer has
 * the last word, and counts again when anyone else replies. `comments` are oldest first; a reply still pending in the
 * viewer's unsubmitted review isn't an answer, since nobody else can see it yet.
 */
export const waitingForViewer = (
  thread: { resolved: boolean; comments: readonly { byViewer: boolean; pending?: boolean }[] },
  viewerIsAuthor: boolean,
) => {
  const answered = thread.comments.map((comment) => comment.byViewer && !comment.pending)
  const last = answered.at(-1)
  if (thread.resolved || last === undefined || last) return false
  return viewerIsAuthor || answered.includes(true)
}
