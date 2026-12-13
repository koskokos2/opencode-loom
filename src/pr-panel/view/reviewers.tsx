import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { type CardLine, reviewerMark } from "../reviewer-card"
import type { PrReviewer } from "../../rpc/github-types"
import { relative } from "../format"

export type ReviewersDeps = {
  ctx: Context
  now: Accessor<number>
  ui: Ui
}

export function createReviewers(deps: ReviewersDeps) {
  const { ctx, now, ui } = deps

  const reviewerIcon = (state: PrReviewer["state"]) => (
    <svg
      class="wpr-rev-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width={state === "approved" || state === "changes" ? 2 : 1.5}
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      {state === "approved" ? (
        <path d="M3 8.5l3.2 3.2L13 4.5" />
      ) : state === "changes" ? (
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      ) : state === "dismissed" ? (
        <circle cx="8" cy="8" r="5.5" />
      ) : state === "commented" ? (
        <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
      ) : (
        <>
          <circle cx="8" cy="8" r="6" />
          <path d="M8 4.8V8l2.2 1.4" />
        </>
      )}
    </svg>
  )
  const reviewerGlyph = (kind: ReturnType<typeof reviewerMark>, reviewer?: PrReviewer) => (
    <span
      class="wpr-rev-glyph"
      data-state={kind}
      data-uncounted={reviewer?.uncounted ? "" : undefined}
      aria-hidden="true"
    >
      {kind === "code-owner" ? <ui.Icon name="lock" size="small" class="wpr-rev-icon" /> : reviewerIcon(kind)}
    </span>
  )
  const reviewerAge = (state: string, at: number | undefined) => {
    const age = at ? relative(at, now()) : ""
    if (!age) return state
    return age === "now" ? ctx.t("pr.reviewer.justNow", { state }) : ctx.t("pr.reviewer.when", { state, age })
  }
  const reviewerText = (line: CardLine) =>
    line.count !== undefined ? ctx.plural(line.key, line.count) : reviewerAge(ctx.t(line.key, line.vars), line.at)
  // The narrow reviewer summary counts and lists whoever holds the PR up first.
  const SUMMARY_ORDER: ReturnType<typeof reviewerMark>[] = [
    "changes",
    "code-owner",
    "pending",
    "commented",
    "dismissed",
    "approved",
  ]
  const reviewerSummary = (reviewers: PrReviewer[]) =>
    SUMMARY_ORDER.map((kind) => ({ kind, count: reviewers.filter((r) => reviewerMark(r) === kind).length })).filter(
      (part) => part.count > 0,
    )
  const SUMMARY_LABEL: Record<ReturnType<typeof reviewerMark>, string> = {
    changes: "pr.reviewer.changes",
    "code-owner": "pr.reviewer.codeOwner",
    pending: "pr.reviewer.pending",
    commented: "pr.reviewer.commented",
    dismissed: "pr.reviewer.dismissed",
    approved: "pr.reviewer.approved",
  }
  const summaryLabel = (reviewers: PrReviewer[]) =>
    reviewerSummary(reviewers)
      .map((part) => `${part.count} ${ctx.t(SUMMARY_LABEL[part.kind]).toLowerCase()}`)
      .join(", ")
  const reviewersByUrgency = (reviewers: PrReviewer[]) =>
    [...reviewers].sort((a, b) => SUMMARY_ORDER.indexOf(reviewerMark(a)) - SUMMARY_ORDER.indexOf(reviewerMark(b)))
  return { reviewerAge, reviewerGlyph, reviewerIcon, reviewersByUrgency, reviewerSummary, reviewerText, summaryLabel }
}
