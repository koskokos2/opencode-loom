import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import { UNCONFIRMED_POST } from "../../github/unconfirmed"
import { errorText } from "../../error-text"
import type { ReviewThread } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import { othersReplied } from "../threads"
import type { Details, Rpc, ThreadBusy } from "../types"
import { clicked } from "./clicked"
import { type Drafts, dropDraft } from "./drafts"
import { type createFailure, lostReply } from "./failure"
import type { createLoading } from "./loading"
import { startWrite } from "./running"

export type ThreadActionsDeps = {
  busyThreads: Partial<Record<string, ThreadBusy>>
  ctx: Context
  deps: PrPanelDeps
  drafts: Drafts
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  markThreadsSeen: (threads: readonly ReviewThread[]) => void
  polishingReply: Accessor<boolean>
  pr: () => Details | undefined
  readPr: ReturnType<typeof createLoading>["readPr"]
  setBusyThreads: SetStoreFunction<Partial<Record<string, ThreadBusy>>>
  setPrStore: SetStoreFunction<{ data?: Details }>
}

export function createThreadActions(input: ThreadActionsDeps) {
  const {
    busyThreads,
    ctx,
    deps,
    drafts,
    failure,
    load,
    markThreadsSeen,
    polishingReply,
    pr,
    readPr,
    setBusyThreads,
    setPrStore,
  } = input
  const prName = (currentPr: Details) => `pull request ${currentPr.repo}#${currentPr.number}`
  const threadPlace = (thread: ReviewThread) => `${thread.path}:${thread.line}${thread.outdated ? " (outdated)" : ""}`
  const threadStart = (thread: ReviewThread) => {
    const first = thread.comments.at(0)
    return first ? `@${first.author} (${first.url}):\n${first.body.trim()}` : ""
  }
  // GitHub has confirmed the change, so it shows now rather than after the reload that follows. The panel may have moved
  // on to a PR that hasn't loaded, and the store throws without one.
  const showResolved = (threadId: string, resolved: boolean) => {
    if (pr()) setPrStore("data", "threads", (thread) => thread.id === threadId, "resolved", resolved)
  }

  /** Why a thread can't be resolved or unresolved as it was shown, or nothing: someone may have replied since. */
  const whyNotUpdate = async (rpc: Rpc, currentPr: Details, thread: ReviewThread) => {
    try {
      const latest = await readPr(rpc, currentPr, { fresh: true, lane: "interactive" })
      if (latest.status !== "ok" || !latest.pr) return latest.message || ctx.t("pr.threadUnread")
      const now = latest.pr.threads.find((item) => item.id === thread.id)
      if (!now || now.resolved !== thread.resolved) return ctx.t("pr.threadChanged")
      return othersReplied(latest.pr.viewer, now, thread) ? ctx.t("pr.replyArrived") : undefined
    } catch (cause) {
      return errorText(cause) || ctx.t("pr.threadUnread")
    }
  }

  const toggleResolve = async (shown: ReviewThread) => {
    const rpc = deps.rpc()
    const data = pr()
    if (!rpc || !data || busyThreads[shown.id]) return
    const currentPr = clicked(data)
    const thread = clicked(shown)
    markThreadsSeen([thread])
    setBusyThreads(thread.id, "resolve")
    const written = startWrite(currentPr)
    const verb = thread.resolved ? "unresolve" : "resolve"
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `${verb} the review thread at ${threadPlace(thread)} in ${prName(currentPr)}`,
      source: `Loom's pull request panel: ${thread.resolved ? "Unresolve" : "Resolve"}`,
      command: `gh api graphql (${verb}ReviewThread mutation, threadId ${thread.id})`,
      details: [{ label: "Thread's first comment", text: threadStart(thread) }],
    })
    try {
      const refused = await whyNotUpdate(rpc, currentPr, thread)
      if (refused) {
        ctx.toast.show({ variant: "error", title: ctx.t("pr.actionFailed"), description: refused })
        await load()
        return
      }
      const result = await rpc.githubResolveThread({
        threadId: thread.id,
        resolved: !thread.resolved,
      })
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      showResolved(thread.id, !thread.resolved)
      void load()
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      setBusyThreads(thread.id, undefined)
      written()
    }
  }

  const submitReply = async (shown: Details, shownThread: ReviewThread, resolveAfter = false) => {
    const currentPr = clicked(shown)
    const thread = clicked(shownThread)
    const rpc = deps.rpc()
    const reply = drafts.current("reply")
    const body = reply?.id === thread.id ? reply.draft.text.trim() : ""
    if (!rpc || !reply || !body || !thread.replyTo || busyThreads[thread.id] || polishingReply()) return
    const { key } = reply
    const thenResolve = resolveAfter && !thread.resolved
    setBusyThreads(thread.id, thenResolve ? "reply-resolve" : "reply")
    const written = startWrite(currentPr)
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
      const refused = thenResolve && (await whyNotUpdate(rpc, currentPr, thread))
      if (refused) {
        ctx.toast.show({ variant: "error", title: ctx.t("pr.replyNotSent"), description: refused })
        await load()
        return
      }
      const result = await rpc.githubReplyThread({
        repo: currentPr.repo,
        number: currentPr.number,
        replyTo: thread.replyTo,
        body,
      })
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      if (thenResolve) {
        // The reply is posted by now, so a lost answer here mustn't leave it to be sent again.
        const resolved = await rpc
          .githubResolveThread({ threadId: thread.id, resolved: true })
          .catch((cause: unknown) => ({ ok: false, output: lostReply(cause) }))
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
      dropDraft(key)
      await load({ absorbThread: thread.id })
    } catch (cause) {
      fail(lostReply(cause, UNCONFIRMED_POST), load)
    } finally {
      setBusyThreads(thread.id, undefined)
      written()
    }
  }
  return { prName, submitReply, toggleResolve }
}
