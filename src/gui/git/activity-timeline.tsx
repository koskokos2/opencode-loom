import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import type { FailureReport } from "../../git-recovery"
import { formatElapsed, serverError } from "../format"
import type { GuiContext, LoomClient } from "../plugin-context"

type Entry = Awaited<ReturnType<LoomClient["gitActivity"]>>["entries"][number]
type TimelineProps = {
  ctx: GuiContext
  directory: string
  rpc: LoomClient
  inspect: (sha: string, refresh: () => void) => void
  fix: (report: FailureReport) => void
}
const filters = ["all", "backups", "failedOnly"] as const
type Filter = (typeof filters)[number]

function describe(ctx: GuiContext, item: Entry, restored: Set<string>) {
  const action =
    item.reflog && (item.action === "merge" || item.action === "rebase")
      ? ctx.t(`activity.${item.action}`)
      : ctx.t(`git.title.${item.action}`)
  const backup = !item.backup
    ? ""
    : ctx.t(
        !item.available
          ? "activity.removed"
          : restored.has(item.backup)
            ? "activity.applied"
            : item.action !== "discard" && item.ok
              ? "activity.reapplied"
              : "activity.backup",
      )
  const time = new Date(item.at)
  const source = item.reflog ? ctx.t("activity.reflog") : "Loom"
  const branch = item.from && item.to && item.to !== item.from ? `${item.from} → ${item.to}` : item.to || item.from
  const commit = item.ok && ["commit", "commitPush", "amend", "cherryPick", "revert"].includes(item.action)
  const headline = commit && item.subject ? item.subject : action
  const label = [headline !== action && action, branch, item.after.slice(0, 7), source].filter(Boolean).join(" · ")
  const fields = [
    [ctx.t("activity.when"), `${time.toLocaleString()} · ${source}`],
    [
      ctx.t("activity.duration"),
      !item.reflog && (item.duration < 1000 ? `${item.duration} ms` : formatElapsed(item.duration)),
    ],
    [ctx.t("activity.before"), [item.from, item.before].filter(Boolean).join(" ")],
    [ctx.t("activity.after"), [item.to, item.after].filter(Boolean).join(" ")],
    [ctx.t("git.title.commit"), item.subject],
    [ctx.t("activity.stash"), item.backup || item.restored],
    [ctx.t("activity.destination"), item.destination],
  ].filter(([, value]) => value)
  const details = [action, item.reason, backup, ...fields.map((pair) => pair.join(": "))].filter(Boolean).join("\n")
  // Refreshing brings new objects for the same entries.
  const key = JSON.stringify([item.reflog, item.at, item.action, item.before, item.after])
  return { key, item, action, headline, label, backup, fields, details, search: details.toLowerCase(), time }
}

export function ActivityTimeline(props: TimelineProps) {
  const { ctx, directory, rpc } = props
  const ui = ctx.ui
  const [entries, setEntries] = createSignal<Entry[]>()
  const [query, setQuery] = createSignal("")
  const [filter, setFilter] = createSignal<Filter>("all")
  const [failure, setFailure] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
  const toggle = (key: string) =>
    setExpanded((keys) => {
      const next = new Set(keys)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
  let list: HTMLDivElement | undefined
  let request: AbortController | undefined
  onCleanup(() => request?.abort())
  const refresh = async () => {
    request?.abort()
    const controller = new AbortController()
    request = controller
    setFailure("")
    setLoading(true)
    try {
      const result = await rpc.gitActivity({ directory }, { signal: controller.signal })
      if (controller.signal.aborted) return
      setEntries(result.entries)
      if (result.temporary) setFailure(ctx.t("activity.temporary"))
    } catch (cause) {
      if (!controller.signal.aborted) setFailure(serverError(cause).message)
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  void refresh()
  const rows = createMemo(() => {
    const data = entries() ?? []
    const restored = new Set(data.flatMap((item) => (item.restored ? [item.restored] : [])))
    return data.map((item) => describe(ctx, item, restored))
  })
  const results = createMemo(() => {
    const search = query().trim().toLowerCase()
    const all = rows().filter((row) => row.search.includes(search))
    return { all, backups: all.filter((row) => row.item.backup), failedOnly: all.filter((row) => !row.item.ok) }
  })
  const groups = createMemo(() => {
    const dates = new Map<string, ReturnType<typeof rows>>()
    for (const row of results()[filter()]) {
      const date = dayFormat.format(row.time)
      const existing = dates.get(date)
      if (existing) existing.push(row)
      else dates.set(date, [row])
    }
    return [...dates]
  })
  const empty = () => {
    if (!entries()) return ctx.t("activity.loading")
    if (query().trim()) return ctx.t("activity.empty")
    if (filter() === "backups") return ctx.t("activity.noBackups")
    if (filter() === "failedOnly") return ctx.t("activity.noFailures")
    return ctx.t("activity.none")
  }
  const copy = async (text: string) => {
    try {
      await ctx.system.copy(text)
      ctx.toast.show({ variant: "success", title: ctx.t("prs.copied") })
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("folder.copyFailed") })
    }
  }
  return (
    <div class="wts-activity">
      <div class="wts-activity-tools">
        <ui.TextInput
          type="search"
          autofocus
          label={ctx.t("activity.search")}
          placeholder={ctx.t("activity.placeholder")}
          value={query()}
          onInput={(value) => {
            setQuery(value)
            list?.scrollTo(0, 0)
          }}
        />
        <ui.IconButton
          icon="refresh"
          size="small"
          variant="ghost-muted"
          label={ctx.t("prs.refresh")}
          busy={loading()}
          disabled={loading()}
          onClick={() => void refresh()}
        />
      </div>
      <div class="wts-activity-filters">
        <For each={filters}>
          {(key) => (
            <button
              type="button"
              aria-pressed={filter() === key}
              onClick={() => {
                setFilter(key)
                list?.scrollTo(0, 0)
              }}
            >
              {ctx.t(`activity.${key}`)} <span>{results()[key].length}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={failure()}>
        <p role="alert" class="wts-git-failed">
          {failure()}{" "}
          <ui.Button size="small" variant="ghost" onClick={() => void refresh()}>
            {ctx.t("retry")}
          </ui.Button>
        </p>
      </Show>
      <div class="wts-activity-list" ref={list} aria-busy={loading()}>
        <For
          each={groups()}
          fallback={
            !failure() && (
              <p role="status" class="wts-activity-empty">
                <Show when={!entries()}>
                  <span class="wts-spinner" aria-hidden="true" />
                </Show>{" "}
                {empty()}
              </p>
            )
          }
        >
          {([day, group]) => (
            <section>
              <h3>{day}</h3>
              <For each={group}>
                {(row) => {
                  const { item } = row
                  const open = () => expanded().has(row.key)
                  return (
                    <div
                      class="wts-activity-entry"
                      data-tone={!item.ok ? "failed" : item.available ? "backup" : item.reflog ? "git" : "loom"}
                    >
                      <div class="wts-activity-row">
                        <button
                          type="button"
                          class="wts-activity-toggle"
                          aria-expanded={open()}
                          onClick={() => toggle(row.key)}
                        >
                          <span class="wts-activity-info">
                            <span class="wts-activity-headline">{row.headline}</span>
                            <small>{row.label}</small>
                            <Show when={item.reason}>
                              <small class="wts-git-failed">
                                {ctx.t("activity.failedOnly")} · {item.reason}
                              </small>
                            </Show>
                            <Show when={row.backup}>
                              <small class="wts-activity-state">{row.backup}</small>
                            </Show>
                          </span>
                          <time dateTime={row.time.toISOString()} title={row.time.toLocaleString()}>
                            {clock.format(row.time)}
                          </time>
                          <ui.Icon name={open() ? "chevron-down" : "chevron-right"} size="small" />
                        </button>
                        <Show when={item.available && item.backup}>
                          {(sha) => (
                            <ui.Button
                              variant="ghost"
                              size="small"
                              onClick={() => props.inspect(sha(), () => void refresh())}
                            >
                              {ctx.t("activity.inspect")}
                            </ui.Button>
                          )}
                        </Show>
                      </div>
                      <Show when={open()}>
                        <div class="wts-activity-detail">
                          <dl>
                            <For each={row.fields}>
                              {([label, value]) => (
                                <>
                                  <dt>{label}</dt>
                                  <dd>{value}</dd>
                                </>
                              )}
                            </For>
                          </dl>
                          <div class="wts-activity-actions">
                            <Show when={!item.ok}>
                              <ui.Button
                                size="small"
                                variant="ghost"
                                onClick={() =>
                                  props.fix({
                                    action: row.action,
                                    at: item.at,
                                    source: ctx.t("activity.title"),
                                    directory,
                                    state: { branch: item.from, head: item.before },
                                    output: row.details,
                                  })
                                }
                              >
                                {ctx.t("git.fixInSession")}
                              </ui.Button>
                            </Show>
                            <Show when={item.after}>
                              <ui.Button size="small" variant="ghost" onClick={() => void copy(item.after)}>
                                {ctx.t("activity.copySha")}
                              </ui.Button>
                            </Show>
                            <ui.Button size="small" variant="ghost" onClick={() => void copy(row.details)}>
                              {ctx.t("activity.copy")}
                            </ui.Button>
                          </div>
                        </div>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </section>
          )}
        </For>
      </div>
    </div>
  )
}
