import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { PullRequestStatuses, ReviewPrItem, ReviewPrSearch } from "../../rpc/github-types"
import type { GuiContext, LoomClient } from "../plugin-context"
import type { PrStepState } from "../pr-types"
import { ScrollingText } from "../scrolling-text"

const REVIEW_SEARCH_DEBOUNCE_MS = 250

export type PrStepDeps = {
  backFromPrStep: () => void
  ClearSearch: (props: { set: (value: string) => void }) => JSX.Element
  ctx: GuiContext
  EmptyState: (props: { children: JSX.Element; actions?: JSX.Element }) => JSX.Element
  gitRpc: () => LoomClient | undefined
  noCheckoutKey: Accessor<boolean>
  NoCheckoutToggle: (props: { pressed: boolean; onToggle: () => void }) => JSX.Element
  PrUpdated: (props: { updated: number }) => JSX.Element
  ReviewPrMark: (props: {
    pr: { repo: string; number: number; title: string; url: string; branch: string; base?: string; draft: boolean }
    review?: string
    state?: "open" | "merged" | "closed"
  }) => JSX.Element
  setPrStep: Setter<PrStepState | undefined>
  ui: Ui
  wantsNoCheckout: (event?: MouseEvent) => boolean
}

export function createPrStep(deps: PrStepDeps) {
  const {
    backFromPrStep,
    ClearSearch,
    ctx,
    EmptyState,
    gitRpc,
    noCheckoutKey,
    NoCheckoutToggle,
    PrUpdated,
    ReviewPrMark,
    setPrStep,
    ui,
    wantsNoCheckout,
  } = deps

  const PrStep = (props: { step: PrStepState; end?: JSX.Element }) => {
    const [query, setQuery] = createSignal("")
    const [result, setResult] = createSignal<ReviewPrSearch>()
    const [loading, setLoading] = createSignal(true)
    let generation = 0
    // Enter pressed before the search for the latest text returned (say, right after pasting a URL) picks its first
    // reviewable result once it arrives.
    let submitPending = false
    // A merged or closed PR has nothing left to review, so it's listed but can't be checked out.
    const reviewable = (item: ReviewPrItem) => item.state === "open"
    const [noCheckoutPinned, setNoCheckoutPinned] = createSignal(false)
    const noCheckout = () => noCheckoutKey() || noCheckoutPinned()
    const pick = (item: ReviewPrItem | undefined, event?: MouseEvent) => {
      if (!item || !reviewable(item) || props.step.picked) return
      setPrStep({ ...props.step, picked: item })
      props.step.resolve({ pr: item, noCheckout: noCheckout() || wantsNoCheckout(event) })
    }
    createEffect(() => {
      const text = query()
      const current = ++generation
      submitPending = false
      setLoading(true)
      const timer = setTimeout(
        () =>
          void props.step
            .search(text)
            .catch((cause: unknown): ReviewPrSearch => ({
              status: "error",
              message: cause instanceof Error ? cause.message : String(cause),
              items: [],
            }))
            .then((next) => {
              if (current !== generation) return
              setResult(next)
              setLoading(false)
              if (submitPending) pick(next.items.find(reviewable))
              void fillReviews(next, current)
            }),
        text.trim() ? REVIEW_SEARCH_DEBOUNCE_MS : 0,
      )
      onCleanup(() => clearTimeout(timer))
    })
    // Review decisions are GitHub's slowest field, so they're asked for after the rows show, and kept by PR id apart
    // from the results so filling them in doesn't rebuild the rows.
    const [reviews, setReviews] = createSignal<Record<string, string>>({})
    const fillReviews = async (found: ReviewPrSearch, current: number) => {
      const ids = found.items.flatMap((item) => (item.id && reviewable(item) ? [item.id] : []))
      const rpc = gitRpc()
      if (ids.length === 0 || !rpc) return
      const statuses = (await rpc.githubPullRequestStatuses({ ids }).catch(() => undefined)) as
        PullRequestStatuses | undefined
      if (!statuses || current !== generation) return
      const next = { ...reviews() }
      for (const [id, status] of Object.entries(statuses.statuses)) next[id] = status.review
      setReviews(next)
    }
    const status = (): { message: JSX.Element; actions?: JSX.Element } | undefined => {
      const value = result()
      if (!value || (loading() && value.items.length === 0))
        return {
          message: (
            <>
              <ui.Loader size="small" /> {ctx.t("prs.loading")}
            </>
          ),
        }
      if (value.status === "missing") return { message: ctx.t("prs.missing") }
      if (value.status === "logged-out") return { message: ctx.t("prs.loggedOut") }
      if (value.status === "no-repo") return { message: ctx.t("review.noRepo") }
      if (value.status === "mismatch")
        return { message: ctx.t("review.mismatch", { other: value.message ?? "", repo: value.repo ?? "" }) }
      if (value.status === "error")
        return { message: ctx.t("prs.failed", { message: value.message?.split("\n")[0] ?? "" }) }
      if (value.items.length > 0) return undefined
      if (query().trim()) return { message: ctx.t("prs.noMatch"), actions: <ClearSearch set={setQuery} /> }
      return { message: ctx.t("review.none") }
    }
    let root: HTMLDivElement | undefined
    onMount(() => requestAnimationFrame(() => root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()))
    return (
      <div class="wts" ref={root}>
        <div class="wla-step-head">
          <ui.IconButton
            icon="chevron-left"
            size="small"
            variant="ghost-muted"
            label={ctx.t("review.back")}
            onClick={backFromPrStep}
          />
          <span class="wla-step-title">{ctx.t("review.title", { folder: props.step.folder })}</span>
          <span class="wts-tabs-end">
            <Show when={props.step.picked || (loading() && result())}>
              <span class="wts-spinner" aria-hidden="true" />
            </Show>
            {props.end}
          </span>
        </div>
        <div class="wts-search">
          <div class="wts-search-field">
            <ui.TextInput
              type="search"
              label={ctx.t("review.search")}
              placeholder={ctx.t("review.search")}
              value={query()}
              onInput={setQuery}
              onSubmit={() => {
                if (loading()) submitPending = true
              }}
              autofocus
            />
            <span class="wts-search-end">
              <NoCheckoutToggle
                pressed={noCheckout()}
                onToggle={() => {
                  setNoCheckoutPinned(!noCheckoutPinned())
                  root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
                }}
              />
            </span>
          </div>
        </div>
        <Show when={!status()} fallback={<EmptyState actions={status()?.actions}>{status()?.message}</EmptyState>}>
          <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("review.search")}>
            <For each={result()?.items ?? []}>
              {(item) => (
                <button
                  type="button"
                  role="option"
                  class="wts-row wts-pr-row"
                  disabled={!reviewable(item) || !!props.step.picked}
                  data-closed={reviewable(item) ? undefined : ""}
                  onClick={(event) => {
                    // Enter while a newer search is still running waits for its results instead of taking a stale row.
                    if (loading() && event.detail === 0) submitPending = true
                    else pick(item, event)
                  }}
                >
                  <ReviewPrMark pr={item} review={item.id ? reviews()[item.id] : undefined} state={item.state} />
                  <span class="wts-stack">
                    <ScrollingText text={item.title} ellipsis="end" />
                    <span class="wts-subtext wts-pr-line">
                      <span>#{item.number}</span>
                      <Show when={item.state !== "open"}>
                        <span class="wts-pr-state" data-state={item.state}>
                          {ctx.t(item.state === "merged" ? "review.merged" : "review.closed")}
                        </span>
                        <span>{ctx.t(item.state === "merged" ? "review.mergedHint" : "review.closedHint")}</span>
                      </Show>
                      <Show when={item.state === "open"}>
                        <Show when={item.fork}>
                          <span class="wts-pr-fork">{ctx.t("review.fork")}</span>
                        </Show>
                        <span>{ctx.t("prs.by", { author: item.author })}</span>
                      </Show>
                    </span>
                  </span>
                  <PrUpdated updated={item.updated} />
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    )
  }
  return PrStep
}
