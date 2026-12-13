import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import type { ReviewThread } from "../../rpc/github-types"
import { threadWaitsForViewer } from "../threads"
import type { Details, LoadError, PrTarget } from "../types"

export type StatusLabelsDeps = {
  ctx: Context
  loadError: Accessor<LoadError | undefined>
  pr: () => Details | undefined
  target: Accessor<PrTarget | undefined>
}

export function createStatusLabels(deps: StatusLabelsDeps) {
  const { ctx, loadError, pr, target } = deps
  const yourTurn = (thread: ReviewThread) => {
    const currentPr = pr()
    return !!currentPr && threadWaitsForViewer(currentPr, thread)
  }

  const errorMessage = (err: LoadError) => {
    if (err.status === "missing") return ctx.t("prs.missing")
    if (err.status === "logged-out") return ctx.t("prs.loggedOut")
    return ctx.t("pr.failed", { message: err.message?.split("\n")[0] ?? "" })
  }

  const emptyMessage = () => {
    if (!target()) return ctx.t("pr.none")
    const err = loadError()
    if (err) return errorMessage(err)
    return ctx.t("pr.loading")
  }

  const stateKind = (currentPr: Details) =>
    currentPr.state === "MERGED"
      ? "merged"
      : currentPr.state === "CLOSED"
        ? "closed"
        : currentPr.draft
          ? "draft"
          : "open"

  const stateLabel = (currentPr: Details) =>
    ctx.t(
      currentPr.state === "MERGED"
        ? "pr.merged"
        : currentPr.state === "CLOSED"
          ? "pr.closed"
          : currentPr.draft
            ? "prs.draft"
            : "pr.open",
    )

  const inlineStatus = (
    currentPr: Details,
  ): { tone: "ok" | "danger" | "warn" | "muted"; label: string } | undefined => {
    if (currentPr.state !== "OPEN") return undefined
    if (currentPr.review === "CHANGES_REQUESTED") return { tone: "danger", label: ctx.t("prs.changes") }
    if (currentPr.mergeState === "CLEAN" && currentPr.mergeable !== "CONFLICTING" && !currentPr.draft)
      return { tone: "ok", label: ctx.t("pr.readyToMerge") }
    if (currentPr.review === "APPROVED") return { tone: "ok", label: ctx.t("prs.approved") }
    if (currentPr.mergeState === "BEHIND") return { tone: "warn", label: ctx.t("pr.behindBase") }
    if (currentPr.review === "REVIEW_REQUIRED") return { tone: "muted", label: ctx.t("prs.reviewRequired") }
    return undefined
  }
  return { emptyMessage, errorMessage, inlineStatus, stateKind, stateLabel, yourTurn }
}
