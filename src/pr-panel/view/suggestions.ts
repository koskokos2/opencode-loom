import type { Context } from "@opencode/plugin/gui"
import { suggestionsOf } from "../../github-markdown"
import type { ReviewThread } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import { suggestionTarget } from "../thread-text"
import type { Details } from "../types"
import { clicked } from "./clicked"
import { lostReply, reportUnconfirmed } from "./failure"
import { startWrite } from "./running"

export type SuggestionsDeps = {
  ask: (currentPr: Details, threads: readonly ReviewThread[], mode?: "assess" | "fix") => void
  closedOrMerged: () => boolean
  ctx: Context
  deps: PrPanelDeps
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  markThreadsSeen: (threads: readonly ReviewThread[]) => void
  pr: () => Details | undefined
}

export function createSuggestions(input: SuggestionsDeps) {
  const { ask, closedOrMerged, ctx, deps, load, markThreadsSeen, pr } = input

  type ThreadComment = ReviewThread["comments"][number]
  const commitSuggestion = async (
    shown: Details,
    shownThread: ReviewThread,
    comment: ThreadComment,
    target: { start: number; lines: string[] },
    replacement: string[],
  ) => {
    const currentPr = clicked(shown)
    const thread = clicked(shownThread)
    const rpc = deps.rpc()
    if (!rpc) return
    // GitHub credits the reviewer the same way when you commit a suggestion there.
    const coAuthor =
      comment.authorId && !comment.isBot && comment.author !== currentPr.viewer
        ? `\n\nCo-authored-by: ${comment.author} <${comment.authorId}+${comment.author}@users.noreply.github.com>`
        : ""
    const fail = (output: string) =>
      reportUnconfirmed(ctx, output, load) ||
      ctx.toast.show({
        variant: "error",
        title: ctx.t("pr.suggestionFailed"),
        description: output,
        actions: [{ label: ctx.t("pr.fixWithAgent"), run: () => ask(currentPr, [thread], "fix") }],
      })
    const written = startWrite(currentPr)
    try {
      const result = await rpc.githubCommitSuggestion({
        repo: currentPr.repo,
        branch: currentPr.branch,
        path: thread.path,
        startLine: target.start,
        endLine: target.start + target.lines.length - 1,
        original: target.lines,
        replacement,
        message: `Apply suggestion from @${comment.author}${coAuthor}`,
      })
      if (!result.ok) {
        fail(result.output)
        return
      }
      markThreadsSeen([thread])
      ctx.toast.show({ title: ctx.t("pr.suggestionCommitted") })
      await load()
    } catch (cause) {
      fail(lostReply(cause))
    } finally {
      written()
    }
  }
  // Committing on GitHub needs the lines the suggestion replaces to still be where the thread is, push access, and
  // a branch in this repository; anything else goes through Fix, whose prompt spells the suggestion out as a diff.
  const suggestionContext = (currentPr: Details, thread: ReviewThread, comment: ThreadComment) => {
    if (!suggestionsOf(comment.body).length) return undefined
    const target = suggestionTarget(thread)
    const committable =
      target?.atHead && !currentPr.fork && currentPr.merge?.canMerge && !comment.pending && !closedOrMerged()
    return {
      path: thread.path,
      ...(target ? { target: { start: target.start, lines: target.lines } } : {}),
      ...(committable
        ? { commit: (replacement: string[]) => commitSuggestion(currentPr, thread, comment, target, replacement) }
        : {}),
    }
  }

  const toggleTask = async (comment: { id: string; body: string }, index: number, checked: boolean) => {
    const rpc = deps.rpc()
    const currentPr = pr()
    if (!rpc || !currentPr) return false
    /** Returns whether it already reads the PR again. */
    const fail = (output: string) => {
      const reported = reportUnconfirmed(ctx, output, load)
      if (!reported) ctx.toast.show({ variant: "error", title: ctx.t("pr.taskFailed"), description: output })
      return reported
    }
    const written = startWrite(currentPr)
    try {
      const result = await rpc.githubSetCommentTask({
        id: comment.id,
        index,
        checked,
        expected: comment.body,
      })
      if (!result.ok) {
        if (!fail(result.output)) void load()
        return false
      }
      await load()
      return true
    } catch (cause) {
      fail(lostReply(cause))
      return false
    } finally {
      written()
    }
  }
  return { suggestionContext, toggleTask }
}
