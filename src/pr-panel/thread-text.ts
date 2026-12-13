import { type HunkLine, hunkLines, hunkRange, suggestionsOf } from "../github-markdown"
import type { ReviewThread } from "../rpc/github-types"

const HUNK_TAIL_LINES = 3

/** Extracts the trailing lines of a GitHub diffHunk with their line numbers for inline thread context. */
export const parseHunkTail = (hunk: string): HunkLine[] => (hunk ? hunkLines(hunk).slice(-HUNK_TAIL_LINES) : [])

/**
 * The lines a suggestion in `thread` replaces, read from the diff hunk it was made on. `start` numbers them as at the
 * PR's head while the thread is current (`atHead`), otherwise as they were when the thread was made.
 */
export const suggestionTarget = (thread: ReviewThread) => {
  if (thread.leftSide || !thread.originalLine) return undefined
  const lines = hunkRange(thread.diffHunk, thread.originalStartLine ?? thread.originalLine, thread.originalLine)
  if (!lines) return undefined
  const current = thread.outdated ? undefined : (thread.startLine ?? thread.line)
  const atHead = current !== undefined && thread.line - current + 1 === lines.length
  return { start: atHead ? current : (thread.originalStartLine ?? thread.originalLine), lines, atHead }
}

// Suggestion blocks spelled out for the model, which otherwise sees only the replacement text.
const suggestionText = (thread: ReviewThread, body: string) => {
  const target = suggestionTarget(thread)
  return suggestionsOf(body)
    .map((lines) => {
      const range = target ? `lines ${target.start}-${target.start + target.lines.length - 1}` : "the commented lines"
      const when = target && !target.atHead ? " as they were when the comment was made" : ""
      const diff = [...(target?.lines ?? []).map((line) => `-${line}`), ...lines.map((line) => `+${line}`)]
      return `This comment is a GitHub suggested change: it replaces ${range} of ${thread.path}${when} with the suggestion block's content. As a diff:\n\`\`\`diff\n${diff.join("\n")}\n\`\`\``
    })
    .join("\n\n")
}

// The commands an agent needs to reply to and resolve a thread through the `gh` CLI.
export const handles = (pr: { repo: string; number: number }, thread: ReviewThread) =>
  [
    `Reply: gh api repos/${pr.repo}/pulls/${pr.number}/comments/${thread.replyTo}/replies -f body='<reply>'`,
    `Resolve: gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "${thread.id}"}) { thread { isResolved } } }'`,
  ].join("\n")

// The thread as the model reads it, inside a quote: where it is, then each comment with its author.
export const threadText = (thread: ReviewThread) =>
  [
    `File: ${thread.path}${thread.line ? `:${thread.line}` : ""}${thread.outdated ? " (outdated: the code has changed since)" : ""}`,
    ...thread.comments.flatMap((comment, index) => [
      [`@${comment.author} (${comment.url}):\n${comment.body.trim()}`, suggestionText(thread, comment.body)]
        .filter(Boolean)
        .join("\n\n"),
      ...(index === 0 && thread.earlier
        ? [`(${thread.earlier.count} earlier replies left out here; read them on GitHub if they matter.)`]
        : []),
    ]),
  ].join("\n\n")
