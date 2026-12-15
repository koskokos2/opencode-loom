import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { For, Show } from "solid-js"
import { focusLeft } from "../../focus"
import { reviewerMark, reviewerNotes, reviewerStatus } from "../reviewer-card"
import { Avatar } from "../avatar"
import { relative } from "../format"
import { REVIEWERS_MENU_WIDTH } from "../layout"
import type { Details } from "../types"
import type { createMerge } from "./merge"
import type { createRequestChanges } from "./request-changes"
import type { createReview } from "./review"
import type { createReviewers } from "./reviewers"
import type { createStatusLabels } from "./status-labels"

export type WhoRowDeps = {
  approve: ReturnType<typeof createReview>["approve"]
  approved: ReturnType<typeof createReview>["approved"]
  approving: Accessor<boolean>
  canApprove: ReturnType<typeof createReview>["canApprove"]
  ctx: Context
  inlineStatus: ReturnType<typeof createStatusLabels>["inlineStatus"]
  mergePr: ReturnType<typeof createMerge>["mergePr"]
  mergeState: ReturnType<typeof createMerge>["mergeState"]
  merging: ReturnType<typeof createMerge>["merging"]
  narrow: Accessor<boolean>
  now: Accessor<number>
  requestChangesOn: ReturnType<typeof createRequestChanges>
  requestingChanges: Accessor<boolean>
  reviewerAge: ReturnType<typeof createReviewers>["reviewerAge"]
  reviewerGlyph: ReturnType<typeof createReviewers>["reviewerGlyph"]
  reviewerIcon: ReturnType<typeof createReviewers>["reviewerIcon"]
  reviewersButtonEl: () => HTMLButtonElement | undefined
  reviewersByUrgency: ReturnType<typeof createReviewers>["reviewersByUrgency"]
  reviewersMenuBox: Accessor<{ left: number; width: number }>
  reviewersOpen: Accessor<boolean>
  reviewerSummary: ReturnType<typeof createReviewers>["reviewerSummary"]
  reviewerText: ReturnType<typeof createReviewers>["reviewerText"]
  setReviewersButton: (element: HTMLButtonElement) => HTMLButtonElement
  setReviewersMenuBox: Setter<{ left: number; width: number }>
  setReviewersOpen: Setter<boolean>
  stackedActions: Accessor<boolean>
  summaryLabel: ReturnType<typeof createReviewers>["summaryLabel"]
  ui: Ui
}

export function createWhoRow(deps: WhoRowDeps) {
  const {
    approve,
    approved,
    approving,
    canApprove,
    ctx,
    inlineStatus,
    mergePr,
    mergeState,
    merging,
    narrow,
    now,
    requestChangesOn,
    requestingChanges,
    reviewerAge,
    reviewerGlyph,
    reviewerIcon,
    reviewersButtonEl,
    reviewersByUrgency,
    reviewersMenuBox,
    reviewersOpen,
    reviewerSummary,
    reviewerText,
    setReviewersButton,
    setReviewersMenuBox,
    setReviewersOpen,
    stackedActions,
    summaryLabel,
    ui,
  } = deps

  const WhoRow = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <div class="wpr-meta-row wpr-meta-who-row" data-stacked-actions={stackedActions() ? "" : undefined}>
        <span class="wpr-meta-who">
          {(() => {
            const profile = () => currentPr().authorProfile ?? {}
            const opened = () => {
              const age = relative(currentPr().created, now())
              if (!age) return ""
              return age === "now" ? ctx.t("pr.author.openedJustNow") : ctx.t("pr.author.opened", { age })
            }
            const card = (
              <span class="wpr-rev-card">
                <span class="wpr-rev-card-who">
                  <Avatar login={currentPr().author} url={profile().avatarUrl} large />
                  <span class="wpr-rev-card-names">
                    <span class="wpr-rev-card-name">{profile().name || currentPr().author}</span>
                    <Show when={profile().name}>
                      <span class="wpr-rev-card-handle">@{currentPr().author}</span>
                    </Show>
                  </span>
                </span>
                <Show when={opened()}>
                  <span class="wpr-rev-card-state">{opened()}</span>
                </Show>
                <Show when={profile().url}>
                  <span class="wpr-rev-card-hint">{ctx.t("pr.reviewer.open")}</span>
                </Show>
              </span>
            )
            return (
              <ui.Tooltip value={card} placement="bottom">
                <Show when={profile().url} fallback={<span class="wpr-meta-author">@{currentPr().author}</span>}>
                  {(url) => (
                    <button
                      type="button"
                      class="wpr-meta-author wpr-rev-link"
                      aria-label={[profile().name || currentPr().author, opened()].filter(Boolean).join(", ")}
                      onClick={() => ctx.system.openExternal(url())}
                    >
                      <span>@{currentPr().author}</span>
                    </button>
                  )}
                </Show>
              </ui.Tooltip>
            )
          })()}
          <span class="wpr-meta-sep" aria-hidden="true">
            ·
          </span>
          <span>{relative(currentPr().updated, now())}</span>
          <Show when={inlineStatus(currentPr())}>
            {(status) => (
              <>
                <span class="wpr-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span class="wpr-inline-status" data-tone={status().tone}>
                  {status().label}
                </span>
              </>
            )}
          </Show>
          <Show when={canApprove(currentPr()) || mergeState(currentPr())}>
            <span class="wpr-review-actions">
              {/* Once approved, the viewer's ✓ in the reviewer list says so and the button goes away. */}
              <Show when={canApprove(currentPr()) && !approved(currentPr())}>
                <button
                  type="button"
                  class="wpr-approve"
                  disabled={approving()}
                  aria-busy={approving()}
                  onClick={() => void approve(currentPr())}
                >
                  {!approving() && <span aria-hidden="true">✓</span>}
                  {ctx.t(approving() ? "pr.approving" : "pr.approve")}
                </button>
              </Show>
              <Show when={canApprove(currentPr())}>
                <button
                  type="button"
                  class="wpr-request-changes"
                  disabled={requestingChanges()}
                  aria-busy={requestingChanges()}
                  onClick={() => requestChangesOn(currentPr())}
                >
                  {ctx.t(requestingChanges() ? "pr.requestingChanges" : "pr.requestChanges")}
                </button>
              </Show>
              <Show when={mergeState(currentPr())}>
                {(state) => (
                  <ui.Tooltip value={state().reason ?? ctx.t("pr.mergeHint", { base: currentPr().base })}>
                    {/* A disabled button gets no pointer events, so the wrapper keeps the tooltip. */}
                    <span class="wpr-merge-wrap">
                      <button
                        type="button"
                        class="wpr-merge"
                        disabled={!!state().reason || merging()}
                        aria-busy={merging()}
                        onClick={() => mergePr(currentPr())}
                      >
                        {ctx.t(merging() ? "pr.merging" : "pr.merge")}
                      </button>
                    </span>
                  </ui.Tooltip>
                )}
              </Show>
            </span>
          </Show>
        </span>
        <Show when={currentPr().reviewers.length > 0 && !narrow()}>
          <span class="wpr-revs-inline">
            <For each={currentPr().reviewers}>
              {(reviewer) => {
                const status = () => reviewerText(reviewerStatus(reviewer))
                const extraLines = () => reviewerNotes(reviewer).map(reviewerText)
                const mark = (kind: ReturnType<typeof reviewerMark>) => reviewerGlyph(kind, reviewer)
                const card = (
                  <span class="wpr-rev-card">
                    <span class="wpr-rev-card-who">
                      <Avatar login={reviewer.login} url={reviewer.avatarUrl} large />
                      <span class="wpr-rev-card-names">
                        <span class="wpr-rev-card-name">{reviewer.name || reviewer.login}</span>
                        <Show when={reviewer.team ? reviewer.slug : reviewer.name && `@${reviewer.login}`}>
                          {(handle) => <span class="wpr-rev-card-handle">{handle()}</span>}
                        </Show>
                      </span>
                    </span>
                    <Show when={reviewer.state !== "dismissed"}>
                      <span class="wpr-rev-card-state">
                        {mark(reviewer.codeOwner && reviewer.state === "pending" ? "code-owner" : reviewer.state)}
                        {status()}
                      </span>
                    </Show>
                    <For each={extraLines()}>{(line) => <span class="wpr-rev-card-state">{line}</span>}</For>
                    <Show when={reviewer.dismissed}>
                      {(dismissed) => (
                        <span class="wpr-rev-card-state">
                          <span class="wpr-rev-glyph" data-state="dismissed" aria-hidden="true">
                            {reviewerIcon(dismissed().previous ?? "dismissed")}
                          </span>
                          {reviewerAge(
                            ctx.t(
                              dismissed().previous === "approved"
                                ? "pr.reviewer.dismissedApproval"
                                : dismissed().previous === "changes"
                                  ? "pr.reviewer.dismissedChanges"
                                  : "pr.reviewer.dismissed",
                            ),
                            dismissed().at,
                          )}
                        </span>
                      )}
                    </Show>
                    <Show when={reviewer.codeOwnerFor}>
                      {(teams) => (
                        <span class="wpr-rev-card-state">
                          {ctx.t("pr.reviewer.codeOwnerFor", { teams: teams().join(", ") })}
                        </span>
                      )}
                    </Show>
                    <Show when={reviewer.url}>
                      <span class="wpr-rev-card-hint">{ctx.t("pr.reviewer.open")}</span>
                    </Show>
                  </span>
                )
                const content = (
                  <>
                    {mark(reviewerMark(reviewer))}
                    <span>{reviewer.login}</span>
                  </>
                )
                return (
                  <ui.Tooltip value={card} placement="bottom">
                    <Show when={reviewer.url} fallback={<span class="wpr-rev-inline">{content}</span>}>
                      {(url) => (
                        <button
                          type="button"
                          class="wpr-rev-inline wpr-rev-link"
                          aria-label={`${reviewer.name || reviewer.login}, ${status()}`}
                          onClick={() => ctx.system.openExternal(url())}
                        >
                          {content}
                        </button>
                      )}
                    </Show>
                  </ui.Tooltip>
                )
              }}
            </For>
          </span>
        </Show>
        <Show when={currentPr().reviewers.length > 0 && narrow()}>
          <div
            class="wpr-revs-summary"
            onFocusOut={(event) => {
              if (focusLeft(event)) setReviewersOpen(false)
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !reviewersOpen()) return
              event.stopPropagation()
              setReviewersOpen(false)
              reviewersButtonEl()?.focus({ preventScroll: true })
            }}
          >
            <button
              ref={setReviewersButton}
              type="button"
              class="wpr-revs-summary-button"
              aria-haspopup="menu"
              aria-expanded={reviewersOpen()}
              title={summaryLabel(currentPr().reviewers)}
              aria-label={`${ctx.t("pr.reviewers")}: ${summaryLabel(currentPr().reviewers)}`}
              onClick={(event) => {
                // The summary sits wherever the author line wraps it, so the menu shifts left as far as it
                // must to stay inside the header.
                const head = event.currentTarget.closest(".wpr-head")?.getBoundingClientRect()
                const button = event.currentTarget.getBoundingClientRect()
                if (head) {
                  const width = Math.min(REVIEWERS_MENU_WIDTH, head.width - 16)
                  const overflow = button.left + width - (head.right - 8)
                  const left = -Math.max(0, Math.min(overflow, button.left - head.left - 8))
                  setReviewersMenuBox({ left, width })
                }
                setReviewersOpen((open) => !open)
              }}
            >
              <For each={reviewerSummary(currentPr().reviewers)}>
                {(part) => (
                  <span class="wpr-revs-count">
                    {reviewerGlyph(part.kind)}
                    {part.count}
                  </span>
                )}
              </For>
            </button>
            <Show when={reviewersOpen()}>
              <div
                class="wpr-menu wpr-revs-menu"
                style={{ left: `${reviewersMenuBox().left}px`, width: `${reviewersMenuBox().width}px` }}
                role="menu"
                aria-label={ctx.t("pr.reviewers")}
              >
                <For each={reviewersByUrgency(currentPr().reviewers)}>
                  {(reviewer) => (
                    <button
                      type="button"
                      role="menuitem"
                      class="wpr-revs-menu-row"
                      disabled={!reviewer.url}
                      onClick={() => {
                        setReviewersOpen(false)
                        if (reviewer.url) ctx.system.openExternal(reviewer.url)
                      }}
                    >
                      {reviewerGlyph(reviewerMark(reviewer), reviewer)}
                      <span class="wpr-revs-menu-name">{reviewer.login}</span>
                      <span class="wpr-revs-menu-state">{reviewerText(reviewerStatus(reviewer))}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    )
  }
  return WhoRow
}
