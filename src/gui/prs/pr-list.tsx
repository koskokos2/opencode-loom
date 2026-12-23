import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createMemo, For, Show } from "solid-js"
import { prKey } from "../../pr-queue"
import type { Lane } from "../../requests"
import type { BranchPullRequest, PullRequest, PullRequests, ReviewPrItem } from "../../rpc/github-types"
import type { SprintPullRequest, SprintPullRequests, SprintTicket } from "../../rpc/linear-types"
import { relativeTime } from "../format"
import type { SignInState } from "../linear-types"
import type { MenuEntry } from "../menu-types"
import type { GuiContext } from "../plugin-context"
import type { PrView } from "../pr-types"
import { ScrollingText } from "../scrolling-text"
import type { createRefreshButton } from "./refresh-button"
import { PrNotice, prNotice } from "./pr-notice"

export type PrListDeps = {
  ClearSearch: (props: { set: (value: string) => void }) => JSX.Element
  ctx: GuiContext
  EmptyState: (props: { children: JSX.Element; actions?: JSX.Element }) => JSX.Element
  hiddenTeamKeys: Accessor<Set<string>>
  labelNow: Accessor<number>
  linearSignIn: Accessor<SignInState | undefined>
  LinearSignInControl: (props: { again?: boolean }) => JSX.Element
  linkBusy: Accessor<boolean>
  linkItem: (url: string) => ReviewPrItem | undefined
  linkLoading: (link: { url: string; known?: boolean }) => boolean
  listedBranchPr: (pr: PullRequest) => { pr: BranchPullRequest; directory?: string }
  loadPrs: (lane?: Lane) => Promise<void>
  loadSprint: (force?: boolean, poll?: boolean, lane?: Lane) => Promise<void>
  openMenu: (event: MouseEvent, items: MenuEntry[]) => void
  openPr: (pr: PullRequest) => Promise<void>
  openQueue: () => void
  openRequestedPr: (pr: PullRequest) => Promise<void> | undefined
  pastedLink: () => { repo: string; known: boolean | undefined; number: number; url: string } | undefined
  PrMark: (props: { pr: BranchPullRequest; reviewOnly?: boolean }) => JSX.Element
  prQuery: Accessor<string>
  prs: Accessor<PullRequests | undefined>
  prSegments: Accessor<PrView[]>
  prsLoadedAt: Accessor<number>
  prsLoading: Accessor<boolean>
  prsRefreshError: Accessor<string | undefined>
  prSummary: (pr: BranchPullRequest, directory?: string, showRepo?: boolean) => string
  PrTooltip: (props: { pr: BranchPullRequest; directory?: string; showRepo?: boolean }) => JSX.Element
  PrUpdated: (props: { updated: number }) => JSX.Element
  prView: () => PrView
  RefreshButton: ReturnType<typeof createRefreshButton>
  RemoteLinkRow: (props: { link: { repo: string; number: number; url: string } }) => JSX.Element
  reviewLink: (link: { repo: string; number: number; url: string }) => Promise<void>
  ReviewPrMark: (props: {
    pr: { repo: string; number: number; title: string; url: string; branch: string; base?: string; draft: boolean }
    review?: string
    state?: "open" | "merged" | "closed"
  }) => JSX.Element
  setPrFilter: Setter<PrView>
  setPrQuery: Setter<string>
  sprint: Accessor<SprintPullRequests | undefined>
  sprintLoadedAt: Accessor<number>
  sprintLoading: Accessor<boolean>
  sprintRefreshError: Accessor<string | undefined>
  sprintTickets: Accessor<SprintTicket[]>
  ui: Ui
  watchPrLists: (showSprint: () => boolean) => void
}

export function createPrList(deps: PrListDeps) {
  const {
    ClearSearch,
    ctx,
    EmptyState,
    hiddenTeamKeys,
    labelNow,
    linearSignIn,
    LinearSignInControl,
    linkBusy,
    linkItem,
    linkLoading,
    listedBranchPr,
    loadPrs,
    loadSprint,
    openMenu,
    openPr,
    openQueue,
    openRequestedPr,
    pastedLink,
    PrMark,
    prQuery,
    prs,
    prSegments,
    prsLoadedAt,
    prsLoading,
    prsRefreshError,
    prSummary,
    PrTooltip,
    PrUpdated,
    prView,
    RefreshButton,
    RemoteLinkRow,
    reviewLink,
    ReviewPrMark,
    setPrFilter,
    setPrQuery,
    sprint,
    sprintLoadedAt,
    sprintLoading,
    sprintRefreshError,
    sprintTickets,
    ui,
    watchPrLists,
  } = deps
  const PrList = () => {
    const filter = prView
    watchPrLists(() => filter() === "sprint")
    const listed = () => (filter() === "requested" ? prs()?.requested : filter() === "mine" ? prs()?.prs : []) ?? []
    // One row per open linked PR, most recently updated first.
    const sprintRows = createMemo(() =>
      sprintTickets()
        .flatMap((ticket) => ticket.prs.map((pr) => ({ ticket, pr })))
        .sort((a, b) => b.pr.updated - a.pr.updated),
    )
    const visibleSprint = createMemo(() => {
      const needle = prQuery().trim().toLowerCase()
      if (!needle) return sprintRows()
      return sprintRows().filter(({ ticket, pr }) =>
        `${ticket.id} ${ticket.title} ${ticket.status} ${ticket.assignee ?? ""} ${pr.repo} #${pr.number} ${pr.title} ${pr.branch} ${pr.author ?? ""}`
          .toLowerCase()
          .includes(needle),
      )
    })
    const refresh = () => (filter() === "sprint" ? loadSprint(true) : loadPrs())
    const refreshing = () =>
      filter() === "sprint" ? sprintLoading() || (sprint()?.status === "ok" && !!sprint()?.refreshing) : prsLoading()
    const refreshError = () => (filter() === "sprint" ? sprintRefreshError() : prsRefreshError())
    const visible = createMemo(() => {
      const needle = prQuery().trim().toLowerCase()
      return listed().filter(
        (pr) =>
          !needle ||
          `${pr.repo} #${pr.number} ${pr.title} ${pr.branch} ${pr.author ?? ""}`.toLowerCase().includes(needle),
      )
    })
    const retry = () => (
      <ui.Button size="small" variant="ghost" busy={refreshing()} onClick={() => void refresh()}>
        {ctx.t("prs.retry")}
      </ui.Button>
    )
    const copyLogin = () => (
      <ui.Button
        size="small"
        variant="ghost"
        onClick={() =>
          void navigator.clipboard
            .writeText("gh auth login")
            .then(() => ctx.toast.show({ variant: "success", title: ctx.t("prs.copied") }))
        }
      >
        {ctx.t("prs.copyLogin")}
      </ui.Button>
    )
    const status = (): { message: JSX.Element; actions?: JSX.Element } | undefined => {
      const result = prs()
      if (!result)
        return {
          message: (
            <>
              <ui.Loader size="small" /> {ctx.t("prs.loading")}
            </>
          ),
        }
      if (result.status === "missing") return { message: ctx.t("prs.missing"), actions: retry() }
      if (result.status === "logged-out")
        return {
          message: ctx.t("prs.loggedOut"),
          actions: (
            <>
              {copyLogin()}
              {retry()}
            </>
          ),
        }
      if (result.status === "error")
        return {
          message: ctx.t("prs.failed", { message: result.message?.split("\n")[0] ?? "" }),
          actions: retry(),
        }
      if (filter() === "sprint") return sprintStatus()
      if (result.repos.length === 0) return { message: ctx.t("prs.noRepos") }
      if (filter() === "requested" && !result.requested)
        return {
          message: prsLoading() ? (
            <>
              <ui.Loader size="small" /> {ctx.t("prs.loading")}
            </>
          ) : (
            ctx.t("prs.failed", { message: ctx.t("prs.step.requested") })
          ),
        }
      if (listed().length === 0) return { message: ctx.t(filter() === "requested" ? "prs.noneRequested" : "prs.none") }
      if (visible().length === 0) return { message: ctx.t("prs.noMatch"), actions: <ClearSearch set={setPrQuery} /> }
      return undefined
    }
    const sprintStatus = (): { message: JSX.Element; actions?: JSX.Element } | undefined => {
      const result = sprint()
      if (!result)
        return {
          message: (
            <>
              <ui.Loader size="small" /> {ctx.t("prs.sprintLoading")}
            </>
          ),
        }
      if (result.status === "unavailable") return { message: ctx.t("prs.sprintUnavailable"), actions: retry() }
      if (result.status === "needs-auth")
        return {
          message: ctx.t("prs.sprintNeedsAuth"),
          actions: (
            <Show
              when={linearSignIn()}
              fallback={
                <>
                  {<LinearSignInControl />}
                  {retry()}
                </>
              }
            >
              <LinearSignInControl />
            </Show>
          ),
        }
      if (result.status === "missing") return { message: ctx.t("prs.missing"), actions: retry() }
      if (result.status === "logged-out")
        return {
          message: ctx.t("prs.loggedOut"),
          actions: (
            <>
              {copyLogin()}
              {retry()}
            </>
          ),
        }
      if (result.status === "error")
        return {
          message: ctx.t("prs.sprintFailed", { message: result.message?.split("\n")[0] ?? "" }),
          actions: retry(),
        }
      if (result.cycles.length === 0) return { message: ctx.t("prs.sprintNoCycles") }
      if (sprintRows().length === 0) return { message: ctx.t("prs.sprintNone") }
      if (visibleSprint().length === 0)
        return { message: ctx.t("prs.noMatch"), actions: <ClearSearch set={setPrQuery} /> }
      return undefined
    }
    const sprintCycles = () => {
      const cycles = (sprint()?.cycles ?? []).filter((cycle) => !hiddenTeamKeys().has(cycle.team))
      if (cycles.length === 0) return ""
      const ends = Math.min(...cycles.map((cycle) => cycle.endsAt))
      return ctx.t("prs.sprintCycles", {
        cycles: cycles.map((cycle) => `${cycle.team} ${cycle.name}`.trim()).join(", "),
        date: new Date(ends).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      })
    }
    const updated = () => {
      const at = filter() === "sprint" ? sprintLoadedAt() : prsLoadedAt()
      if (!at) return ""
      const time = relativeTime(at, labelNow())
      return time === "now" ? ctx.t("prs.updatedNow") : ctx.t("prs.updated", { time })
    }
    // Your own PR leads with the sidebar's PR mark; the tooltip is the sidebar's card.
    const MinePrMark = (props: { pr: PullRequest }) => {
      const listedPr = () => listedBranchPr(props.pr)
      return (
        <ui.Tooltip value={<PrTooltip pr={listedPr().pr} directory={listedPr().directory} />}>
          <span
            class={`wts-pr-lead wts-branch-pr-${listedPr().pr.state}`}
            role="img"
            aria-label={prSummary(listedPr().pr, listedPr().directory)}
          >
            <PrMark pr={listedPr().pr} />
          </span>
        </ui.Tooltip>
      )
    }
    // The user's own PR opens as in Mine and anyone else's as in Review requested.
    const openSprintPr = (pr: SprintPullRequest) => {
      if ((prs()?.prs ?? []).some((mine) => prKey(mine) === prKey(pr))) return void openPr(pr)
      void openRequestedPr(pr)
    }
    const SprintRow = (props: { ticket: SprintTicket; pr: SprintPullRequest }) => {
      const pr = () => props.pr
      return (
        <button
          type="button"
          role="option"
          class="wts-row wts-pr-row wts-sprint-row"
          title={`${props.ticket.id} · ${pr().repo} #${pr().number}`}
          onClick={() => openSprintPr(pr())}
          onContextMenu={(event) =>
            openMenu(event, [
              {
                label: ctx.t("prs.openTicket", { id: props.ticket.id }),
                run: () => ctx.system.openExternal(props.ticket.url),
              },
              { label: ctx.t("agentPr.github"), run: () => ctx.system.openExternal(pr().url) },
            ])
          }
        >
          <ReviewPrMark pr={pr()} review={pr().review} />
          <span class="wts-stack">
            <ScrollingText text={props.ticket.title} ellipsis="end" />
            <span class="wts-subtext wts-pr-line">
              <span class="wts-sprint-ticket">{props.ticket.id}</span>
              <span class="wts-sprint-status" data-state={props.ticket.statusType}>
                {props.ticket.status}
              </span>
              <span>
                {pr().repo.split("/").pop()} #{pr().number}
              </span>
              <Show when={props.ticket.assignee}>{(assignee) => <span>{assignee()}</span>}</Show>
            </span>
          </span>
          <PrUpdated updated={pr().updated} />
        </button>
      )
    }
    return (
      <div class="wts">
        <div class="wts-search">
          <ui.TextInput
            type="search"
            label={ctx.t("search")}
            placeholder={ctx.t("prs.search")}
            value={prQuery()}
            onInput={setPrQuery}
          />
        </div>
        {/* Until a list has loaded, the empty state's spinner or Retry stands in for the bar. */}
        <Show when={prs()?.status === "ok"}>
          <div class="wts-pr-bar">
            <Show when={prSegments().length > 1}>
              <span class="wts-pr-seg" role="radiogroup" aria-label={ctx.t("dialog.prs")}>
                <For each={prSegments()}>
                  {(value) => (
                    <button
                      type="button"
                      role="radio"
                      class="wts-pr-seg-item"
                      aria-checked={filter() === value}
                      onClick={() => setPrFilter(value)}
                    >
                      {ctx.t(value === "mine" ? "prs.mine" : value === "requested" ? "prs.requested" : "prs.sprint")}
                      {/* The Sprint list isn't loaded until it's picked, so it has no count before then. */}
                      <Show when={value !== "sprint" || sprint()?.status === "ok"}>
                        <span class="wts-pr-seg-count">
                          {value === "sprint"
                            ? sprintRows().length
                            : ((value === "mine" ? prs()?.prs : prs()?.requested)?.length ?? 0)}
                        </span>
                      </Show>
                    </button>
                  )}
                </For>
              </span>
            </Show>
            <span class="wts-spacer" />
            <Show when={ctx.sessions.current()}>
              <ui.Tooltip value={ctx.t("prs.openPanel")}>
                <ui.IconButton
                  icon={ctx.icons.expandH}
                  size="small"
                  variant="ghost-muted"
                  label={ctx.t("prs.openPanel")}
                  onClick={openQueue}
                />
              </ui.Tooltip>
            </Show>
            <span
              class="wts-muted wts-pr-updated"
              title={filter() === "sprint" ? sprintCycles() : ctx.plural("prs.repos", prs()?.repos.length ?? 0)}
            >
              {updated()}
            </span>
            <RefreshButton
              github={filter() !== "sprint"}
              sprint={filter() === "sprint"}
              busy={refreshing()}
              onClick={() => void refresh()}
            />
          </div>
        </Show>
        <Show when={refreshError() !== undefined && prs()?.status === "ok"}>
          <div class="wts-pr-banner" role="alert">
            <span class="wts-pr-banner-text">{ctx.t("prs.refreshFailed", { message: refreshError() ?? "" })}</span>
            {retry()}
          </div>
        </Show>
        <PrNotice text={filter() !== "sprint" && refreshError() === undefined ? prNotice(prs()) : undefined} />
        <Show when={pastedLink()}>
          {(link) => (
            <Show when={link().known !== false} fallback={<RemoteLinkRow link={link()} />}>
              <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.prs")}>
                <button
                  type="button"
                  role="option"
                  class="wts-row wts-pr-row"
                  disabled={
                    linkBusy() ||
                    link().known === undefined ||
                    (!!linkItem(link().url) && linkItem(link().url)?.state !== "open")
                  }
                  data-closed={linkItem(link().url) && linkItem(link().url)?.state !== "open" ? "" : undefined}
                  onClick={() => void reviewLink(link())}
                >
                  <span class="wts-stack">
                    <span class="wts-label">
                      {ctx.t("prs.linkReview", { number: link().number })}
                      <Show when={linkItem(link().url)}>
                        {(item) => <span class="wts-pr-link-title">{item().title}</span>}
                      </Show>
                      <Show when={linkBusy() || linkLoading(link())}>
                        <span class="wts-spinner wts-pr-link-spinner" aria-label={ctx.t("prs.linkChecking")} />
                      </Show>
                    </span>
                    <span class="wts-subtext wts-pr-line">
                      <span>{link().repo}</span>
                      <Show when={linkItem(link().url)?.state !== "open" && linkItem(link().url)}>
                        {(item) => (
                          <span class="wts-pr-state" data-state={item().state}>
                            {ctx.t(item().state === "merged" ? "review.merged" : "review.closed")}
                          </span>
                        )}
                      </Show>
                      <Show when={linkItem(link().url)?.state !== "open" && linkItem(link().url)}>
                        {(item) => (
                          <span>{ctx.t(item().state === "merged" ? "review.mergedHint" : "review.closedHint")}</span>
                        )}
                      </Show>
                    </span>
                  </span>
                </button>
              </div>
            </Show>
          )}
        </Show>
        <Show
          when={!status() && !pastedLink()}
          fallback={
            <Show when={!pastedLink()}>
              <EmptyState actions={status()?.actions}>{status()?.message}</EmptyState>
            </Show>
          }
        >
          <Show
            when={filter() !== "sprint"}
            fallback={
              <div class="wts-list wts-active-list wts-pr-list" role="listbox" aria-label={ctx.t("prs.sprint")}>
                <For each={visibleSprint()}>{(row) => <SprintRow ticket={row.ticket} pr={row.pr} />}</For>
              </div>
            }
          >
            <div class="wts-list wts-active-list wts-pr-list" role="listbox" aria-label={ctx.t("dialog.prs")}>
              <For each={visible()}>
                {(pr) => (
                  <button
                    type="button"
                    role="option"
                    class="wts-row wts-pr-row"
                    title={`${pr.repo} #${pr.number}`}
                    onClick={() => {
                      if (filter() === "requested") return void openRequestedPr(pr)
                      void openPr(pr)
                    }}
                  >
                    <Show when={filter() === "mine"} fallback={<ReviewPrMark pr={pr} review={pr.review} />}>
                      <MinePrMark pr={pr} />
                    </Show>
                    <span class="wts-stack">
                      <ScrollingText text={pr.title} ellipsis="end" />
                      <span class="wts-subtext wts-pr-line">
                        <span>
                          {pr.repo.split("/").pop()} #{pr.number}
                        </span>
                        <Show when={filter() === "requested" && pr.author}>
                          {(author) => <span>{ctx.t("prs.by", { author: author() })}</span>}
                        </Show>
                      </span>
                    </span>
                    <PrUpdated updated={pr.updated} />
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    )
  }
  return PrList
}
