import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import type { BranchPullRequest } from "../../rpc/github-types"
import { basename } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { PrReadiness } from "../pr-types"
import type { SessionRow, ShowKind, StripKind } from "../session-types"

export type ActivityStripDeps = {
  BranchPrIcon: (props: {
    directory: string
    onPick?: () => void
    placement?: "top" | "bottom"
    showRepo?: boolean
  }) => JSX.Element
  ctx: GuiContext
  openSession: (id: string) => void
  prReadiness: (pr: BranchPullRequest) => PrReadiness | undefined
  setStripFilter: (kind?: StripKind) => Record<ShowKind, boolean>
  stores: GuiStores
  STRIP_LABELS: {
    readonly waiting: "strip.waiting"
    readonly running: "strip.running"
    readonly unread: "strip.unread"
  }
  STRIP_MARK: { readonly waiting: 20; readonly running: 20; readonly unread: 20; readonly pr: 20 }
  STRIP_SEPARATE_MAX: 3
  stripFilter: () => StripKind | undefined
  stripGroupWidth: (kind: "waiting" | "running" | "unread" | "pr", count: number, folded: boolean) => number
  StripMark: (props: { kind: StripKind }) => JSX.Element
  stripPrs: Accessor<{ directory: string; pr: BranchPullRequest }[]>
  stripSessions: (kind: StripKind) => SessionRow[]
  ui: Ui
}

export function createActivityStrip(deps: ActivityStripDeps) {
  const {
    BranchPrIcon,
    ctx,
    openSession,
    prReadiness,
    setStripFilter,
    stores,
    STRIP_LABELS,
    STRIP_MARK,
    STRIP_SEPARATE_MAX,
    stripFilter,
    stripGroupWidth,
    StripMark,
    stripPrs,
    stripSessions,
    ui,
  } = deps

  const ActivityStrip = () => {
    const [width, setWidth] = createSignal(0)
    const bind = (element: HTMLDivElement) => {
      const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
      observer.observe(element)
      onCleanup(() => observer.disconnect())
    }
    const counts = createMemo(() => ({
      waiting: stripSessions("waiting").length,
      running: stripSessions("running").length,
      unread: stripSessions("unread").length,
      pr: stripPrs().length,
    }))
    // Session groups past STRIP_SEPARATE_MAX always fold. The rest fold by importance until the line fits: running
    // first (no action needed), then unread, then PRs. Waiting sessions keep a mark each unless the Counts style
    // folds every group.
    const folded = createMemo(() => {
      const n = counts()
      const set = new Set<keyof typeof STRIP_MARK>(
        (["waiting", "running", "unread"] as const).filter((kind) => n[kind] > STRIP_SEPARATE_MAX),
      )
      const total = () =>
        (["waiting", "running", "unread", "pr"] as const).reduce(
          (sum, kind) => sum + stripGroupWidth(kind, n[kind], set.has(kind)) + (n[kind] && set.size ? 4 : 0),
          0,
        )
      for (const kind of ["running", "unread", "pr"] as const) {
        if (total() <= width() || width() === 0) break
        if (n[kind] > 1) set.add(kind)
      }
      if (stores.stripStyle.value.by === "counts") {
        for (const kind of ["waiting", "running", "unread", "pr"] as const) set.add(kind)
      }
      return set
    })
    const worstPr = () =>
      (["attention", "unresolved", "running", "waiting", "ready"] as const).find((state) =>
        stripPrs().some((item) => prReadiness(item.pr) === state),
      )
    const visible = () => counts().waiting + counts().running + counts().unread + counts().pr > 0
    return (
      <Show when={visible()}>
        <div class="wts-strip" ref={bind}>
          <For each={["waiting", "running", "unread"] as const}>
            {(kind) => (
              <Show when={counts()[kind] > 0}>
                {/* A few sessions get a mark each that opens it; more fold into one group that narrows the list. */}
                <Show
                  when={!folded().has(kind)}
                  fallback={
                    <ui.Tooltip
                      placement="bottom"
                      value={
                        <div class="wts-strip-tip">
                          <b>{ctx.plural(STRIP_LABELS[kind], counts()[kind])}</b>
                          <For each={stripSessions(kind).slice(0, 8)}>
                            {(session) => (
                              <span>
                                {session.title || ctx.t("untitled")}
                                <span class="wts-strip-tip-folder"> · {basename(session.directory)}</span>
                              </span>
                            )}
                          </For>
                        </div>
                      }
                    >
                      <button
                        type="button"
                        class="wts-strip-group"
                        aria-pressed={stripFilter() === kind}
                        aria-label={ctx.plural(STRIP_LABELS[kind], counts()[kind])}
                        onClick={() => {
                          // With just one session there's nothing to narrow down; open it directly.
                          const list = stripSessions(kind)
                          if (list.length === 1) {
                            setStripFilter(undefined)
                            return openSession(list[0].id)
                          }
                          setStripFilter(stripFilter() === kind ? undefined : kind)
                        }}
                      >
                        <StripMark kind={kind} />
                        <span class="wts-strip-count">{counts()[kind]}</span>
                      </button>
                    </ui.Tooltip>
                  }
                >
                  <span class="wts-strip-singles">
                    <For each={stripSessions(kind)}>
                      {(session) => (
                        <ui.Tooltip
                          placement="bottom"
                          value={
                            <div class="wts-strip-tip">
                              <b>{session.title || ctx.t("untitled")}</b>
                              <span class="wts-strip-tip-folder">
                                {basename(session.directory)} · {ctx.plural(STRIP_LABELS[kind], 1)}
                              </span>
                            </div>
                          }
                        >
                          <button
                            type="button"
                            class="wts-strip-group"
                            aria-label={`${session.title || ctx.t("untitled")} · ${ctx.plural(STRIP_LABELS[kind], 1)}`}
                            onClick={() => {
                              setStripFilter(undefined)
                              openSession(session.id)
                            }}
                          >
                            <StripMark kind={kind} />
                          </button>
                        </ui.Tooltip>
                      )}
                    </For>
                  </span>
                </Show>
              </Show>
            )}
          </For>
          <Show when={counts().pr > 0}>
            <Show
              when={!folded().has("pr")}
              fallback={
                <ui.Tooltip
                  placement="bottom"
                  value={
                    <div class="wts-strip-tip">
                      <For each={stripPrs()}>
                        {(item) => (
                          <span>
                            {item.pr.repo.split("/").pop()} #{item.pr.number} {item.pr.title}
                          </span>
                        )}
                      </For>
                    </div>
                  }
                >
                  <span class="wts-strip-group wts-strip-prs">
                    <span class="wts-pr-mark">
                      <ui.Icon name={ctx.icons.pr} size="small" class="wts-git-icon wts-strip-pr-icon" />
                      <Show when={worstPr()}>
                        {(state) => <span class="wts-pr-dot" data-readiness={state()} aria-hidden="true" />}
                      </Show>
                    </span>
                    <span class="wts-strip-count">{counts().pr}</span>
                  </span>
                </ui.Tooltip>
              }
            >
              <span class="wts-strip-prs">
                <For each={stripPrs()}>
                  {(item) => <BranchPrIcon directory={item.directory} placement="bottom" showRepo />}
                </For>
              </span>
            </Show>
          </Show>
        </div>
      </Show>
    )
  }
  return ActivityStrip
}
