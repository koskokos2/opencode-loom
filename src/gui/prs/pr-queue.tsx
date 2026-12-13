import type { SessionRef, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import type { PrRef } from "../../changes-panel/pr-ref"
import { focusLeft } from "../../focus"
import type { PrTarget } from "../../pr-panel/types"
import { matchesQueue, prKey, prQueue, type PrSource, type QueueItem } from "../../pr-queue"
import type { Lane } from "../../requests"
import type { BranchPullRequest, PullRequests } from "../../rpc/github-types"
import type { SprintPullRequests, SprintTicket } from "../../rpc/linear-types"
import type { MenuEntry } from "../menu-types"
import type { GuiContext, LoomClient } from "../plugin-context"
import type { PrFact, PrReadiness, PrView, QueueView } from "../pr-types"

export type PrQueueDeps = {
  ctx: GuiContext
  gitRpc: () => LoomClient | undefined
  isPr: (a: PrRef, b: PrRef) => boolean
  LinearSignInControl: (props: { again?: boolean }) => JSX.Element
  loadPrs: (lane?: Lane) => Promise<void>
  loadSprint: (force?: boolean, poll?: boolean, lane?: Lane) => Promise<void>
  openMenu: (event: MouseEvent, items: MenuEntry[]) => void
  prFacts: (pr: BranchPullRequest, directory?: string) => PrFact[]
  prLink: (text: string) => { repo: string; known: boolean | undefined; number: number; url: string } | undefined
  PrMark: (props: { pr: BranchPullRequest; reviewOnly?: boolean }) => JSX.Element
  prPanel: {
    View: (props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }) => JSX.Element
    panelKey: string
  }
  prReadiness: (pr: BranchPullRequest) => PrReadiness | undefined
  prs: Accessor<PullRequests | undefined>
  prSegments: Accessor<PrView[]>
  prsLoading: Accessor<boolean>
  prsRefreshError: Accessor<string | undefined>
  PrUpdated: (props: { updated: number }) => JSX.Element
  queueKey: string
  queueViews: {
    flush: () => void
    get: (key: string) => QueueView | undefined
    set: (key: string, value: QueueView) => void
  }
  showPrTab: (session: SessionRef, offer: PrRef, origin?: "agent" | "link" | "queue") => void
  sprint: Accessor<SprintPullRequests | undefined>
  sprintLoading: Accessor<boolean>
  sprintRefreshError: Accessor<string | undefined>
  sprintTickets: Accessor<SprintTicket[]>
  stripPrs: Accessor<{ directory: string; pr: BranchPullRequest }[]>
  ui: Ui
  watchPrLists: (showSprint: () => boolean) => void
}

export function createPrQueue(deps: PrQueueDeps) {
  const {
    ctx,
    gitRpc,
    isPr,
    LinearSignInControl,
    loadPrs,
    loadSprint,
    openMenu,
    prFacts,
    prLink,
    PrMark,
    prPanel,
    prReadiness,
    prs,
    prSegments,
    prsLoading,
    prsRefreshError,
    PrUpdated,
    queueKey,
    queueViews,
    showPrTab,
    sprint,
    sprintLoading,
    sprintRefreshError,
    sprintTickets,
    stripPrs,
    ui,
    watchPrLists,
  } = deps
  const PrQueue = (props: { sessionID: string; directory: string }) => {
    const sessionID = props.sessionID
    const saved = queueViews.get(sessionID)
    const [query, setQuery] = createSignal(saved?.query ?? "")
    const [selected, setSelected] = createSignal<PrRef | undefined>(saved?.selected)
    const [sources, setSources] = createSignal<readonly PrSource[]>(saved?.sources ?? [])
    const [sort, setSort] = createSignal<QueueView["sort"]>(saved?.sort ?? "priority")
    const sortIcons = { priority: ctx.icons.sortPriority, latest: ctx.icons.sortNewest, oldest: ctx.icons.sortOldest }
    const sortLabels = () => ({
      priority: ctx.t("prs.priority"),
      latest: ctx.t("messages.sort.newest"),
      oldest: ctx.t("prs.oldest"),
    })
    const [sortOpen, setSortOpen] = createSignal(false)
    let sortTrigger!: HTMLButtonElement
    const closeSort = () => {
      sortTrigger.focus({ preventScroll: true })
      setSortOpen(false)
    }
    const sortKeys = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
      if (event.key === "Tab" && sortOpen()) return closeSort()
      if (event.key === "Escape" && sortOpen()) {
        event.stopPropagation()
        event.preventDefault()
        return closeSort()
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
      event.preventDefault()
      event.stopPropagation()
      if (!sortOpen()) return setSortOpen(true)
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
      const focused = document.activeElement
      const index = focused instanceof HTMLButtonElement ? items.indexOf(focused) : -1
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
    }
    const [collapsed, setCollapsed] = createSignal<readonly string[]>(saved?.collapsed ?? [])
    const [width, setWidth] = createSignal(saved?.width)
    let top = saved?.top ?? 0
    const remember = () =>
      queueViews.set(sessionID, {
        query: query(),
        sources: sources(),
        sort: sort(),
        collapsed: collapsed(),
        width: width(),
        selected: selected(),
        top,
      })
    createEffect(on([query, sources, sort, collapsed, selected, width], remember, { defer: true }))
    const minList = 232
    const minPreview = 320
    let listPane!: HTMLDivElement
    const [listWidth, setListWidth] = createSignal(0)
    const [maxList, setMaxList] = createSignal(0)
    onMount(() => {
      const panel = listPane.parentElement
      if (!panel) return
      const observer = new ResizeObserver(() => {
        setListWidth(listPane.offsetWidth)
        setMaxList(Math.max(minList, panel.clientWidth - minPreview))
      })
      observer.observe(panel)
      observer.observe(listPane)
      onCleanup(() => observer.disconnect())
    })
    const resizeList = (size: number) => setWidth(Math.max(minList, Math.min(maxList(), Math.round(size))))
    let dragOffset = 0
    const preview = (pr: PrRef) =>
      setSelected((current) => (current && isPr(current, pr) ? current : { repo: pr.repo, number: pr.number }))
    // The lists arrive separately, and the list is hidden while a narrow panel shows its preview.
    let pendingTop = top
    const restoreList = (list: HTMLDivElement) => {
      if (!pendingTop) return
      const observer = new ResizeObserver(() => {
        if (!pendingTop) return observer.disconnect()
        if (!list.clientHeight) return
        list.scrollTop = pendingTop
        if (Math.abs(list.scrollTop - pendingTop) < 1) {
          pendingTop = 0
          observer.disconnect()
        }
      })
      onMount(() => {
        observer.observe(list)
        const content = list.firstElementChild
        if (content) observer.observe(content)
      })
      onCleanup(() => observer.disconnect())
    }
    const cancelRestore = () => {
      pendingTop = 0
    }
    const available = createMemo<PrSource[]>(() => [...prSegments(), "activity"])
    const active = createMemo<PrSource[]>(() => {
      const chosen = sources().filter((source) => available().includes(source))
      return chosen.length ? chosen : [available().includes("sprint") ? "sprint" : "mine"]
    })
    const includeSprint = createMemo(() => active().includes("sprint"))
    const sessionOfPanel = () => {
      const session = ctx.sessions.current()
      return session?.id === props.sessionID ? session : undefined
    }
    createEffect(() => {
      const session = sessionOfPanel()
      if (session && ctx.layout.state(queueKey, session) === "visible" && gitRpc()) watchPrLists(includeSprint)
    })
    const open = (pr: PrRef) => {
      const session = sessionOfPanel()
      if (session) showPrTab(session, pr, "queue")
    }
    const refresh = () => {
      void loadPrs()
      if (includeSprint()) void loadSprint(true)
    }
    const busy = () => prsLoading() || (includeSprint() && (sprintLoading() || !!sprint()?.refreshing))
    const error = () => {
      const result = prs()
      if (result?.status === "missing") return ctx.t("prs.missing")
      if (result?.status === "logged-out") return ctx.t("prs.loggedOut")
      if (result?.status === "error") return ctx.t("prs.failed", { message: result.message?.split("\n")[0] ?? "" })
      if (prsRefreshError() !== undefined) return ctx.t("prs.refreshFailed", { message: prsRefreshError() ?? "" })
      if (!includeSprint()) return
      const linked = sprint()
      if (linked?.status === "needs-auth") return ctx.t("prs.sprintNeedsAuth")
      if (linked?.status === "error" || sprintRefreshError() !== undefined)
        return ctx.t("prs.sprintFailed", { message: sprintRefreshError() ?? linked?.message ?? "" })
    }
    const rows = createMemo(() => prQueue(prs(), stripPrs(), available().includes("sprint") ? sprintTickets() : []))
    const selectedKey = createMemo(() => {
      const pr = selected()
      return pr && prKey(pr)
    })
    const matches = createMemo(() => rows().filter((row) => matchesQueue(row, query())))
    const link = createMemo(() => prLink(query()))
    const labels = () => ({
      mine: ctx.t("prs.mine"),
      requested: ctx.t("prs.requested"),
      sprint: ctx.t("prs.sprint"),
      activity: ctx.t("prs.activity"),
    })
    const toggle = (source: PrSource) => {
      const current = active()
      if (!current.includes(source)) setSources([...current, source])
      else if (current.length > 1) setSources(current.filter((s) => s !== source))
    }
    const groups = ["needs", "ready", "waiting", "draft"] as const
    const groupLabel = () => ({
      needs: ctx.t("prs.needs"),
      ready: ctx.t("pr.readyToMerge"),
      waiting: ctx.t("prs.waiting"),
      draft: ctx.t("prs.draft"),
    })
    const lane = (row: QueueItem) => {
      const status = prReadiness(row.pr)
      if (
        row.sources.has("requested") ||
        row.pr.waiting ||
        (!row.pr.byOthers && (status === "attention" || status === "unresolved" || row.pr.mergeState === "BEHIND"))
      )
        return "needs"
      if (row.pr.state === "draft") return "draft"
      return !row.pr.byOthers && status === "ready" ? "ready" : "waiting"
    }
    const listed = createMemo(() => {
      const items = matches().filter((row) => active().some((source) => row.sources.has(source)))
      if (sort() === "oldest") items.sort((a, b) => (a.updated || Infinity) - (b.updated || Infinity))
      return items
    })
    const Card = (card: { row: QueueItem }) => {
      const { pr, directory, author, tickets, sources: rowSources, updated } = card.row
      const facts = createMemo(() => prFacts(pr, directory))
      return (
        <button
          type="button"
          class="wpq-card"
          aria-pressed={selectedKey() === card.row.key}
          onClick={() => preview(pr)}
          onContextMenu={(event) =>
            openMenu(event, [
              { label: ctx.t("prs.openTab"), run: () => open(pr) },
              { label: ctx.t("agentPr.github"), run: () => ctx.system.openExternal(pr.url) },
              ...tickets.map((ticket) => ({
                label: ctx.t("prs.openTicket", { id: ticket.id }),
                run: () => ctx.system.openExternal(ticket.url),
              })),
            ])
          }
        >
          <span class="wpq-line">
            <span class={`wts-pr-lead wts-branch-pr-${pr.state}`}>
              <PrMark pr={pr} reviewOnly={pr.byOthers} />
            </span>
            <span class="wpq-repo" title={pr.repo}>
              {pr.repo.split("/").pop()} #{pr.number}
            </span>
            <Show when={directory}>
              <ui.Icon name="folder" size="small" />
            </Show>
            <span class="wts-spacer" />
            <PrUpdated updated={updated} />
          </span>
          <span class="wpq-title">{pr.title}</span>
          <span class="wpq-meta">
            {[
              author ? `@${author}` : rowSources.has("mine") ? ctx.t("prs.mine") : "",
              ...tickets.map((ticket) => ticket.id),
              pr.branch,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span class="wpq-facts">
            <Show when={rowSources.has("requested")}>
              <span data-tone="new">{ctx.t("prs.requested")}</span>
            </Show>
            <Show when={pr.state === "draft"}>
              <span>{ctx.t("prs.draft")}</span>
            </Show>
            <For each={facts()}>{(fact) => <span data-tone={fact.tone}>{fact.label}</span>}</For>
          </span>
        </button>
      )
    }
    const Group = (groupProps: { name: (typeof groups)[number] }) => {
      const items = createMemo(() => listed().filter((item) => lane(item) === groupProps.name))
      return (
        <Show when={items().length}>
          <details
            open={!collapsed().includes(groupProps.name)}
            onToggle={(event) => {
              const closed = !event.currentTarget.open
              if (closed === collapsed().includes(groupProps.name)) return
              setCollapsed((current) =>
                closed ? [...current, groupProps.name] : current.filter((name) => name !== groupProps.name),
              )
            }}
          >
            <summary>
              {groupLabel()[groupProps.name]} · {items().length}
            </summary>
            <For each={items()}>{(row) => <Card row={row} />}</For>
          </details>
        </Show>
      )
    }
    return (
      <div
        class="wpq"
        data-preview={selected() ? "" : undefined}
        style={{
          "--wpq-width": width() ? `${width()}px` : undefined,
          "--wpq-min-list": `${minList}px`,
          "--wpq-min-preview": `${minPreview}px`,
        }}
      >
        <div
          ref={listPane}
          class="wpq-list"
          onPointerDown={cancelRestore}
          onKeyDown={cancelRestore}
          onWheel={cancelRestore}
        >
          <div
            class="wcp-resize"
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={ctx.t("prs.panel")}
            aria-valuemin={minList}
            aria-valuemax={maxList()}
            aria-valuenow={listWidth()}
            title={ctx.t("changes.resize")}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return
              event.preventDefault()
              dragOffset = event.clientX - listPane.offsetWidth
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeList(event.clientX - dragOffset)
            }}
            onDblClick={() => setWidth(undefined)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") resizeList(listPane.offsetWidth - 16)
              else if (event.key === "ArrowRight") resizeList(listPane.offsetWidth + 16)
              else if (event.key === "Enter") setWidth(undefined)
              else return
              event.preventDefault()
              event.stopPropagation()
            }}
          />
          <div class="wpq-controls">
            <div
              class="wpq-search"
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.isComposing || !(event.target instanceof HTMLInputElement)) return
                const first = Array.from(
                  event.currentTarget.closest(".wpq-list")?.querySelectorAll<HTMLButtonElement>(".wpq-card") ?? [],
                ).find((card) => card.checkVisibility())
                if (!first) return
                event.preventDefault()
                first.click()
              }}
            >
              <ui.TextInput
                type="search"
                label={ctx.t("search")}
                placeholder={ctx.t("prs.search")}
                value={query()}
                onInput={setQuery}
              />
              <div
                class="wpq-sort"
                onKeyDown={sortKeys}
                onFocusOut={(event) => {
                  if (focusLeft(event)) setSortOpen(false)
                }}
              >
                <button
                  ref={sortTrigger}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={sortOpen()}
                  aria-label={`${ctx.t("messages.sort")}: ${sortLabels()[sort()]}`}
                  title={`${ctx.t("messages.sort")}: ${sortLabels()[sort()]}`}
                  onClick={() => setSortOpen((isOpen) => !isOpen)}
                >
                  <ui.Icon name={sortIcons[sort()]} size="small" />
                </button>
                <Show when={sortOpen()}>
                  <div
                    class="wpr-menu"
                    role="menu"
                    aria-label={ctx.t("messages.sort")}
                    ref={(menu) =>
                      queueMicrotask(() =>
                        menu.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true }),
                      )
                    }
                  >
                    <For each={["priority", "latest", "oldest"] as const}>
                      {(value) => (
                        <button
                          type="button"
                          class="wpr-merge-option"
                          role="menuitemradio"
                          tabIndex={-1}
                          aria-checked={sort() === value}
                          onClick={() => {
                            setSort(value)
                            closeSort()
                          }}
                        >
                          <ui.Icon name={sortIcons[value]} size="small" />
                          {sortLabels()[value]}
                          <span class="wts-spacer" />
                          <Show when={sort() === value}>
                            <ui.Icon name="check-small" size="small" />
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
              <ui.IconButton
                icon="refresh"
                size="small"
                variant="ghost-muted"
                busy={busy()}
                label={ctx.t("prs.refresh")}
                onClick={refresh}
              />
            </div>
            <div class="wpq-chips">
              <For each={available()}>
                {(source) => {
                  const count = () => matches().filter((row) => row.sources.has(source)).length
                  return (
                    <button
                      type="button"
                      class="wpr-chip"
                      data-group={source === "requested" ? "you" : undefined}
                      data-empty={!count() ? "" : undefined}
                      aria-pressed={active().includes(source)}
                      onClick={() => toggle(source)}
                    >
                      <Show when={source === "requested"}>
                        <span class="wpr-chip-mark" />
                      </Show>
                      {labels()[source]}
                      <Show when={source !== "sprint" || sprint()?.status === "ok"}>
                        <span class="wpr-chip-count">{count()}</span>
                      </Show>
                    </button>
                  )
                }}
              </For>
            </div>
          </div>
          <div
            class="wpq-scroll"
            ref={restoreList}
            onScroll={(event) => {
              const list = event.currentTarget
              if (pendingTop || !list.clientHeight || list.scrollTop === top) return
              top = list.scrollTop
              remember()
            }}
            onKeyDown={(event) => {
              if (
                !["ArrowUp", "ArrowDown", "j", "k"].includes(event.key) ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey
              )
                return
              const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".wpq-card")).filter(
                (card) => card.checkVisibility(),
              )
              const index = event.target instanceof HTMLButtonElement ? cards.indexOf(event.target) : -1
              if (index < 0) return
              event.preventDefault()
              cards[index + (event.key === "ArrowUp" || event.key === "k" ? -1 : 1)]?.focus()
            }}
          >
            <div>
              <Show when={error()}>
                {(message) => (
                  <div class="wts-pr-banner" role="alert">
                    <span class="wts-pr-banner-text">{message()}</span>
                    <Show when={includeSprint() && sprint()?.status === "needs-auth"}>
                      <LinearSignInControl />
                    </Show>
                  </div>
                )}
              </Show>
              <Show
                when={link()}
                fallback={
                  <Show
                    when={listed().length}
                    fallback={
                      <Show when={!error()}>
                        <div class="wpq-empty">{busy() || !prs() ? ctx.t("prs.loading") : ctx.t("prs.noMatch")}</div>
                      </Show>
                    }
                  >
                    <Show
                      when={sort() === "priority"}
                      fallback={<For each={listed()}>{(row) => <Card row={row} />}</For>}
                    >
                      <For each={groups}>{(name) => <Group name={name} />}</For>
                    </Show>
                  </Show>
                }
              >
                {(target) => (
                  <button type="button" class="wpq-card" onClick={() => preview(target())}>
                    {target().repo} #{target().number}
                  </button>
                )}
              </Show>
            </div>
          </div>
        </div>
        <div class="wpq-preview">
          <Show when={selected()} keyed fallback={<div class="wpq-empty">{ctx.t("prs.select")}</div>}>
            {(pr) => (
              <>
                <div class="wpq-bar">
                  <button class="wpq-back" type="button" onClick={() => setSelected(undefined)}>
                    ‹ {ctx.t("prs.back")}
                  </button>
                  <span class="wts-spacer" />
                  <ui.Button variant="ghost" size="small" onClick={() => open(pr)}>
                    {ctx.t("prs.openTab")} ↗
                  </ui.Button>
                </div>
                <prPanel.View sessionID={props.sessionID} directory={props.directory} pr={pr} tabKey={queueKey} />
              </>
            )}
          </Show>
        </div>
      </div>
    )
  }
  return PrQueue
}
