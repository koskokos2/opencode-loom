import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { ReviewThread } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import type { Details, ThreadBusy } from "../types"
import type { createFailure } from "./failure"

export type ThreadActionsDeps = {
  busyThreads: Partial<Record<string, ThreadBusy>>
  ctx: Context
  deps: PrPanelDeps
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  markThreadsSeen: (threads: readonly ReviewThread[]) => void
  polishingReply: Accessor<boolean>
  pr: () => Details | undefined
  replyBody: Accessor<string>
  replyingId: Accessor<string | undefined>
  setBusyThreads: SetStoreFunction<Partial<Record<string, ThreadBusy>>>
  setPrStore: SetStoreFunction<{ data?: Details }>
  setReplyBody: Setter<string>
  setReplyingId: Setter<string | undefined>
}

export function createThreadActions(input: ThreadActionsDeps) {
  const {
    busyThreads,
    ctx,
    deps,
    failure,
    load,
    markThreadsSeen,
    polishingReply,
    pr,
    replyBody,
    replyingId,
    setBusyThreads,
    setPrStore,
    setReplyBody,
    setReplyingId,
  } = input
  const prName = (currentPr: Details) => `pull request ${currentPr.repo}#${currentPr.number}`
  const threadPlace = (thread: ReviewThread) => `${thread.path}:${thread.line}${thread.outdated ? " (outdated)" : ""}`
  const threadStart = (thread: ReviewThread) => {
    const first = thread.comments.at(0)
    return first ? `@${first.author} (${first.url}):\n${first.body.trim()}` : ""
  }
  // GitHub has confirmed the change, so it shows now rather than after the reload that follows.
  const showResolved = (threadId: string, resolved: boolean) =>
    setPrStore("data", "threads", (thread) => thread.id === threadId, "resolved", resolved)

  const toggleResolve = async (thread: ReviewThread) => {
    const rpc = deps.rpc()
    const currentPr = pr()
    if (!rpc || !currentPr || busyThreads[thread.id]) return
    markThreadsSeen([thread])
    setBusyThreads(thread.id, "resolve")
    const verb = thread.resolved ? "unresolve" : "resolve"
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `${verb} the review thread at ${threadPlace(thread)} in ${prName(currentPr)}`,
      source: `Loom's pull request panel: ${thread.resolved ? "Unresolve" : "Resolve"}`,
      command: `gh api graphql (${verb}ReviewThread mutation, threadId ${thread.id})`,
      details: [{ label: "Thread's first comment", text: threadStart(thread) }],
    })
    try {
      const result = await rpc.githubResolveThread({
        threadId: thread.id,
        resolved: !thread.resolved,
      })
      if (!result.ok) {
        fail(result.output)
        return
      }
      showResolved(thread.id, !thread.resolved)
      void load()
    } catch (cause) {
      fail(String(cause))
    } finally {
      setBusyThreads(thread.id, undefined)
    }
  }

  const submitReply = async (currentPr: Details, thread: ReviewThread, resolveAfter = false) => {
    const rpc = deps.rpc()
    const body = replyBody().trim()
    if (!rpc || !body || !thread.replyTo || busyThreads[thread.id] || polishingReply()) return
    const thenResolve = resolveAfter && !thread.resolved
    setBusyThreads(thread.id, thenResolve ? "reply-resolve" : "reply")
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `post the reply below on the review thread at ${threadPlace(thread)} in ${prName(currentPr)}${thenResolve ? ", then resolve the thread" : ""}`,
      source: `Loom's pull request panel: ${thenResolve ? "Reply and resolve" : "Reply"}`,
      command: `gh api repos/${currentPr.repo}/pulls/${currentPr.number}/comments/${thread.replyTo}/replies -f body=<reply>`,
      details: [
        { label: "Thread's first comment", text: threadStart(thread) },
        { label: "My reply", text: body },
      ],
    })
    try {
      const result = await rpc.githubReplyThread({
        repo: currentPr.repo,
        number: currentPr.number,
        replyTo: thread.replyTo,
        body,
      })
      if (!result.ok) {
        fail(result.output)
        return
      }
      if (thenResolve) {
        const resolved = await rpc.githubResolveThread({ threadId: thread.id, resolved: true })
        if (!resolved.ok) {
          failure(ctx.t("pr.actionFailed"), currentPr, {
            action: `resolve the review thread at ${threadPlace(thread)} in ${prName(currentPr)}`,
            source: "Loom's pull request panel: Reply and resolve",
            command: `gh api graphql (resolveReviewThread mutation, threadId ${thread.id})`,
            details: [
              { label: "Already done", text: "my reply below was posted; only resolving the thread failed" },
              { label: "My reply", text: body },
            ],
          })(resolved.output)
        } else showResolved(thread.id, true)
      }
      // The reply box may have moved to another thread while this one was posting; that draft stays.
      if (replyingId() === thread.id) {
        setReplyingId(undefined)
        setReplyBody("")
      }
      await load({ absorbThread: thread.id })
    } catch (cause) {
      fail(String(cause))
    } finally {
      setBusyThreads(thread.id, undefined)
    }
  }
  return { prName, submitReply, toggleResolve }
}
