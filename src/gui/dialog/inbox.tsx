import { Command } from "@opencode/plugin/gui"
import { createEffect, createMemo, createSignal, For, onMount, Show, type Accessor } from "solid-js"
import type { createRunGit } from "../git/run-git"
import type { BranchPullRequest, PullRequests } from "../../rpc/github-types"
import type { createChangesWiring } from "../changes/changes-wiring"
import type { createGitState } from "../git/git-state"
import type { createPrLinks } from "../prs/pr-links"
import type { createBranchPrs } from "../prs/branch-prs"
import type { createPrActions } from "../prs/pr-actions"
import type { PrLoads } from "../prs/pr-loads"
import { mergeLabel, merges } from "../prs/merge-tracking"
import { type ChecksState, checksState, checksWait, noticeVersion } from "../../pr-queue"
import { basename } from "../paths"
import type { SessionRow, StripKind } from "../session-types"
import type { DialogTab } from "./dialog-types"
import { inboxPrStatus } from "./inbox-status"
import { lasting, type Rule, withSnooze } from "./snooze-rules"
import type { createMessageSearch, MessageSearchDeps } from "./message-search"
import { PrNotice, prNotice } from "../prs/pr-notice"

export type Workspace = Pick<
  MessageSearchDeps,
  "ctx" | "server" | "stores" | "labelNow" | "openMenu" | "openSession" | "gitDirectories"
> &
  Pick<ReturnType<typeof createBranchPrs>, "branchPr" | "prReadiness" | "prFacts"> &
  Pick<ReturnType<typeof createPrLinks>, "openListed" | "listedBranchPr"> & {
    currentDialog: () => { close: () => void } | undefined
    openDialog: (tab?: DialogTab) => void
    openFolderPr: ReturnType<typeof createPrActions>["openFolderPr"]
    showChanges: ReturnType<typeof createChangesWiring>["showChanges"]
    gitStates: ReturnType<typeof createGitState>["gitStates"]
    stripKindOf: (session: SessionRow) => StripKind | undefined
    prs: Accessor<PullRequests | undefined>
    collisions: Accessor<Notice[]>
  }
type InboxDeps = Workspace &
  Pick<ReturnType<typeof createRunGit>, "gitFailures"> &
  Pick<MessageSearchDeps, "activeQuery" | "setActiveQuery" | "sessionMenu"> &
  Pick<ReturnType<typeof createMessageSearch>, "ActiveList" | "allActiveSessions"> & {
    loads?: Pick<PrLoads, "prsLoading">
    prsRefreshError?: Accessor<string | undefined>
  }
type ListProps = {
  onPick?: () => void
  onTab: (tab: DialogTab) => void
  loadPrs: () => Promise<void>
  /** Whether the first list of PRs comes without being asked for, as it does while gh works. */
  prsComing: () => boolean
}
export type Notice = {
  key: string
  version: string
  title: string
  detail: string
  group: "needs" | "ready" | "running"
  open: () => void
  /** Left out until the PR's checks have loaded. */
  checks?: ChecksState
  session?: SessionRow
}

function collect(d: InboxDeps) {
  const { ctx } = d
  const items = d.collisions()
  for (const failure of d.gitFailures()) {
    items.push({
      key: `failure:${failure.directory}:${failure.action}`,
      version: failure.runID,
      group: "needs",
      title: `${basename(failure.directory)} · ${failure.title}`,
      detail: failure.detail,
      open: failure.reveal,
    })
  }
  const data = d.server()?.data.session
  for (const session of d.allActiveSessions()) {
    const state = d.stripKindOf(session)
    const id = session.id
    const question = data?.form.sessions().find((x) => data.root(x) === id)
    const permission = data?.permission.sessions().find((x) => data.root(x) === id)
    const request = question ?? permission
    const reason =
      state === "waiting"
        ? ctx.t(question ? "inbox.question" : "inbox.permission")
        : ctx.t(state === "running" ? "running" : "inbox.unread")
    items.push({
      key: `session:${id}`,
      session,
      version: JSON.stringify([
        state,
        session.updated,
        request,
        permission && data?.permission.list(permission).map((item) => item.id),
      ]),
      group: state === "waiting" ? "needs" : state === "running" ? "running" : "ready",
      title: session.title,
      detail: `${basename(session.directory)} · ${reason}`,
      open: () => d.openSession(state === "waiting" ? (request ?? id) : id),
    })
  }
  const list = d.prs()
  const requested = new Set(list?.requested?.map((pr) => `${pr.repo.toLowerCase()}#${pr.number}`))
  const seen = new Set<string>()
  for (const item of merges(ctx).list()) {
    seen.add(item.key)
    if (item.state === "merged") continue
    const row = [...(list?.prs ?? []), ...(list?.requested ?? [])].find(
      (pr) => `${pr.repo.toLowerCase()}#${pr.number}` === item.key,
    )
    items.push({
      key: `pr:${item.key}`,
      title: `${item.repo} #${item.number} · ${item.title}`,
      version: `${item.headSha}:${item.state}:${item.at}`,
      detail: mergeLabel(ctx, item.state, item.number),
      checks: "finished",
      group: item.state === "failed" ? "needs" : "running",
      open: () => (row ? void d.openListed(row) : ctx.system.openExternal(item.url)),
    })
  }
  function add(pr: BranchPullRequest, open: () => void, updated?: number) {
    const key = `${pr.repo.toLowerCase()}#${pr.number}`
    if (seen.has(key) || pr.state !== "open") return
    const status = d.prReadiness(pr)
    const review = requested.has(key)
    if (!review && (!status || status === "waiting" || (pr.byOthers && !pr.waiting))) return
    seen.add(key)
    const facts = d.prFacts(pr).map((f) => f.label)
    if (review) facts.unshift(ctx.t("inbox.review"))
    items.push({
      key: `pr:${key}`,
      title: `${pr.repo.split("/").pop()} #${pr.number} · ${pr.title}`,
      detail: facts.join(" · "),
      version: noticeVersion(pr, updated ?? 0, review || (list?.requested ? false : undefined)),
      checks: checksState(pr),
      group: review ? "needs" : status === "ready" ? "ready" : status === "running" ? "running" : "needs",
      open,
    })
  }
  for (const row of [...(list?.prs ?? []), ...(list?.requested ?? [])])
    add(d.listedBranchPr(row).pr, () => void d.openListed(row), row.updated)
  for (const directory of d.gitDirectories()) {
    const pr = d.branchPr(directory)
    if (pr) add(pr, () => void d.openFolderPr(directory, pr))
    const state = d.gitStates()[directory]
    if (state?.ahead)
      items.push({
        key: `git:${directory}`,
        version: `${state.head}:${state.ahead}`,
        group: "ready",
        title: basename(directory),
        detail: [state.branch, ctx.t("inbox.push", { count: state.ahead })].filter(Boolean).join(" · "),
        open: () => void d.showChanges({ directory }),
      })
  }
  return items
}

export function createInbox(d: InboxDeps) {
  const { ctx, stores, ActiveList } = d
  const ui = ctx.ui
  const items = createMemo(() => collect(d))
  const wait = checksWait()
  const ongoing = (rule: Rule, item: Notice | undefined) => lasting(rule, item, d.labelNow(), wait)
  const sleeping = createMemo(() => {
    const rules = new Map(stores.snoozed.value.list.map((rule) => [rule.key, rule]))
    return new Set(
      items().flatMap((item) => {
        const rule = rules.get(item.key)
        return rule && ongoing(rule, item) ? [item.key] : []
      }),
    )
  })
  const visible = createMemo(() => items().filter((item) => !sleeping().has(item.key)))
  // Once a snooze wakes, an identical later update (or the next CI run) must not put it back to sleep.
  createEffect(() => {
    if (!stores.snoozed.ready()) return
    const saved = stores.snoozed.value.list
    if (!saved.length) return
    const live = new Map(items().map((item) => [item.key, item]))
    const list = saved.flatMap((rule) => ongoing(rule, live.get(rule.key)) ?? [])
    if (list.length !== saved.length || list.some((rule, i) => rule !== saved[i])) stores.snoozed.set({ list })
  })
  const needs = createMemo(() => visible().filter((item) => item.group === "needs"))
  const count = () => needs().length
  const run = (item: Notice) => {
    d.currentDialog()?.close()
    item.open()
  }
  const open = () => {
    if (d.currentDialog()) d.currentDialog()?.close()
    d.openDialog("active")
  }
  let last = ""
  const next = () => {
    const list = needs()
    if (!list.length) return open()
    const item = list[(list.findIndex((entry) => entry.key === last) + 1) % list.length]
    last = item.key
    run(item)
  }
  ctx.add(Command, (): Command => ({
    id: "inbox",
    title: ctx.t("inbox.open"),
    group: ctx.t("title"),
    section: "navigation",
    bind: "mod+alt+i",
    run: open,
  }))
  ctx.add(Command, (): Command => ({
    id: "inbox-next",
    title: ctx.t("inbox.next"),
    group: ctx.t("title"),
    section: "navigation",
    bind: "mod+alt+n",
    run: next,
  }))
  function snooze(item: Notice, until?: number) {
    let list: Rule[] | undefined = stores.snoozed.value.list.filter(
      (rule) => rule.key !== item.key && (rule.until <= 0 || rule.until > Date.now()),
    )
    if (until !== undefined) {
      const live = items().find((entry) => entry.key === item.key)
      list = withSnooze(list, item, live, until, Date.now(), wait)
      if (!list) return void ctx.toast.show({ title: ctx.t("inbox.changed") })
    }
    stores.snoozed.set({ list: list.slice(-200) })
  }
  function menu(event: MouseEvent, item: Notice) {
    const tomorrow = new Date()
    tomorrow.setHours(24, 0, 0, 0)
    d.openMenu(event, [
      { label: ctx.t("inbox.tomorrow"), run: () => snooze(item, tomorrow.getTime()) },
      { label: ctx.t("inbox.update"), run: () => snooze(item, 0) },
      ...(item.checks === "running" ? [{ label: ctx.t("inbox.ci"), run: () => snooze(item, -1) }] : []),
      ...(item.session ? d.sessionMenu(item.session) : []),
    ])
  }
  function List(props: ListProps) {
    const [mode, setMode] = createSignal<"all" | "sessions" | "snoozed">("all")
    const [reading, setReading] = createSignal(false)
    const read = () => {
      setReading(true)
      void props.loadPrs().finally(() => setReading(false))
    }
    onMount(() => {
      if (d.prs()?.status !== "ok") read()
    })
    const problem = createMemo(() =>
      inboxPrStatus({
        prs: d.prs(),
        loading: reading() || (!d.prs() && !!d.server() && props.prsComing()),
        settled: d.loads && !d.loads.prsLoading(),
        refreshError: d.prsRefreshError?.(),
      }),
    )
    const notice = () => (problem() ? undefined : prNotice(d.prs()))
    const problemText = () => {
      const shown = problem()
      if (!shown) return ""
      return ctx.t(shown.key, { message: shown.list ? ctx.t(shown.list) : (shown.message ?? "") })
    }
    const filtered = createMemo(() => {
      const query = d.activeQuery().trim().toLowerCase()
      return items().filter(
        (item) =>
          sleeping().has(item.key) === (mode() === "snoozed") &&
          `${item.title} ${item.detail}`.toLowerCase().includes(query),
      )
    })
    return (
      <div class="wts wts-inbox">
        <div class="wts-modes">
          <For each={["all", "sessions", "snoozed"] as const}>
            {(kind) => (
              <button type="button" aria-pressed={mode() === kind} onClick={() => setMode(kind)}>
                {ctx.t(kind === "all" ? "dialog.all" : `inbox.${kind}`)}
              </button>
            )}
          </For>
        </div>
        <Show when={mode() !== "sessions"} fallback={<ActiveList {...props} />}>
          <div class="wts-search">
            <ui.TextInput
              type="search"
              label={ctx.t("inbox.search")}
              placeholder={ctx.t("inbox.search")}
              value={d.activeQuery()}
              onInput={d.setActiveQuery}
            />
          </div>
          <PrNotice text={notice()} />
          <Show when={problem()}>
            {(shown) => (
              <Show
                when={shown().key !== "prs.loading"}
                fallback={
                  <p class="wts-muted" role="status">
                    <ui.Loader size="small" /> {problemText()}
                  </p>
                }
              >
                <div class="wts-pr-banner" role="alert">
                  <span class="wts-pr-banner-text" title={problemText()}>
                    {problemText()}
                  </span>
                  <ui.Button size="small" variant="ghost" busy={reading() || d.loads?.prsLoading()} onClick={read}>
                    {ctx.t("prs.retry")}
                  </ui.Button>
                </div>
              </Show>
            )}
          </Show>
          <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.active")}>
            <Show
              when={!filtered().length && ((!problem() && !notice()) || d.activeQuery().trim() || mode() === "snoozed")}
            >
              <p class="wts-muted">{ctx.t(d.activeQuery().trim() || mode() === "snoozed" ? "empty" : "inbox.clear")}</p>
            </Show>
            <For each={["needs", "ready", "running"] as const}>
              {(group) => {
                const rows = () => filtered().filter((item) => item.group === group)
                return (
                  <Show when={rows().length}>
                    <div class="wts-inbox-heading">
                      {ctx.t(`inbox.${group}`)} · {rows().length}
                    </div>
                    <For each={rows()}>
                      {(item) => (
                        <div class="wts-notice" data-group={group} data-wts-key={item.key}>
                          <button
                            class="wts-row"
                            type="button"
                            role="option"
                            onClick={() => run(item)}
                            onContextMenu={(e) => menu(e, item)}
                          >
                            <span class="wts-notice-mark" aria-hidden="true">
                              {group === "needs" ? "!" : group === "ready" ? "✓" : "◌"}
                            </span>
                            <span class="wts-notice-body">
                              <strong>{item.title}</strong>
                              <small>{item.detail}</small>
                            </span>
                          </button>
                          <button
                            class="wts-later"
                            type="button"
                            onClick={(e) => (mode() === "snoozed" ? snooze(item) : menu(e, item))}
                          >
                            {ctx.t(mode() === "snoozed" ? "inbox.restore" : "inbox.later")}
                          </button>
                        </div>
                      )}
                    </For>
                  </Show>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    )
  }
  return { List, count, visible, next }
}
