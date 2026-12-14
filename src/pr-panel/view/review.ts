import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import type { createFailure } from "./failure"
import { reviewRevision, STALE_REVIEW } from "../../review-revision"
import { staleReview } from "./stale-review"

export type ReviewDeps = {
  approving: Accessor<boolean>
  convoBody: Accessor<string>
  ctx: Context
  deps: PrPanelDeps
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  polishingConvo: Accessor<boolean>
  postingConvo: Accessor<boolean>
  prName: (currentPr: Details) => string
  setApproving: Setter<boolean>
  setComposingConvo: Setter<boolean>
  setConvoBody: Setter<string>
  setPostingConvo: Setter<boolean>
}

export function createReview(input: ReviewDeps) {
  const {
    approving,
    convoBody,
    ctx,
    deps,
    failure,
    load,
    polishingConvo,
    postingConvo,
    prName,
    setApproving,
    setComposingConvo,
    setConvoBody,
    setPostingConvo,
  } = input

  const submitPrComment = async (currentPr: Details) => {
    const rpc = deps.rpc()
    const body = convoBody().trim()
    if (!rpc || !body || postingConvo() || polishingConvo()) return
    setPostingConvo(true)
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `post the comment below on the conversation of ${prName(currentPr)}`,
      source: "Loom's pull request panel: Comment",
      command: `gh api repos/${currentPr.repo}/issues/${currentPr.number}/comments -f body=<comment>`,
      details: [{ label: "My comment", text: body }],
    })
    try {
      const result = await rpc.githubCommentPullRequest({
        repo: currentPr.repo,
        number: currentPr.number,
        body,
      })
      if (!result.ok) {
        fail(result.output)
        return
      }
      setComposingConvo(false)
      setConvoBody("")
      await load()
    } catch (cause) {
      fail(String(cause))
    } finally {
      setPostingConvo(false)
    }
  }

  // Shown only when GitHub would accept it: someone else's open, non-draft PR. A server from before these fields
  // existed leaves viewerIsAuthor unset, which keeps the button hidden.
  const canApprove = (currentPr: Details) =>
    currentPr.viewerIsAuthor === false && !currentPr.draft && currentPr.state === "OPEN"
  const approved = (currentPr: Details) => currentPr.viewerReview === "APPROVED"
  const approve = async (currentPr: Details) => {
    const rpc = deps.rpc()
    if (!rpc || approving()) return
    const sha = reviewRevision(currentPr)
    if (!sha || sha !== currentPr.headSha) return staleReview(ctx, deps, currentPr, load)
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("pr.approveTitle", { number: currentPr.number }),
      description: ctx.t("pr.approveDescription", { sha: sha.slice(0, 7) }),
      confirm: ctx.t("pr.approve"),
    })
    if (!ok) return
    setApproving(true)
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `approve ${prName(currentPr)}, with no review comment`,
      source: "Loom's pull request panel: Approve",
      command: `GitHub review APPROVE on ${sha}, only if it is still the head`,
      details: [{ label: "My review before", text: currentPr.viewerReview || "none" }],
    })
    try {
      const result = await rpc.githubApprovePullRequest({
        sha,
        repo: currentPr.repo,
        number: currentPr.number,
      })
      if (!result.ok) {
        if (result.output === STALE_REVIEW) return staleReview(ctx, deps, currentPr, load)
        fail(result.output)
        return
      }
      ctx.toast.show({ variant: "success", title: ctx.t("pr.approvedToast", { number: currentPr.number }) })
      await load()
      deps.onReviewed?.()
    } catch (cause) {
      fail(String(cause))
    } finally {
      setApproving(false)
    }
  }
  return { approve, approved, canApprove, submitPrComment }
}
