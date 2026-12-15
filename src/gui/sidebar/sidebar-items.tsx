import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createMemo, For, Match, Show, Switch, useContext } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { BranchPullRequest } from "../../rpc/github-types"
import type { createChangesWiring } from "../changes/changes-wiring"
import type { createContextMenu } from "../context-menu"
import type { AliasSource } from "../dialog/dialog-types"
import type { createNewSessionFlow } from "../dialog/new-session"
import { relativeTime } from "../format"
import type { createBaseState } from "../git/base-state"
import type { createGitState } from "../git/git-state"
import type { createMergeAndDiscard } from "../git/merge-discard"
import type { createFolderMenu } from "../groups/folder-menu"
import { createHold } from "../hold"
import { basename, GROUP_KEY_PREFIX } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { createBranchPrs } from "../prs/branch-prs"
import type { createReviewFlow } from "../review/review-flow"
import { ScrollingText } from "../scrolling-text"
import type { ProjectGroup, SessionRow, WorktreeGroup } from "../session-types"
import type { createMoves } from "../sessions/moves"
import type { createActivity } from "./activity"
import type { createFilterState } from "./filter-state"
import { createFolderDrag } from "./folder-drag"
import type { createGrouping } from "./grouping"
import type { createSessionMarks } from "./session-marks"
import type { createSessionMenu } from "./session-menu"
import type { createSessionTabs } from "./session-tabs"
import { createAgentPreview } from "./agent-preview"
import { createCollisions } from "./collisions"

export type SidebarItemsDeps = {
  activeID: ReturnType<typeof createSessionMarks>["activeID"]
  archive: ReturnType<typeof createMoves>["archive"]
  move: ReturnType<typeof createMoves>["move"]
  baseState: ReturnType<typeof createBaseState>["baseState"]
  branch: ReturnType<typeof createBranchPrs>["branch"]
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  canAskAlias: ReturnType<typeof createNewSessionFlow>["canAskAlias"]
  collapsed: ReturnType<typeof createGrouping>["collapsed"]
  ctx: GuiContext
  elapsed: ReturnType<typeof createActivity>["elapsed"]
  folderGroups: ReturnType<typeof createGrouping>["folderGroups"]
  folderMenu: ReturnType<typeof createFolderMenu>["folderMenu"]
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  groupFor: ReturnType<typeof createGrouping>["groupFor"]
  GroupIconSvg: ReturnType<typeof createFolderMenu>["GroupIconSvg"]
  groupMenu: ReturnType<typeof createFolderMenu>["groupMenu"]
  isMac: boolean
  labelNow: ReturnType<typeof createActivity>["labelNow"]
  limits: Record<string, number>
  mergeBase: ReturnType<typeof createMergeAndDiscard>["mergeBase"]
  needsAttention: ReturnType<typeof createActivity>["needsAttention"]
  openFolderPr: (directory: string, pr: BranchPullRequest) => Promise<void>
  openGroupDialog: ReturnType<typeof createFolderMenu>["openGroupDialog"]
  openMenu: ReturnType<typeof createContextMenu>["openMenu"]
  openSession: (id: string) => void
  pickFolder: ReturnType<typeof createNewSessionFlow>["pickFolder"]
  pinnedGlobally: ReturnType<typeof createSessionMenu>["pinnedGlobally"]
  pinnedLocally: ReturnType<typeof createSessionMenu>["pinnedLocally"]
  PrMark: ReturnType<typeof createReviewFlow>["PrMark"]
  prSummary: ReturnType<typeof createBranchPrs>["prSummary"]
  PrTooltip: ReturnType<typeof createBranchPrs>["PrTooltip"]
  pull: (directory: string) => Promise<void>
  push: (directory: string) => void
  running: ReturnType<typeof createActivity>["running"]
  SearchContext: ReturnType<typeof createFilterState>["SearchContext"]
  sessionMenu: ReturnType<typeof createSessionMenu>["sessionMenu"]
  sessionsById: Accessor<Map<string, SessionRow>>
  sessionStep: () => number
  setFolderGroups: ReturnType<typeof createGrouping>["setFolderGroups"]
  setLimits: SetStoreFunction<Record<string, number>>
  setPin: ReturnType<typeof createSessionMenu>["setPin"]
  showChanges: ReturnType<typeof createChangesWiring>["showChanges"]
  stores: GuiStores
  syncSpin: ReturnType<typeof createSessionTabs>["syncSpin"]
  toggleCollapsed: ReturnType<typeof createGrouping>["toggleCollapsed"]
  ui: Ui
  unread: ReturnType<typeof createSessionMarks>["unread"]
}

export function createSidebarItems(deps: SidebarItemsDeps) {
  const {
    activeID,
    archive,
    baseState,
    branch,
    branchPr,
    canAskAlias,
    collapsed,
    ctx,
    elapsed,
    folderGroups,
    folderMenu,
    gitStates,
    groupFor,
    GroupIconSvg,
    groupMenu,
    isMac,
    labelNow,
    limits,
    mergeBase,
    needsAttention,
    openFolderPr,
    openGroupDialog,
    openMenu,
    openSession,
    pickFolder,
    pinnedGlobally,
    pinnedLocally,
    PrMark,
    prSummary,
    PrTooltip,
    pull,
    push,
    running,
    SearchContext,
    sessionMenu,
    sessionsById,
    sessionStep,
    setFolderGroups,
    setLimits,
    setPin,
    showChanges,
    stores,
    syncSpin,
    toggleCollapsed,
    ui,
    unread,
  } = deps

  const preview = createAgentPreview(deps)
  const collisions = createCollisions(deps)
  const SessionItem = (props: {
    id: string
    folder?: boolean
    context?: boolean
    hidePin?: boolean
    /** The row sits in a listbox. */
    option?: boolean
    onPick?: () => void
  }) => {
    const search = useContext(SearchContext)
    const session = () => sessionsById().get(props.id)
    return (
      <Show when={session()}>
        {(row) => (
          <button
            type="button"
            role={props.option ? "option" : undefined}
            class="wts-row wts-session-row"
            classList={{
              "wts-active": activeID() === row().id,
              "wts-unread": unread(row()),
            }}
            title={search.sidebar && preview.mode() === "hover" ? undefined : row().title}
            onMouseEnter={(event) => {
              if (search.sidebar) preview.hover(row(), event.currentTarget)
            }}
            onMouseLeave={preview.leave}
            onClick={(event) => {
              if (
                search.sidebar &&
                preview.mode() !== "off" &&
                event.target instanceof Element &&
                event.target.closest(".wts-spinner,.wts-elapsed,.wts-attention,.wts-dot-unread")
              )
                return preview.pin(row(), event.currentTarget)
              preview.close()
              props.onPick?.()
              openSession(row().id)
            }}
            onContextMenu={(event) => {
              preview.close()
              const anchor = event.currentTarget
              const entries = sessionMenu(row())
              if (search.sidebar && preview.mode() !== "off")
                entries.unshift({ label: ctx.t("agent.title"), run: () => preview.pin(row(), anchor) })
              openMenu(event, entries)
            }}
          >
            <Show when={!props.hidePin && (pinnedLocally(row().id) || pinnedGlobally(row().id))}>
              <span
                class="wts-pin"
                role="button"
                tabIndex={0}
                aria-label={ctx.t(pinnedGlobally(row().id) ? "unpinGlobal" : "unpin")}
                title={ctx.t(pinnedGlobally(row().id) ? "unpinGlobal" : "unpin")}
                onClick={(event) => {
                  event.stopPropagation()
                  setPin(row().id, undefined)
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return
                  event.preventDefault()
                  event.stopPropagation()
                  setPin(row().id, undefined)
                }}
              >
                <ui.Icon name="pin" size="small" />
              </span>
            </Show>
            <ScrollingText text={row().title} ellipsis="end" />
            <span
              class="wts-add wts-archive"
              role="button"
              tabIndex={0}
              aria-label={ctx.t("archive")}
              title={ctx.t("archive")}
              onClick={(event) => {
                event.stopPropagation()
                void archive(row())
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return
                event.preventDefault()
                event.stopPropagation()
                void archive(row())
              }}
            >
              <ui.Icon name="archive" size="small" />
            </span>
            <Show when={props.context}>
              <span class="wts-muted wts-context" title={branch(row().directory) ?? row().directory}>
                {basename(row().directory)}
              </span>
            </Show>
            <Switch
              fallback={
                <Show when={props.folder || !search.sidebar || stores.activityTime.value.shown}>
                  <span class="wts-muted">
                    {props.folder ? basename(row().directory) : relativeTime(row().updated, labelNow())}
                  </span>
                </Show>
              }
            >
              <Match when={needsAttention(row().id)}>
                <span class="wts-attention" title={ctx.t("waiting")}>
                  <ui.Icon name="circle-exclamation" size="small" />
                </span>
              </Match>
              <Match when={running(row().id)}>
                <Show when={elapsed(row())}>{(time) => <span class="wts-muted wts-elapsed">{time()}</span>}</Show>
                <span class="wts-spinner" title={ctx.t("running")} ref={syncSpin} />
              </Match>
              <Match when={unread(row())}>
                <span class="wts-dot wts-dot-unread" />
              </Match>
            </Switch>
          </button>
        )}
      </Show>
    )
  }

  const PinnedSection = (props: { onPick?: () => void }) => {
    const search = useContext(SearchContext)
    return (
      <Show when={search.globalPinIds().length > 0}>
        {/* The rows' pin icons mark the section, so it has no visible heading. */}
        <div class="wts-pinned" role="group" aria-label={ctx.t("pinned")}>
          <For each={search.globalPinIds()}>{(id) => <SessionItem id={id} folder onPick={props.onPick} />}</For>
        </div>
      </Show>
    )
  }

  // The counts sit inside the folder's toggle button, so they are spans acting as buttons rather than nested buttons.
  const GitItem = (props: {
    title: string
    /** Richer tooltip content; `title` still labels the item for screen readers. */
    tooltip?: JSX.Element
    placement?: "top" | "bottom"
    class?: string
    run: () => void
    children: JSX.Element
  }) => {
    const activate = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      props.run()
    }
    // The desktop app doesn't show native title tooltips, so the explanation goes in the app's own tooltip.
    return (
      <ui.Tooltip value={props.tooltip ?? props.title} placement={props.placement}>
        <span
          class={props.class ? `wts-git-item ${props.class}` : "wts-git-item"}
          role="button"
          tabIndex={0}
          aria-label={props.title}
          onClick={activate}
          onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && activate(event)}
        >
          {props.children}
        </span>
      </ui.Tooltip>
    )
  }

  // The checked-out branch's PR: the icon keeps GitHub's state colour, and a corner dot shows how close an open PR
  // is to merging. Clicking opens the PR panel; the tooltip has the full summary.
  const BranchPrIcon = (props: {
    directory: string
    onPick?: () => void
    placement?: "top" | "bottom"
    showRepo?: boolean
  }) => (
    <Show when={branchPr(props.directory)}>
      {(current) => (
        <GitItem
          class={`wts-branch-pr wts-branch-pr-${current().state}`}
          title={prSummary(current(), props.directory, props.showRepo)}
          tooltip={<PrTooltip pr={current()} directory={props.directory} showRepo={props.showRepo} />}
          placement={props.placement}
          run={() => {
            props.onPick?.()
            void openFolderPr(props.directory, current())
          }}
        >
          <PrMark pr={current()} />
        </GitItem>
      )}
    </Show>
  )

  // `lead` puts the dot in the PR icon's slot before the branch.
  const BaseDot = (props: { directory: string; onPick?: () => void; lead?: boolean }) => {
    const behind = () => {
      const state = baseState(props.directory)
      return state?.count ? state : undefined
    }
    return (
      <Show when={stores.gitLine.value.shown && behind()}>
        {(state) => (
          <GitItem
            class={props.lead ? "wts-base-dot wts-base-dot-lead" : "wts-base-dot"}
            title={ctx.t("git.baseTip", { base: state().label, count: state().count })}
            run={() => {
              void mergeBase(props.directory, state())
              props.onPick?.()
            }}
          >
            <span data-stale={state().count >= 50} />
          </GitItem>
        )}
      </Show>
    )
  }
  const GitLine = (props: { directory: string; onPick?: () => void }) => {
    const state = () => gitStates()[props.directory]
    const visible = () => stores.gitLine.value.shown && (!!state()?.behind || !!state()?.ahead || !!state()?.changes)
    const then = (action: () => void) => () => {
      props.onPick?.()
      action()
    }
    return (
      <Show when={visible()}>
        <span class="wts-subtext wts-git">
          <Show when={state()?.behind}>
            {(count) => (
              <GitItem
                title={`${ctx.t("git.behind", { count: count() })} · ${ctx.t("git.pull")}`}
                run={then(() => void pull(props.directory))}
              >
                <ui.Icon name="arrow-up" size="small" class="wts-git-icon wts-git-down" />
                {count()}
              </GitItem>
            )}
          </Show>
          <Show when={state()?.ahead}>
            {(count) => (
              <GitItem
                title={`${ctx.t("git.ahead", { count: count() })} · ${ctx.t("git.push")}`}
                run={then(() => push(props.directory))}
              >
                <ui.Icon name="arrow-up" size="small" class="wts-git-icon" />
                {count()}
              </GitItem>
            )}
          </Show>
          <Show when={state()?.changes}>
            {(count) => (
              <GitItem
                title={`${ctx.t("git.changes", { count: count() })} · ${ctx.t("changes")}`}
                run={then(() => void showChanges({ directory: props.directory, working: true }))}
              >
                <ui.Icon name={ctx.icons.changes} size="small" class="wts-git-icon" />
                {count()}
              </GitItem>
            )}
          </Show>
        </span>
      </Show>
    )
  }

  const WorktreeNode = (props: {
    id: string
    item: () => { project: ProjectGroup; worktree: WorktreeGroup } | undefined
    flat?: boolean
    onPick?: () => void
  }) => {
    const search = useContext(SearchContext)
    const key = props.id
    return (
      <Show when={props.item()}>
        {(entry) => {
          const directory = () => entry().worktree.directory
          const name = () => branch(directory()) ?? basename(directory())
          const limit = () => limits[key] ?? sessionStep()
          const sessions = () => entry().worktree.sessions.filter((session) => !pinnedGlobally(session.id))
          const pinned = () => sessions().filter((session) => pinnedLocally(session.id))
          const rest = () => sessions().filter((session) => !pinnedLocally(session.id))
          // While the activity strip narrows the list, folders open so their matching sessions show.
          const folded = () => collapsed(key) && !search.narrowed()
          const shown = () => {
            if (search.filtering()) return [...pinned(), ...rest()]
            const head = rest().slice(0, limit())
            const active = rest().find((session, index) => index >= limit() && session.id === activeID())
            return [...pinned(), ...head, ...(active ? [active] : [])]
          }
          const shownIds = createMemo(() => shown().map((session) => session.id))
          const hidden = () => (search.filtering() ? 0 : Math.max(0, rest().length - limit()))
          const hiddenSessions = createMemo(() => {
            if (hidden() === 0) return []
            const visible = new Set(shownIds())
            return rest().filter((session) => !visible.has(session.id))
          })
          const hiddenWaiting = () => hiddenSessions().some((session) => needsAttention(session.id))
          const hiddenUnread = () => hiddenSessions().filter(unread).length
          const unreadCount = () => sessions().filter(unread).length
          const anyRunning = () => sessions().some((session) => running(session.id))
          const anyWaiting = () => sessions().some((session) => needsAttention(session.id))
          // The same rows show in the pop-up's All tab, which passes `onPick` and keeps its own remembered choice.
          const addSource = (): AliasSource => (props.onPick ? "popup" : "sidebar")
          const addHold = createHold(() => {
            if (!canAskAlias(addSource())) return false
            pickFolder(directory(), props.onPick, { ask: true })
            return true
          })
          return (
            <div
              class="wts-worktree"
              classList={{ "wts-flat": props.flat, "wts-collapsed": folded() || shownIds().length === 0 }}
            >
              <div
                class="wts-row wts-worktree-row"
                // A collapsed folder stands in for the open session it hides.
                classList={{
                  "wts-active": folded() && sessions().some((session) => session.id === activeID()),
                }}
                title={directory()}
                onContextMenu={(event) => openMenu(event, folderMenu(directory()))}
                {...(props.flat ? folderDragHandlers(directory) : {})}
                data-drop={
                  dropFolder() === directory()
                    ? ctx.t(groupFor(directory()) ? "group.dropAdd" : "group.drop")
                    : undefined
                }
              >
                <button
                  type="button"
                  class="wts-worktree-toggle"
                  classList={{
                    "wts-folder-empty": sessions().length === 0,
                    "wts-unread": unreadCount() > 0,
                  }}
                  onClick={() => toggleCollapsed(key)}
                >
                  <Show when={!props.flat}>
                    <ui.Icon name={folded() ? "chevron-right" : "chevron-down"} size="small" class="wts-chevron" />
                  </Show>
                  <Show
                    when={!props.flat}
                    fallback={
                      <>
                        <ui.Icon
                          name={folded() ? "folder" : ctx.icons.folderOpen}
                          size="small"
                          class="wts-folder-icon"
                        />
                        <span class="wts-stack">
                          <ScrollingText text={basename(directory())} />
                          <span class="wts-meta">
                            <Show when={stores.branchLine.value.shown || stores.gitLine.value.shown}>
                              <BranchPrIcon directory={directory()} onPick={props.onPick} />
                            </Show>
                            {/* With a PR, the PR icon's hover card says how far behind the base the branch is. */}
                            <Show when={!branchPr(directory())}>
                              <BaseDot directory={directory()} onPick={props.onPick} lead />
                            </Show>
                            <Show when={stores.branchLine.value.shown && branch(directory())}>
                              {(current) => (
                                <span class="wts-branch-line">
                                  <ScrollingText text={current()} class="wts-subtext wts-branch" fit />
                                </span>
                              )}
                            </Show>
                            <GitLine directory={directory()} onPick={props.onPick} />
                          </span>
                        </span>
                      </>
                    }
                  >
                    <ui.Icon name="branch" size="small" />
                    <span class="wts-branch-line">
                      <span class="wts-label">{name()}</span>
                      <BaseDot directory={directory()} onPick={props.onPick} />
                    </span>
                  </Show>
                  <Show when={!props.flat}>
                    <Show when={directory() === entry().project.canonical}>
                      <span class="wts-badge" title={ctx.t("root.description")}>
                        {ctx.t("root")}
                      </span>
                    </Show>
                    <span class="wts-muted">{basename(directory())}</span>
                  </Show>
                </button>
                <collisions.Warning directory={directory()} onPick={props.onPick} />
                <span class="wts-actions">
                  <button
                    type="button"
                    class="wts-add"
                    aria-label={ctx.t("newSession")}
                    title={
                      canAskAlias(addSource())
                        ? `${ctx.t("newSession")}\n${ctx.t("newSession.askHint", { key: isMac ? "⌥" : "Alt" })}`
                        : ctx.t("newSession")
                    }
                    {...addHold.handlers}
                    onClick={(event) => {
                      if (addHold.swallow(event)) return
                      pickFolder(directory(), props.onPick, { ask: event.altKey })
                    }}
                  >
                    <ui.Icon name="plus" size="small" />
                  </button>
                </span>
                <span class="wts-folder-status">
                  <Show when={folded()}>
                    <Switch>
                      <Match when={anyWaiting()}>
                        <span class="wts-attention" title={ctx.t("waiting")}>
                          <ui.Icon name="circle-exclamation" size="small" />
                        </span>
                      </Match>
                      <Match when={anyRunning()}>
                        <span class="wts-spinner" title={ctx.t("running")} ref={syncSpin} />
                      </Match>
                      <Match when={unreadCount() > 0}>
                        <span class="wts-unread-count" title={ctx.t("unreadCount", { count: unreadCount() })}>
                          <span class="wts-dot wts-dot-unread" />
                        </span>
                      </Match>
                    </Switch>
                  </Show>
                </span>
              </div>
              <Show when={!folded()}>
                <For each={shownIds()}>{(id) => <SessionItem id={id} onPick={props.onPick} />}</For>
                <Show when={hidden() > 0 || limit() > sessionStep()}>
                  <div class="wts-more">
                    <Show when={hidden() > 0}>
                      <button
                        type="button"
                        class="wts-more-button"
                        onClick={() => setLimits(key, limit() + sessionStep())}
                      >
                        {ctx.t("showMore")}
                      </button>
                      <Switch>
                        <Match when={hiddenWaiting()}>
                          <span class="wts-attention" title={ctx.t("waiting")}>
                            <ui.Icon name="circle-exclamation" size="small" />
                          </span>
                        </Match>
                        <Match when={hiddenUnread() > 0}>
                          <span class="wts-unread-count" title={ctx.t("unreadCount", { count: hiddenUnread() })}>
                            <span class="wts-dot wts-dot-unread" />
                          </span>
                        </Match>
                      </Switch>
                    </Show>
                    <Show when={limit() > sessionStep()}>
                      <button type="button" class="wts-more-button" onClick={() => setLimits(key, sessionStep())}>
                        {ctx.t("showLess")}
                      </button>
                    </Show>
                  </div>
                </Show>
              </Show>
            </div>
          )
        }}
      </Show>
    )
  }
  const { dropFolder, folderDragHandlers, groupDragHandlers, listDragHandlers } = createFolderDrag({
    folderGroups,
    groupFor,
    openGroupDialog,
    setFolderGroups,
  })

  // A folder group: its members under a rail in the group's colour, with a tag above them that collapses the group
  // into one row. Right-clicking the tag or the collapsed row opens the group's menu.
  const GroupBlock = (props: { id: string; onPick?: () => void }) => {
    const search = useContext(SearchContext)
    const key = GROUP_KEY_PREFIX + props.id
    const group = () => folderGroups().find((item) => item.id === props.id)
    const memberKeys = createMemo(() => search.groupMemberKeys(props.id), [], {
      equals: (a, b) => a.length === b.length && a.every((item, index) => item === b[index]),
    })
    const members = () => memberKeys().flatMap((item) => search.flatWorktreeByKey().get(item) ?? [])
    const folded = () => collapsed(key) && !search.narrowed()
    const memberSessions = () =>
      members().flatMap((item) => item.worktree.sessions.filter((session) => !pinnedGlobally(session.id)))
    const repos = () => [...new Set(members().map((item) => item.project.name))].join(" · ")
    const unreadCount = () => memberSessions().filter(unread).length
    return (
      <Show when={group()}>
        {(current) => (
          <div
            // wts-flat gives the folded row the folder rows' layout.
            class="wts-group wts-flat"
            data-group={current().id}
            data-color={current().color}
            classList={{ "wts-group-folded": folded(), "wts-group-named": !current().icon || !!current().showName }}
          >
            <Show
              when={!folded()}
              fallback={
                <div
                  class="wts-row wts-worktree-row wts-group-row"
                  classList={{ "wts-active": memberSessions().some((session) => session.id === activeID()) }}
                  title={current().name}
                  onContextMenu={(event) => openMenu(event, groupMenu(current()))}
                  {...groupDragHandlers(props.id)}
                  data-drop={dropFolder() === key ? ctx.t("group.dropAdd") : undefined}
                >
                  <button
                    type="button"
                    class="wts-worktree-toggle"
                    aria-expanded="false"
                    aria-label={ctx.t("group.expand", { name: current().name })}
                    onClick={() => toggleCollapsed(key)}
                  >
                    <Show
                      when={current().icon}
                      fallback={<ui.Icon name="folder" size="small" class="wts-folder-icon" />}
                    >
                      <GroupIconSvg name={current().icon} class="wts-folder-icon wts-group-svg" />
                    </Show>
                    <span class="wts-stack">
                      <ScrollingText text={current().name} />
                      <span class="wts-meta">
                        <span class="wts-branch-line">
                          <ScrollingText text={repos()} class="wts-subtext wts-branch" fit />
                        </span>
                      </span>
                    </span>
                  </button>
                  <span class="wts-folder-status">
                    <Switch>
                      <Match when={memberSessions().some((session) => needsAttention(session.id))}>
                        <span class="wts-attention" title={ctx.t("waiting")}>
                          <ui.Icon name="circle-exclamation" size="small" />
                        </span>
                      </Match>
                      <Match when={memberSessions().some((session) => running(session.id))}>
                        <span class="wts-spinner" title={ctx.t("running")} ref={syncSpin} />
                      </Match>
                      <Match when={unreadCount() > 0}>
                        <span class="wts-unread-count" title={ctx.t("unreadCount", { count: unreadCount() })}>
                          <span class="wts-dot wts-dot-unread" />
                        </span>
                      </Match>
                    </Switch>
                  </span>
                </div>
              }
            >
              <button
                type="button"
                class="wts-group-tag"
                title={current().name}
                aria-expanded="true"
                aria-label={ctx.t("group.collapse", { name: current().name })}
                onClick={() => toggleCollapsed(key)}
                onContextMenu={(event) => openMenu(event, groupMenu(current()))}
              >
                <Show when={current().icon}>
                  <GroupIconSvg name={current().icon} />
                </Show>
                <span class="wts-group-name">{current().name}</span>
              </button>
              <For each={memberKeys()}>
                {(item) => (
                  <WorktreeNode
                    id={item}
                    item={() => search.flatWorktreeByKey().get(item)}
                    flat
                    onPick={props.onPick}
                  />
                )}
              </For>
            </Show>
          </div>
        )}
      </Show>
    )
  }
  return {
    BranchPrIcon,
    GroupBlock,
    listDragHandlers,
    PinnedSection,
    SessionItem,
    WorktreeNode,
    agents: { runs: preview.runs, collisions: collisions.notices, hasOverlap: collisions.hasOverlap },
  }
}
