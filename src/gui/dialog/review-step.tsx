import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createSignal, For, onMount, Show } from "solid-js"
import type { BranchPullRequest } from "../../rpc/github-types"
import { basename } from "../paths"
import type { GuiContext } from "../plugin-context"
import type { ReviewCandidate, ReviewStepState, ReviewTarget } from "../pr-types"

export type ReviewStepDeps = {
  backFromReviewStep: () => void
  branchPr: (directory: string) => BranchPullRequest | undefined
  ctx: GuiContext
  endReviewStep: (target: ReviewTarget | undefined) => void
  noCheckoutKey: Accessor<boolean>
  NoCheckoutToggle: (props: { pressed: boolean; onToggle: () => void }) => JSX.Element
  PrMark: (props: { pr: BranchPullRequest; reviewOnly?: boolean }) => JSX.Element
  prSummary: (pr: BranchPullRequest, directory?: string, showRepo?: boolean) => string
  PrTooltip: (props: { pr: BranchPullRequest; directory?: string; showRepo?: boolean }) => JSX.Element
  ui: Ui
  wantsNoCheckout: (event?: MouseEvent) => boolean
}

export function createReviewStep(deps: ReviewStepDeps) {
  const {
    backFromReviewStep,
    branchPr,
    ctx,
    endReviewStep,
    noCheckoutKey,
    NoCheckoutToggle,
    PrMark,
    prSummary,
    PrTooltip,
    ui,
    wantsNoCheckout,
  } = deps

  const ReviewStep = (props: { step: ReviewStepState; end?: JSX.Element }) => {
    const [search, setSearch] = createSignal("")
    const holder = () => props.step.candidates.find((item) => item.onBranch)
    // Holding ⇧/⌥ previews the mode; the header toggle keeps it on for pointer users.
    const [noCheckoutPinned, setNoCheckoutPinned] = createSignal(false)
    // Once the PR's branch is checked out somewhere, that's where it opens; ⇧/⌥ doesn't apply.
    const noCheckout = () => (noCheckoutKey() || noCheckoutPinned()) && !holder()
    const matches = (text: string) => !search().trim() || text.toLowerCase().includes(search().trim().toLowerCase())
    const shown = () =>
      props.step.candidates.filter((item) => matches(`${basename(item.directory)} ${item.branch ?? ""}`))
    const pick = (item: ReviewCandidate, event: MouseEvent) =>
      endReviewStep(
        (noCheckout() || wantsNoCheckout(event)) && !holder()
          ? { kind: "panel", directory: item.directory }
          : // On the PR's branch with local edits, checking out again would be refused; open it as it is.
            item.onBranch && item.changes > 0
            ? { kind: "open", directory: item.directory }
            : { kind: "checkout", directory: item.directory },
      )
    const status = (item: ReviewCandidate) =>
      item.reason ??
      (item.onBranch
        ? item.changes > 0
          ? ctx.t("review.onBranchDirty")
          : ctx.t("review.onBranch")
        : item.running
          ? ctx.t("review.cleanRunning")
          : ctx.t("review.clean"))
    let root: HTMLDivElement | undefined
    onMount(() => requestAnimationFrame(() => root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()))
    return (
      <div class="wts" ref={root}>
        <div class="wla-step-head">
          <ui.IconButton
            icon="chevron-left"
            size="small"
            variant="ghost-muted"
            label={ctx.t("aliases.back")}
            onClick={backFromReviewStep}
          />
          <span class="wla-step-title">
            {ctx.t(noCheckout() ? "review.whereNoCheckout" : "review.whereTitle", { number: props.step.pr.number })}
          </span>
          <span class="wts-tabs-end">{props.end}</span>
        </div>
        <div class="wts-search">
          <div class="wts-search-field">
            <ui.TextInput
              type="search"
              label={ctx.t("review.searchFolders")}
              placeholder={ctx.t("review.searchFolders")}
              value={search()}
              onInput={setSearch}
              autofocus
            />
            <Show when={!holder()}>
              <span class="wts-search-end">
                <NoCheckoutToggle
                  pressed={noCheckout()}
                  onToggle={() => {
                    setNoCheckoutPinned(!noCheckoutPinned())
                    root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
                  }}
                />
              </span>
            </Show>
          </div>
        </div>
        <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("review.searchFolders")}>
          <For each={shown()}>
            {(item) => (
              <button
                type="button"
                role="option"
                class="wts-row wla-choice wts-review-choice"
                data-wts-key={item.directory}
                disabled={!!item.reason && !noCheckout()}
                data-review-initial={props.step.initial === item.directory ? "" : undefined}
                title={item.directory}
                onClick={(event) => pick(item, event)}
              >
                <span class="wts-stack">
                  <span class="wts-label">
                    {basename(item.directory)}
                    <Show when={item.directory === props.step.remembered}>
                      <span class="wts-review-badge">{ctx.t("review.lastUsed")}</span>
                    </Show>
                  </span>
                  <span class="wts-subtext wts-review-sub">
                    <Show when={item.branch}>
                      {(name) => (
                        <span class="wts-review-branch">
                          <Show when={branchPr(item.directory)}>
                            {(current) => (
                              <ui.Tooltip value={<PrTooltip pr={current()} directory={item.directory} />}>
                                <span
                                  class={`wts-branch-pr-${current().state}`}
                                  role="img"
                                  aria-label={prSummary(current(), item.directory)}
                                >
                                  <PrMark pr={current()} />
                                </span>
                              </ui.Tooltip>
                            )}
                          </Show>
                          <code>{name()}</code>
                        </span>
                      )}
                    </Show>
                    <Show when={!noCheckout()}>
                      <span data-tone={item.reason ? "bad" : item.onBranch ? "good" : undefined}>{status(item)}</span>
                    </Show>
                  </span>
                </span>
              </button>
            )}
          </For>
          <Show when={matches(ctx.t("review.newWorktree"))}>
            <button
              type="button"
              role="option"
              class="wts-row wla-choice wts-review-choice"
              data-wts-key="new"
              disabled={!!holder() || noCheckout()}
              data-review-initial={props.step.initial === "new" ? "" : undefined}
              onClick={() => endReviewStep({ kind: "create" })}
            >
              <span class="wts-stack">
                <span class="wts-label">{ctx.t("review.newWorktree")}</span>
                <span class="wts-subtext wts-review-sub">
                  <Show
                    when={holder()}
                    fallback={
                      <span>
                        {noCheckout()
                          ? ctx.t("review.newWorktreeNeedsCheckout")
                          : ctx.t("review.newWorktreeHint", { name: props.step.worktreeName })}
                      </span>
                    }
                  >
                    {(item) => (
                      <span data-tone="bad">{ctx.t("review.reasonHeld", { folder: basename(item().directory) })}</span>
                    )}
                  </Show>
                </span>
              </span>
            </button>
          </Show>
          <Show when={shown().length === 0 && !matches(ctx.t("review.newWorktree"))}>
            <div class="wts-status wts-empty" role="status">
              <span class="wts-empty-message">{ctx.t("dialog.noFolders")}</span>
              <span class="wts-empty-actions">
                <ui.Button size="small" variant="ghost" onClick={() => setSearch("")}>
                  {ctx.t("dialog.clearSearch")}
                </ui.Button>
              </span>
            </div>
          </Show>
        </div>
      </div>
    )
  }
  return ReviewStep
}
