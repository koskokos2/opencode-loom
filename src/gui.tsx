import type { OpenCodeClient } from "@opencode/client"
import { createSidebarItems } from "./gui/sidebar/sidebar-items"
import { createFolderMenu } from "./gui/groups/folder-menu"
import { createReviewFlow } from "./gui/review/review-flow"
import { createMoves } from "./gui/sessions/moves"
import { late } from "./gui/late"
import { createPanels } from "./gui/panels"
import { createTree } from "./gui/sidebar/tree"
import { createSessionStart } from "./gui/session-start"
import {
  Command,
  createKeyed,
  MenuItem,
  Panel,
  Plugin,
  Slot,
  Style,
  TitlebarItem,
  type PanelTab,
} from "@opencode/plugin/gui"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js"
import { createStore } from "solid-js/store"
import changelog from "../CHANGELOG.md?raw"
import { changelogForDialog, latestChangelogDate, longDate } from "./changelog"
import { prRefKey, type PrRef } from "./changes-panel"
import changesCss from "./changes.css?inline"
import expandCss from "./expand.css?inline"
import {
  failureReportText,
  plainGitOutput,
  PUSH_COMMAND,
  type FailurePr,
  type FailureReport,
  type FailureState,
} from "./git-recovery"
import { createChangesWiring } from "./gui/changes/changes-wiring"
import { createContextMenu } from "./gui/context-menu"
import type { DialogTab } from "./gui/dialog/dialog-types"
import { createHints, POPUP_HINT_USES } from "./gui/dialog/hints"
import { createMessageResults } from "./gui/dialog/message-results"
import { createNewSessionFlow } from "./gui/dialog/new-session"
import { formatElapsed } from "./gui/format"
import { createBaseState } from "./gui/git/base-state"
import { createGitState } from "./gui/git/git-state"
import { createMaintenance } from "./gui/git/maintenance"
import { createMergeAndDiscard } from "./gui/git/merge-discard"
import { createRemoveWorktree } from "./gui/git/remove-worktree"
import { createRunGit } from "./gui/git/run-git"
import { heldStores } from "./gui/held-stores"
import { pluginIcons } from "./gui/icons"
import type { TeamsState } from "./gui/linear-types"
import { createLinearAccount } from "./gui/linear/linear-account"
import { createOpenInApp } from "./gui/open-in-app"
import { basename, FOLDER_NAMES, isInside } from "./gui/paths"
import { SERVER } from "./gui/plugin-context"
import type { GitAction, LoadedPr, PrReadiness, PrView, ReviewTarget } from "./gui/pr-types"
import { createBranchPrs } from "./gui/prs/branch-prs"
import { createPrDetails } from "./gui/prs/pr-details"
import { createPrList } from "./gui/prs/pr-list"
import { createPrQueue } from "./gui/prs/pr-queue"
import { setFolderFontSize, setMarqueeEnabled } from "./gui/scrolling-text"
import type { ProjectInfo, ProjectRow, SessionInfo, SessionRow } from "./gui/session-types"
import { MAX_SESSIONS } from "./gui/session-types"
import { createGitWatcherSetup } from "./gui/settings/git-watcher-setup"
import { createLinearSettings } from "./gui/settings/linear-settings"
import { createPromptSettings } from "./gui/settings/prompt-settings"
import { createSettingsEntries } from "./gui/settings/settings-entries"
import { addSettingsPage } from "./gui/settings/settings-page"
import { createActivity } from "./gui/sidebar/activity"
import { createFilterState } from "./gui/sidebar/filter-state"
import { createGrouping } from "./gui/sidebar/grouping"
import { createSidebarSearch } from "./gui/sidebar/search"
import { createSessionMarks } from "./gui/sidebar/session-marks"
import { createSessionMenu } from "./gui/sidebar/session-menu"
import { createSessionTabs } from "./gui/sidebar/session-tabs"
import { DIALOG_TABS, pluginStores } from "./gui/stores"
import { englishText } from "./gui/text/en"
import { LeftSidebarTree } from "./left-sidebar"
import { type PrPreview } from "./pr-panel"
import { asBranchPr, prKey } from "./pr-queue"
import { fillPrompt, type PromptKey, type PromptVars } from "./prompts"
import { createScheduler, type Lane } from "./requests"
import { Loom } from "./rpc"
import { type GitBranch, type GitResult, type GitState, type GitWatcher, type RepoHealth } from "./rpc/git-types"
import {
  type BranchPullRequest,
  type PullRequest,
  type PullRequestDetails,
  type PullRequests,
  type PullRequestStatuses,
  type ReviewPrItem,
  type ReviewPrSearch,
} from "./rpc/github-types"
import { type SprintPullRequest, type SprintPullRequests, type LinearTeamInfo } from "./rpc/linear-types"
import { type SessionTextSearch } from "./rpc/session-types"
import css from "./tree.css?inline"

const PAGE_SIZE = 100
const SNAPSHOT_SESSIONS = 200
const SNAPSHOT_DELAY_MS = 5_000
const REFRESH_DEBOUNCE_MS = 300

// Events that add, remove or move sessions in the list.
const SESSION_LIST_EVENTS = [
  "session.created",
  "session.deleted",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "session.forked",
] as const
const PROJECT_EVENTS = ["project.updated", "worktree.updated"] as const
// Events that change one listed session in place.
const SESSION_ROW_EVENTS = [
  "session.renamed",
  "session.execution.started",
  "session.idle",
  "session.viewed",
  "session.execution.succeeded",
] as const
const PRS_STALE_MS = 60_000
const PRS_REFRESH_MS = 180_000
// How long the PRs tab must stay selected before it loads, so Tab cycling past it doesn't run gh.
const PRS_TAB_DELAY_MS = 300
// Rows PageUp and PageDown move the pop-up's highlight.
const PAGE_ROWS = 8

export default Plugin.define({
  icons: pluginIcons,
  stores: pluginStores,
  i18n: {
    en: englishText,
  },
  setup(ctx) {
    const stores = heldStores(ctx.stores)
    ctx.add(Style, css)
    ctx.add(Style, changesCss)
    ctx.add(Style, expandCss)

    const server = () => ctx.servers.get(SERVER)
    // Until the server's list arrives, the sidebar draws the one saved at the end of the last load.
    const snapshot = stores.snapshot.value
    const [sessions, setSessions] = createSignal<SessionRow[] | undefined>(
      snapshot.sessions.length > 0
        ? snapshot.sessions.map((row) => ({
            id: row.id,
            title: row.title,
            projectID: row.projectID,
            directory: row.directory,
            updated: row.updated,
            idle: row.idle,
            viewed: row.viewed,
            busy: row.busy,
            empty: row.empty,
            model: row.providerID && row.modelID ? { providerID: row.providerID, modelID: row.modelID } : undefined,
          }))
        : undefined,
    )
    // False while the rows are the saved ones, which may be out of date.
    const [sessionsLive, setSessionsLive] = createSignal(false)
    const sessionsById = createMemo(() => new Map((sessions() ?? []).map((row) => [row.id, row])))
    const [projects, setProjects] = createSignal<ProjectRow[]>(
      snapshot.projects.map((project) => ({ ...project, directories: [...project.directories] })),
    )
    let savedSnapshot = JSON.stringify(snapshot)
    let snapshotTimer: ReturnType<typeof setTimeout> | undefined
    // Requests still in flight at cleanup must not start timers that nothing clears any more.
    let disposed = false
    const isDisposed = () => disposed
    onCleanup(() => {
      disposed = true
      clearTimeout(snapshotTimer)
    })
    // Loom's automatic reads share these slots, so the window's connections to the server always have room for the
    // app's own requests and your actions, which bypass it.
    const requests = createScheduler()
    onCleanup(() => requests.dispose())
    // Saved rows stay as they are until the live list has replaced them. Saves at most once per SNAPSHOT_DELAY_MS
    // with whatever is current then, so steady refreshes during a long run can't keep postponing it.
    const saveSnapshot = () => {
      if (isDisposed() || !sessionsLive() || snapshotTimer) return
      snapshotTimer = setTimeout(() => {
        snapshotTimer = undefined
        const next = {
          sessions: (sessions() ?? []).slice(0, SNAPSHOT_SESSIONS).map((row) => ({
            id: row.id,
            title: row.title,
            projectID: row.projectID,
            directory: row.directory,
            updated: row.updated,
            empty: row.empty,
            ...(row.idle !== undefined ? { idle: row.idle } : {}),
            ...(row.viewed !== undefined ? { viewed: row.viewed } : {}),
            ...(row.busy !== undefined ? { busy: row.busy } : {}),
            ...(row.model ? { providerID: row.model.providerID, modelID: row.model.modelID } : {}),
          })),
          projects: projects(),
          git: Object.values(gitStates()),
          prs: Object.entries(branchPrs()).map(([directory, pr]) => ({ directory, ...pr })),
        }
        const text = JSON.stringify(next)
        if (text === savedSnapshot) return
        savedSnapshot = text
        stores.snapshot.set(next)
      }, SNAPSHOT_DELAY_MS)
    }
    const [error, setError] = createSignal<unknown>()
    const [query, setQuery] = createSignal("")
    // Each pop-up tab searches something different, so each keeps its own text; all of them clear when the pop-up opens.
    const [dialogQuery, setDialogQuery] = createSignal("")
    const [activeQuery, setActiveQuery] = createSignal("")
    const [newQuery, setNewQuery] = createSignal("")
    const [prQuery, setPrQuery] = createSignal("")
    const [messagesQuery, setMessagesQuery] = createSignal("")
    // Every project, the open session's project (`here`, which follows the session), or a project by ID.
    const [messageScope, setMessageScope] = createSignal("all")
    const [messageSort, setMessageSort] = createSignal<"best" | "newest">("best")
    // History search answers by project choice and text, most recent last.
    const messageCache = new Map<string, SessionTextSearch>()

    // Every project the server knows, including the ones the sidebar leaves out, so their sessions don't look new.
    let knownProjectIds: Set<string> | undefined
    const listProjects = async (client: OpenCodeClient) => {
      const list = await client.project.list()
      knownProjectIds = new Set(list.map((project) => project.id))
      return list.filter((project) => project.id !== "global" && !project.time.archived)
    }
    const projectRow = (project: ProjectInfo, directories: string[] = []): ProjectRow => ({
      id: project.id,
      name: project.name || basename(project.canonical),
      canonical: project.canonical,
      active: project.time.active,
      // The worktree list can include the main checkout, which is the project's own folder.
      directories: [...new Set([project.canonical, ...directories])],
    })
    // Only worktrees with a strategy can be removed; the others in the list are folders OpenCode searches for checkouts.
    const withWorktrees = async (client: OpenCodeClient, list: ProjectInfo[]) => {
      const removable: string[] = []
      // False when a project's worktrees couldn't be listed, so its row may be missing folders that still exist.
      let complete = true
      const rows = await Promise.all(
        list.map(async (project) => {
          const worktrees = await client.worktree.list({ projectID: project.id }).catch(() => {
            complete = false
            return []
          })
          for (const worktree of worktrees) {
            if (worktree.strategy && worktree.directory !== project.canonical) removable.push(worktree.directory)
          }
          return projectRow(
            project,
            worktrees.map((worktree) => worktree.directory),
          )
        }),
      )
      return { rows, removable, complete }
    }
    const [removableWorktrees, setRemovableWorktrees] = createSignal<ReadonlySet<string>>(new Set())
    // The worktree list only holds what OpenCode created or last discovered, so worktrees added with git elsewhere
    // stay hidden until a refresh; one that finds changes sends `worktree.updated`, which reloads the projects.
    let worktreesRefreshing = false
    const refreshWorktrees = () => {
      const ref = server()
      if (!ref || worktreesRefreshing) return
      worktreesRefreshing = true
      void Promise.all(
        projects().map((project) =>
          requests
            .schedule("maintenance", () => ref.client.worktree.refresh({ projectID: project.id }), {
              label: "worktree.refresh",
            })
            .catch(() => {}),
        ),
      ).finally(() => (worktreesRefreshing = false))
    }

    const sessionRow = (info: SessionInfo): SessionRow => ({
      id: info.id,
      title: info.title || ctx.t("untitled"),
      projectID: info.projectID,
      directory: info.location.directory,
      // time.updated also moves on renames, reads and moves, so it doesn't say when the session last worked.
      updated: Math.max(info.time.busy ?? 0, info.time.idle ?? 0) || info.time.created,
      idle: info.time.idle,
      viewed: info.time.viewed,
      busy: info.time.busy,
      empty: !info.title && info.time.idle === undefined && info.time.busy === undefined,
      model: info.model ? { providerID: info.model.providerID, modelID: info.model.id } : undefined,
    })

    // Full loads and single-row reloads overlap, so each row keeps whichever read started last; a full load that
    // started before a row's reload would otherwise bring back the row from before the change.
    let rowSeq = 0
    const rowShownSeq = new Map<string, number>()
    let generation = 0
    /** Reloads the session list; `withProjects` also reloads projects and each one's worktree list. */
    const load = async (withProjects: boolean) => {
      const ref = server()
      if (!ref) return
      const current = ++generation
      const seq = ++rowSeq
      try {
        const projectList = withProjects ? listProjects(ref.client) : undefined
        const projectRows = projectList?.then((list) => withWorktrees(ref.client, list))
        projectRows?.catch(() => undefined)
        // With nothing drawn yet, the first page shows at once, with folders from the project list; worktrees and
        // older pages follow.
        let drawFirstPage = sessions() === undefined
        const rows: SessionRow[] = []
        let cursor: string | undefined
        do {
          const page = await ref.client.session.list(
            cursor
              ? { cursor, limit: PAGE_SIZE }
              : {
                  limit: PAGE_SIZE,
                  order: "desc",
                  parentID: null,
                  archived: false,
                },
          )
          for (const info of page.data) {
            if (info.parentID || info.time.archived) continue
            rows.push(sessionRow(info))
          }
          cursor = page.cursor.next ?? undefined
          if (drawFirstPage) {
            drawFirstPage = false
            const list = await projectList
            if (current !== generation) return
            if (list) setProjects(list.map((project) => projectRow(project)))
            setSessions([...rows])
            setError(undefined)
          }
        } while (cursor && rows.length < MAX_SESSIONS)
        const loadedProjects = await projectRows
        if (current !== generation) return
        if (loadedProjects) {
          setProjects(loadedProjects.rows)
          setRemovableWorktrees(new Set(loadedProjects.removable))
        }
        const shown = sessionsById()
        setSessions(
          rows.map((row) => {
            if ((rowShownSeq.get(row.id) ?? 0) > seq) return shown.get(row.id) ?? row
            rowShownSeq.set(row.id, seq)
            return row
          }),
        )
        setSessionsLive(true)
        setError(undefined)
        if (loadedProjects?.complete) pruneFolderGroups()
        saveSnapshot()
        // A session in a project not listed yet means the projects changed without word of it.
        const known = knownProjectIds
        if (!withProjects && known && rows.some((row) => !known.has(row.projectID))) scheduleLoad(true)
      } catch (cause) {
        if (current === generation) setError(cause)
      }
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    let pendingProjects = false
    const scheduleLoad = (withProjects: boolean) => {
      pendingProjects ||= withProjects
      clearTimeout(timer)
      timer = setTimeout(() => {
        const projects = pendingProjects
        pendingProjects = false
        void load(projects)
      }, REFRESH_DEBOUNCE_MS)
    }
    onCleanup(() => clearTimeout(timer))

    // Runs starting and ending, reads and renames change one listed row, so only that row is read again.
    const pendingRows = new Set<string>()
    let rowTimer: ReturnType<typeof setTimeout> | undefined
    const reloadRows = async () => {
      const ref = server()
      const ids = [...pendingRows]
      pendingRows.clear()
      if (!ref) return
      await Promise.all(
        ids.map(async (id) => {
          const seq = ++rowSeq
          const info = await ref.client.session.get({ sessionID: id }).catch(() => undefined)
          if (!info || isDisposed() || (rowShownSeq.get(id) ?? 0) > seq) return
          if (info.parentID || info.time.archived) return scheduleLoad(false)
          rowShownSeq.set(id, seq)
          const row = sessionRow(info)
          setSessions((rows) => rows?.map((item) => (item.id === id ? row : item)))
        }),
      )
      saveSnapshot()
    }
    const scheduleRow = (id: string) => {
      // Sessions not listed are subagents, archived or not loaded yet; the events that list them reload the list.
      if (!sessionsById().has(id)) return
      pendingRows.add(id)
      clearTimeout(rowTimer)
      rowTimer = setTimeout(() => void reloadRows(), REFRESH_DEBOUNCE_MS)
    }
    onCleanup(() => clearTimeout(rowTimer))

    createKeyed(
      () => server()?.data,
      (data) => {
        void load(true)
        void data.project.sync()
        for (const type of SESSION_LIST_EVENTS) onCleanup(data.on(type, () => scheduleLoad(false)))
        for (const type of PROJECT_EVENTS) onCleanup(data.on(type, () => scheduleLoad(true)))
        for (const type of SESSION_ROW_EVENTS)
          onCleanup(data.on(type, (event: { data: { sessionID: string } }) => scheduleRow(event.data.sessionID)))
      },
    )
    const {
      applyGit,
      gitActivity,
      gitCheckFailed,
      gitChecks,
      gitDirectories,
      gitRefreshInterval,
      gitStates,
      nextGitSeq,
      readGitBatches,
      refreshGitFor,
      withSiblingWorktrees,
    } = createGitState({
      baseHints: (...args: Parameters<typeof baseHints>) => baseHints(...args),
      busyRoots: () => busyRoots(),
      ctx,
      isDisposed,
      projects,
      requests,
      saveSnapshot,
      server,
      sessions,
      sessionsById,
      snapshot,
      stores,
    })
    // Loads you asked for, such as opening the PRs tab, go ahead of the sidebar's own background reads.
    const loadPrs = async (lane: Lane = "interactive") => {
      const direct = gitRpc()
      if (!direct || prsLoading()) return
      const rpc = requests.wrap(direct, lane)
      setPrsLoading(true)
      const failed = (result: PullRequests) => {
        if (prs()?.status === "ok" && result.status === "error") {
          setPrsRefreshError(result.message?.split("\n")[0] ?? "")
          return
        }
        setPrsRefreshError(undefined)
        setPrs(result)
      }
      try {
        const directories = gitDirectories()
        // Mine and Review requested load side by side, each list first and its review decisions and checks (GitHub's
        // slowest fields) after, so Mine's rows show as soon as their own search returns.
        const listOf = (only: "mine" | "requested") =>
          rpc.githubPullRequestList({ directories, only }) as Promise<PullRequests>
        const mineList = listOf("mine")
        const requestedList = listOf("requested").catch(() => undefined)
        // Until the statuses arrive, a PR that was already listed keeps the ones it had, so a refresh doesn't flicker.
        const known = new Map(
          [...(prs()?.prs ?? []), ...(prs()?.requested ?? [])].map((pr) => [`${pr.repo}#${pr.number}`, pr]),
        )
        const keep = (list: PullRequest[]) =>
          list.map((pr) => {
            const old = known.get(`${pr.repo}#${pr.number}`)
            return old ? { ...pr, review: old.review, checks: old.checks, mergeState: old.mergeState } : pr
          })
        // Only your own PRs need the merge state, for the sidebar's mark; it slows GitHub's answer down.
        const fillStatuses = async (list: PullRequest[], merge = false) => {
          const ids = list.flatMap((pr) => (pr.id ? [pr.id] : []))
          if (ids.length === 0) return
          // A server from before `merge` refuses it; review decisions and checks still come without it.
          const statuses = (await rpc
            .githubPullRequestStatuses(merge ? { ids, merge } : { ids })
            .catch(() => (merge ? rpc.githubPullRequestStatuses({ ids }) : undefined))
            .catch(() => undefined)) as PullRequestStatuses | undefined
          if (!statuses) return
          const fill = (items: PullRequest[]) =>
            items.map((pr) => {
              const status = pr.id ? statuses.statuses[pr.id] : undefined
              return status ? { ...pr, ...status } : pr
            })
          setPrs((current) =>
            current?.status === "ok"
              ? { ...current, prs: fill(current.prs), requested: current.requested && fill(current.requested) }
              : current,
          )
        }

        const mine = await mineList.catch(() => undefined)
        if (!mine) {
          // A server from before the split only offers the full list.
          const full = (await rpc.githubPullRequests({ directories })) as PullRequests
          if (full.status !== "ok") return failed(full)
          setPrsRefreshError(undefined)
          setPrs(full)
          setPrsLoadedAt(Date.now())
          scheduleBranchPrs(true)
          return
        }
        if (mine.status !== "ok") return failed(mine)
        setPrsRefreshError(undefined)
        const previous = prs()
        // Review requested keeps its last list, if any, until its own search returns.
        setPrs({ ...mine, prs: keep(mine.prs), requested: previous?.status === "ok" ? previous.requested : undefined })
        setPrsLoadedAt(Date.now())
        scheduleBranchPrs(true)
        const mineStatuses = fillStatuses(mine.prs, true)

        const requested = await requestedList
        if (requested?.status === "ok" && requested.requested) {
          const waiting = keep(requested.requested)
          setPrs((current) => (current?.status === "ok" ? { ...current, requested: waiting } : current))
          await Promise.all([mineStatuses, fillStatuses(waiting)])
        } else await mineStatuses
      } catch (cause) {
        failed({ status: "error", message: String(cause), repos: [], folders: {}, prs: [] })
      } finally {
        setPrsLoading(false)
      }
    }
    const {
      branch,
      branchPr,
      branchPrs,
      branchPrsOff,
      dropPrEntries,
      loadBranchPrs,
      prEntries,
      prFacts,
      prReadiness,
      prSummary,
      PrTooltip,
      scheduleBranchPrs,
      setBranchPrStatus,
    } = createBranchPrs({
      baseState: (...args: Parameters<typeof baseState>) => baseState(...args),
      ctx,
      gitDirectories,
      gitStates,
      isDisposed,
      isPr: (...args: Parameters<typeof isPr>) => isPr(...args),
      loadPrs,
      prs: () => prs(),
      requests,
      saveSnapshot,
      server,
      snapshot,
      stores,
    })
    const stripKindOf = (session: SessionRow): "waiting" | "running" | "unread" | undefined =>
      needsAttention(session.id) ? "waiting" : running(session.id) ? "running" : unread(session) ? "unread" : undefined
    const {
      collapsed,
      expandDirectory,
      folderGroups,
      folderMatches,
      groupFor,
      groupsFor,
      pruneFolderGroups,
      SESSION_STATUS_RANK,
      sessionMatches,
      sessionOrder,
      setFolderGroups,
      toggleCollapsed,
    } = createGrouping({ branch, branchPr, heldRank: () => heldRank(), projects, sessions, stores, stripKindOf })
    const { busyRoots, elapsed, labelNow, needsAttention, now, running } = createActivity({ server, sessions })
    const { activeID, heldRank, markRead, rename, setMarked, unread } = createSessionMarks({
      ctx,
      needsAttention,
      running,
      scheduleRow,
      server,
      SESSION_STATUS_RANK,
      sessions,
      stores,
    })
    const endReviewStep = (target: ReviewTarget | undefined) => {
      const step = reviewStep()
      if (!step) return
      setReviewStep(undefined)
      step.resolve(target)
    }
    const endPrStep = () => {
      const step = prStep()
      if (!step) return
      setPrStep(undefined)
      step.resolve(undefined)
    }
    const openSession = (id: string) => ctx.tabs.open({ server: SERVER, id }, { focus: true })
    const newSession = (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => {
      const running = sessionCreating.get(directory)
      if (running) return running
      const task = startNewSession(directory, options).finally(() => sessionCreating.delete(directory))
      sessionCreating.set(directory, task)
      return task
    }
    let dialog: { close(): void } | undefined
    const currentDialog = () => dialog
    // `tab` opens on that tab regardless of the Opens on setting.
    const openDialog = (tab?: DialogTab) => {
      if (dialog) return dialog.close()
      setDialogQuery("")
      setActiveQuery("")
      setNewQuery("")
      setPrQuery("")
      setMessagesQuery("")
      // A project chosen for history search is forgotten, so a later search doesn't stay narrowed to it unnoticed.
      setMessageScope("all")
      refreshWorktrees()
      const start = stores.popupTab.value.open
      const preferred =
        start === "last"
          ? stores.popupLast.value.tab
          : start === "active" && allActiveSessions().length
            ? "active"
            : "all"
      setDialogTabSignal(
        tab
          ? { tab, direct: !visibleTabs().includes(tab) }
          : { tab: visibleTabs().includes(preferred) ? preferred : visibleTabs()[0] },
      )
      // Keeps the PRs tab's count current without visiting it, at most once per PRS_REFRESH_MS, and only while gh
      // works (the branch PR icons find out at startup).
      const ghWorks = prs()?.status === "ok" || (prs() === undefined && !branchPrsOff())
      if (ghWorks && gitDirectories().length > 0 && Date.now() - prsLoadedAt() > PRS_REFRESH_MS)
        void loadPrs("background")
      dialog = ctx.dialogs.open((handle) => {
        // Built per opening, so the pop-up's grouped list isn't kept current while it's closed.
        const dialogSearch = makeSearch(dialogQuery, setDialogQuery, false)
        let usedKeyboard = false
        let visibilityDialog: { close(): void } | undefined
        const openTabVisibility = () => {
          visibilityDialog ??= ctx.dialogs.open(() => {
            onCleanup(() => (visibilityDialog = undefined))
            return <TabVisibility />
          })
        }
        onCleanup(() => {
          dialog = undefined
          visibilityDialog?.close()
          setAliasOpenedPopup(false)
          setAliasFolder(undefined)
          setReviewOpenedPopup(false)
          endReviewStep(undefined)
          setPrStepOpenedPopup(false)
          endPrStep()
          setMoveOpenedPopup(false)
          setMoveStep(undefined)
          const uses = stores.popupHints.value.uses
          if (usedKeyboard && uses < POPUP_HINT_USES) stores.popupHints.set({ uses: uses + 1 })
        })
        let root: HTMLDivElement | undefined
        const consume = (event: KeyboardEvent) => {
          event.preventDefault()
          event.stopPropagation()
          usedKeyboard = true
        }
        // Rename, Fork and confirmations open as dialogs stacked on the pop-up; keys aimed at them are theirs.
        const elsewhere = (event: Event) => {
          const owner = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
          return !!owner && !!root && !owner.contains(root)
        }
        // The app handles Escape on the window before these handlers, except inside [data-owns-escape]. The pop-up
        // claims it while a row's menu is open, while the alias step can go back, and while the search has text.
        const ownsEscape = () =>
          menu() !== undefined ||
          (moveStep()
            ? !moveOpenedPopup()
            : reviewStep()
              ? !reviewOpenedPopup()
              : prStep()
                ? !prStepOpenedPopup()
                : aliasFolder()
                  ? !aliasOpenedPopup()
                  : tabQuery(dialogTab())[0]().length > 0)

        const moveTab = (direction: -1 | 1) => {
          const tabs = visibleTabs()
          const current = tabs.indexOf(dialogTab())
          const next =
            current < 0 ? (direction === 1 ? 0 : tabs.length - 1) : (current + tabs.length + direction) % tabs.length
          setDialogTab(tabs[next])
        }
        // Tab and Shift+Tab switch between the pop-up's tabs instead of moving focus; Cmd/Ctrl+1–5 jump to one.
        const cycleTabs = (event: KeyboardEvent) => {
          if (event.isComposing || elsewhere(event)) return
          // Cmd/Ctrl+W closes the whole pop-up, even from a row's menu or the alias step.
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "w") {
            consume(event)
            return handle.close()
          }
          if (menu()) return
          if (event.key === "Escape") {
            if (moveStep()) {
              consume(event)
              return backFromMoveStep()
            }
            if (reviewStep()) {
              consume(event)
              return backFromReviewStep()
            }
            if (prStep()) {
              consume(event)
              return backFromPrStep()
            }
            if (aliasFolder()) {
              consume(event)
              if (aliasOpenedPopup()) return handle.close()
              return setAliasFolder(undefined)
            }
            const [query, set] = tabQuery(dialogTab())
            if (!query()) return
            consume(event)
            set("")
            return
          }
          if (aliasFolder() || reviewStep() || prStep() || moveStep()) return
          if (event.key === "F6" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
            consume(event)
            if (!event.repeat) openTabVisibility()
            return
          }
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && /^[1-5]$/.test(event.key)) {
            consume(event)
            setDialogTab(DIALOG_TABS[Number(event.key) - 1])
            return
          }
          if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey) return
          consume(event)
          moveTab(event.shiftKey ? -1 : 1)
        }
        document.addEventListener("keydown", cycleTabs, true)
        onCleanup(() => document.removeEventListener("keydown", cycleTabs, true))

        // One highlight, moved by the arrow keys, the pointer, or typing a search (which picks the first match).
        // Enter acts like a click on it; so does Space while the search is empty. Search boxes point
        // aria-activedescendant at it so screen readers follow along.
        let highlighted: HTMLElement | undefined
        let highlightSource: "keys" | "pointer" | "typed" | undefined
        let rowIds = 0
        const highlight = (element: HTMLElement | undefined, source?: "keys" | "pointer" | "typed", scroll = true) => {
          highlighted?.removeAttribute("data-wts-highlight")
          highlighted?.removeAttribute("aria-selected")
          highlighted = element
          highlightSource = element ? source : undefined
          if (element) {
            element.setAttribute("data-wts-highlight", "")
            if (element.getAttribute("role") === "option") element.setAttribute("aria-selected", "true")
            if (!element.id) element.id = `wts-row-${++rowIds}`
            if (source !== "pointer") root?.setAttribute("data-wts-keys", "")
            if (scroll) element.scrollIntoView({ block: "nearest" })
          }
          for (const input of root?.querySelectorAll<HTMLInputElement>(".wts-search input") ?? []) {
            if (element) input.setAttribute("aria-activedescendant", element.id)
            else input.removeAttribute("aria-activedescendant")
          }
        }
        const ROW_SELECTOR = ".wts-list .wts-row, .wts-list .wts-more .wts-more-button"
        const rows = () =>
          [...(root?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? [])].filter(
            (element) => element.offsetParent !== null && !element.matches(":disabled"),
          )
        const MOVES: Record<string, number> = {
          ArrowDown: 1,
          ArrowUp: -1,
          PageDown: PAGE_ROWS,
          PageUp: -PAGE_ROWS,
          Home: -Infinity,
          End: Infinity,
        }
        const navigate = (event: KeyboardEvent) => {
          if (menu() || event.isComposing || elsewhere(event)) return
          if (highlighted && !highlighted.isConnected) highlight(undefined)
          const menuKey =
            (event.shiftKey && event.key === "F10") ||
            event.key === "ContextMenu" ||
            ((event.metaKey || event.ctrlKey) && event.key === ".")
          if (menuKey && highlighted) {
            consume(event)
            const rect = highlighted.getBoundingClientRect()
            setMenuFromKeyboard(true)
            highlighted.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: rect.left + 24,
                clientY: rect.bottom,
              }),
            )
            setMenuFromKeyboard(false)
            return
          }
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
            const search = root?.querySelector<HTMLInputElement>(".wts-search input")
            if (!search) return
            consume(event)
            search.focus()
            search.select()
            return
          }
          if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "Enter")) return
          if (event.target instanceof Element && event.target.closest(".wts-tabs-end")) return
          const field = event.target instanceof HTMLInputElement ? event.target : undefined
          // ⌥↵ in a search box with a message toggle flips the toggle rather than opening the highlighted row.
          if (event.altKey && field?.closest("[data-wts-message-toggle]")) return
          const move = MOVES[event.key]
          if (move !== undefined) {
            // Home and End keep moving the caret in a search that has text.
            if (!Number.isFinite(move) && field?.value) return
            const list = rows()
            if (list.length === 0) return
            consume(event)
            const last = list.length - 1
            const index = highlighted ? list.indexOf(highlighted) : -1
            const next = !Number.isFinite(move)
              ? move < 0
                ? 0
                : last
              : Math.abs(move) === 1
                ? index === -1
                  ? move === 1
                    ? 0
                    : last
                  : (index + move + list.length) % list.length
                : index === -1
                  ? move > 0
                    ? 0
                    : last
                  : Math.max(0, Math.min(last, index + move))
            highlight(list[next], "keys")
            return
          }
          // On the PRs tab, Left and Right first move through its lists, then on to the next tab.
          const segments = prSegments()
          const at = segments.indexOf(prView())
          const toward =
            event.key === "ArrowLeft" ? segments[at - 1] : event.key === "ArrowRight" ? segments[at + 1] : undefined
          if (
            toward &&
            !field?.value &&
            dialogTab() === "prs" &&
            !aliasFolder() &&
            !reviewStep() &&
            !prStep() &&
            !moveStep()
          ) {
            consume(event)
            setPrFilter(toward)
            highlight(undefined)
            highlightFirst()
            return
          }
          // A highlight left by the pointer doesn't take Left and Right away from switching tabs.
          if (
            (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
            highlightSource !== "keys" &&
            !aliasFolder() &&
            !reviewStep() &&
            !prStep() &&
            !moveStep()
          ) {
            if (field?.value) return
            consume(event)
            moveTab(event.key === "ArrowLeft" ? -1 : 1)
            return
          }
          if (!highlighted) return
          // Space types into the search unless a key or the pointer moved the highlight; Enter always takes it.
          if (event.key === "Enter" || (event.key === " " && !field?.value && highlightSource !== "typed")) {
            consume(event)
            // ⌥ may have gone down before the pop-up was listening for it.
            if (event.key === "Enter") setAskAliasKey(event.altKey)
            const target =
              highlighted instanceof HTMLButtonElement
                ? highlighted
                : highlighted.querySelector<HTMLElement>(".wts-worktree-toggle")
            target?.click()
          }
        }
        const OPENABLE = ".wts-session-row, .wts-new-row, .wts-pr-row, .wla-choice"
        // Every list keeps its first openable row highlighted, with or without a search, so Enter always acts.
        let typedFrame = 0
        const highlightFirst = (input?: HTMLInputElement, scroll = true) => {
          cancelAnimationFrame(typedFrame)
          // Waits a frame so the list has re-rendered for the new search text.
          typedFrame = requestAnimationFrame(() => {
            const list = rows()
            const field = input ?? root?.querySelector<HTMLInputElement>(".wts-search input")
            // With no search, the review step starts on its suggested folder.
            const initial = field?.value.trim() ? undefined : list.find((row) => row.matches("[data-review-initial]"))
            const first = initial ?? list.find((row) => row.matches(OPENABLE)) ?? list[0]
            if (first === highlighted && highlightSource === "typed") return
            highlight(first, "typed", scroll)
          })
        }
        const typed = (event: Event) => {
          if (elsewhere(event)) return
          const input = event.target
          if (!(input instanceof HTMLInputElement) || input.type === "checkbox" || !root?.contains(input)) return
          highlightFirst(input)
        }
        // Rows can arrive after the search text, such as a link pasted while the PRs tab is still loading. Until a key or
        // the pointer picks a row, the highlight follows the first match; a picked row that disappears is replaced too.
        // Live updates (a session starting, a PR refreshing) don't scroll a list the reader has moved.
        const listChanged = new MutationObserver(() => {
          if (highlighted?.isConnected && highlightSource !== "typed") return
          highlightFirst(undefined, !highlighted?.isConnected)
        })
        onMount(() => {
          if (root) listChanged.observe(root, { childList: true, subtree: true })
        })
        onCleanup(() => listChanged.disconnect())
        const pointed = (event: PointerEvent) => {
          if (menu()) return
          root?.removeAttribute("data-wts-keys")
          const target = event.target instanceof Element ? event.target.closest<HTMLElement>(ROW_SELECTOR) : null
          if (!target || target === highlighted || !root?.contains(target) || target.matches(":disabled")) return
          highlight(target, "pointer", false)
        }
        // ⇧ or ⌥ held on its own previews opening without checkout; typing (a capital letter, ⇧⇥) drops the preview
        // so the list doesn't flicker, while moving and Enter keep it.
        const NO_CHECKOUT_KEEPS = new Set(["Enter", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"])
        const modifiers = (event: KeyboardEvent) => {
          if (elsewhere(event)) return
          // An open menu uses ⌥ to show its alternate entries.
          if (menu()) return released()
          if (event.key === "Shift" || event.key === "Alt") {
            setAskAliasKey(event.altKey)
            return setNoCheckoutKey(event.type === "keydown" || event.shiftKey || event.altKey)
          }
          if (event.type === "keydown" && !NO_CHECKOUT_KEEPS.has(event.key)) released()
        }
        const released = () => {
          setNoCheckoutKey(false)
          setAskAliasKey(false)
        }
        document.addEventListener("keydown", navigate, true)
        document.addEventListener("input", typed, true)
        document.addEventListener("keydown", modifiers, true)
        document.addEventListener("keyup", modifiers, true)
        window.addEventListener("blur", released)
        onCleanup(() => {
          cancelAnimationFrame(typedFrame)
          cancelAnimationFrame(focusFrame)
          document.removeEventListener("keydown", navigate, true)
          document.removeEventListener("input", typed, true)
          document.removeEventListener("keydown", modifiers, true)
          document.removeEventListener("keyup", modifiers, true)
          window.removeEventListener("blur", released)
          released()
        })
        // Each tab has its own search box, so switching tabs (or leaving the alias step) puts the caret in the new one,
        // unless focus has moved to a dialog stacked on top.
        let focusFrame = 0
        const focusSearch = () => {
          cancelAnimationFrame(focusFrame)
          focusFrame = requestAnimationFrame(() => {
            const active = document.activeElement
            const owner = active instanceof Element ? active.closest('[role="dialog"]') : null
            if (owner && root && !owner.contains(root)) return
            root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
          })
        }
        let shownTab = dialogTab()
        let shownStep: unknown
        createEffect(() => {
          const { tab, direct } = dialogSelection()
          const tabs = visibleTabs()
          if (!tabs.includes(tab) && !direct) return setDialogTab(tabs[0])
          if (direct && tabs.includes(tab)) return setDialogTabSignal({ tab })
          const step = moveStep() ?? aliasFolder() ?? reviewStep() ?? prStep()
          highlight(undefined)
          if (tab !== shownTab || (shownStep && !step)) focusSearch()
          highlightFirst()
          shownTab = tab
          shownStep = step
        })
        return (
          <ui.Dialog title={ctx.t("title")} size="fit">
            <SearchContext.Provider value={dialogSearch}>
              <div
                class="wts-dialog"
                ref={root}
                data-owns-escape={ownsEscape() ? "" : undefined}
                onPointerMove={pointed}
              >
                <Show
                  when={moveStep()}
                  keyed
                  fallback={
                    <Show
                      when={reviewStep()}
                      fallback={
                        <Show
                          when={prStep()}
                          fallback={
                            <Show
                              when={aliasFolder()}
                              fallback={
                                <>
                                  <div class="wts-tabs">
                                    <div class="wts-tablist" role="tablist" aria-label={ctx.t("title")}>
                                      <For
                                        each={DIALOG_TABS.filter(
                                          (tab) => visibleTabs().includes(tab) || dialogTab() === tab,
                                        )}
                                      >
                                        {(tab) => (
                                          <button
                                            type="button"
                                            role="tab"
                                            id={`wts-tab-${tab}`}
                                            class="wts-tab"
                                            aria-selected={dialogTab() === tab}
                                            aria-controls="wts-tabpanel"
                                            tabIndex={dialogTab() === tab ? 0 : -1}
                                            onClick={() => setDialogTab(tab)}
                                          >
                                            {ctx.t(`dialog.${tab}`)}
                                            <Show when={tab === "active" && allActiveSessions().length}>
                                              {(count) => (
                                                <span
                                                  class="wts-tab-count"
                                                  aria-label={ctx.plural("dialog.tabCount.active", count())}
                                                >
                                                  {count()}
                                                </span>
                                              )}
                                            </Show>
                                          </button>
                                        )}
                                      </For>
                                    </div>
                                    <span class="wts-tabs-end">
                                      <KeyHints />
                                      <ui.Tooltip
                                        placement="bottom"
                                        value={ctx.t("dialog.tabVisibility")}
                                        keys={["F6"]}
                                      >
                                        <ui.IconButton
                                          icon="eye"
                                          size="small"
                                          variant="ghost-muted"
                                          label={ctx.t("dialog.tabVisibility")}
                                          onClick={openTabVisibility}
                                        />
                                      </ui.Tooltip>
                                    </span>
                                  </div>
                                  <div
                                    class="wts-tabpanel"
                                    id="wts-tabpanel"
                                    role="tabpanel"
                                    aria-labelledby={`wts-tab-${dialogTab()}`}
                                  >
                                    <Switch>
                                      <Match when={dialogTab() === "all"}>
                                        <Tree flat onPick={handle.close} />
                                      </Match>
                                      <Match when={dialogTab() === "active"}>
                                        <ActiveList onPick={handle.close} onTab={setDialogTab} />
                                      </Match>
                                      <Match when={dialogTab() === "new"}>
                                        <NewList onPick={handle.close} />
                                      </Match>
                                      <Match when={dialogTab() === "prs"}>
                                        <PrList />
                                      </Match>
                                      <Match when={dialogTab() === "messages"}>
                                        <MessageSearch onPick={handle.close} />
                                      </Match>
                                    </Switch>
                                  </div>
                                </>
                              }
                            >
                              {(folder) => (
                                <aliases.Step
                                  folder={basename(folder())}
                                  onBack={() => {
                                    setAliasOpenedPopup(false)
                                    setAliasFolder(undefined)
                                  }}
                                  onPick={(choice, remember) => {
                                    const source = aliasSource()
                                    // Unticking the box when the step was asked for over a remembered choice forgets it.
                                    if (remember || stores.rememberAlias.value[source]) {
                                      stores.rememberAlias.update((draft) => {
                                        draft[source] = remember ? aliases.encode(choice) : ""
                                      })
                                    }
                                    void finishWithAlias(folder(), choice)
                                  }}
                                  remembered={!!rememberedChoice(aliasSource())}
                                  rememberHint={ctx.t(`aliases.rememberHint.${aliasSource()}`)}
                                  end={<KeyHints />}
                                />
                              )}
                            </Show>
                          }
                        >
                          {(step) => <PrStep step={step()} end={<KeyHints />} />}
                        </Show>
                      }
                    >
                      {(step) => <ReviewStep step={step()} end={<KeyHints />} />}
                    </Show>
                  }
                >
                  {(session) => <MoveStep session={session} end={<KeyHints />} />}
                </Show>
                <HintFooter />
              </div>
            </SearchContext.Provider>
          </ui.Dialog>
        )
      })
    }
    const {
      archive,
      archivingHere,
      backFromMoveStep,
      finishMove,
      fork,
      move,
      moveOpenedPopup,
      moveStep,
      setArchived,
      setMoveOpenedPopup,
      setMoveStep,
      visited,
      whenRouted,
    } = createMoves({
      activeID,
      ctx,
      currentDialog,
      endPrStep,
      endReviewStep,
      expandDirectory,
      markArchived: (...args: Parameters<typeof markArchived>) => markArchived(...args),
      newSession,
      openDialog,
      openSession,
      pinnedGlobally: (...args: Parameters<typeof pinnedGlobally>) => pinnedGlobally(...args),
      pinnedLocally: (...args: Parameters<typeof pinnedLocally>) => pinnedLocally(...args),
      scheduleLoad,
      server,
      sessionOrder,
      sessions,
      setAliasFolder: late(() => setAliasFolder),
      stores,
    })
    const { ContextMenu, menu, openMenu, setMenuFromKeyboard } = createContextMenu({ ctx })
    const { hiddenFolders, pinnedGlobally, pinnedLocally, pinsFor, sessionMenu, setHidden, setPin } = createSessionMenu(
      {
        archive,
        ctx,
        fork,
        markRead,
        move,
        rename,
        sessionMatches,
        sessions,
        setMarked,
        showChanges: (...args: Parameters<typeof showChanges>) => showChanges(...args),
        stores,
        unread,
      },
    )
    const terminalText = (raw: string) =>
      plainGitOutput(raw)
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((line) => line.slice(line.lastIndexOf("\r") + 1))
        .join("\n")
        .trim()

    // Turns git's output into one line a person can read at a glance.
    const gitSummary = (action: GitAction, result: GitResult, target?: string) => {
      const text = terminalText(result.output)
      if (!result.ok) {
        const reason = text
          .split("\n")
          .find((line) => /^(fatal:|error:|CONFLICT\b)/.test(line))
          ?.replace(/^(fatal|error):\s*/, "")
        return reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : ctx.t("git.failedGeneric")
      }
      if (action === "merge" && result.stashBackup) return ctx.t("git.mergedWithBackup", { base: target ?? "" })
      if (action === "merge")
        return /Already up.to.date/i.test(text)
          ? ctx.t("git.upToDate")
          : ctx.t("git.mergedBase", { base: target ?? "" })
      if (action === "rebase" && result.stashBackup) return ctx.t("git.rebasedWithBackup", { base: target ?? "" })
      if (action === "rebase")
        return /up.to.date/i.test(text) ? ctx.t("git.upToDate") : ctx.t("git.rebasedBase", { base: target ?? "" })
      if (action === "pull") {
        if (result.stashBackup) return ctx.t("git.pulledWithBackup")
        if (/Already up.to.date/i.test(text)) return ctx.t("git.upToDate")
        const changed = /(\d+) files? changed/.exec(text)
        return changed ? ctx.plural("git.pulledFiles", Number(changed[1])) : ctx.t("git.pulled")
      }
      if (action === "push") {
        if (/Everything up-to-date/i.test(text)) return ctx.t("git.upToDate")
        const ref = /->\s+(\S+)/.exec(text)?.[1]
        return ref ? ctx.t("git.pushedTo", { ref }) : ctx.t("git.pushed")
      }
      if (result.stashBackup) return ctx.t("git.switchedWithBackup", { branch: target ?? "" })
      return ctx.t("git.switchedTo", { branch: target ?? "" })
    }

    const lastLine = (raw: string) => terminalText(raw).split("\n").filter(Boolean).at(-1) ?? ""

    // One git action per folder: asking for another while one runs, maybe with its dialog in the background, brings
    // that one back instead. "preparing" holds the folder while an action is still asking which branch or confirming.
    const gitRuns = new Map<string, { reveal: () => void } | "preparing">()
    const prepareGit = async (directory: string, steps: () => Promise<void>) => {
      const existing = gitRuns.get(directory)
      if (existing) {
        if (existing !== "preparing") existing.reveal()
        return
      }
      gitRuns.set(directory, "preparing")
      try {
        await steps()
      } finally {
        if (gitRuns.get(directory) === "preparing") gitRuns.delete(directory)
      }
    }
    const gitRpc = () => server()?.client.rpc(Loom)
    // What the sidebar last read of the folder, kept with a failure so the agent can tell what changed since.
    const stateSnapshot = (directory: string) => {
      const state = gitStates()[directory]
      return state ? toFailureState(state) : undefined
    }
    // Sends a failed action to the agent in a fresh session: the report quoted, with the generic recovery prompt
    // unless `comment` replaces it. The session starts in the folder the action ran in, or `in`.
    const fixFailure = (report: FailureReport, options: { comment?: string; in?: string } = {}) =>
      sendToNewSession(options.in ?? report.directory, {
        text: failureReportText(report),
        comment: options.comment ?? prompt("fix.actionPrompt", { action: report.action }),
        label: report.source.replace(/^Loom's /, ""),
        subject: `Failed: ${report.action}, in ${report.directory}`,
      })
    let healthChecking = false
    let healthAgain: boolean | undefined
    // Background checks run only in the focused window, like fetches; the server decides which repos are due.
    const checkRepoHealth = async (fresh = false) => {
      const ref = server()
      const settings = stores.maintenance.value
      const directories = gitDirectories()
      if (!ref || isDisposed() || !settings.enabled || directories.length === 0 || document.hidden) return
      if (!fresh && !document.hasFocus()) return
      if (healthChecking) {
        healthAgain = healthAgain || fresh
        return
      }
      healthChecking = true
      try {
        const rpc = ref.client.rpc(Loom)
        const { repos } = (await requests.schedule(
          fresh ? "interactive" : "maintenance",
          () =>
            rpc.gitHealth(
              {
                directories,
                branches: settings.branches,
                stashes: settings.stashes,
                ...(fresh ? { fresh: true } : {}),
              },
              { signal: ctx.signal },
            ),
          { label: "gitHealth", signal: ctx.signal },
        )) as { repos: RepoHealth[] }
        if (isDisposed() || !stores.maintenance.value.enabled) return
        for (const health of repos) {
          if (health.issues.length === 0) {
            setRepoHealth(health.repo, undefined)
            closeMaintenanceToast(health.repo)
            continue
          }
          setRepoHealth(health.repo, health)
          remindMaintenance(health)
        }
      } catch {
        // The server part may still be loading; the next tick retries.
      } finally {
        healthChecking = false
        if (healthAgain !== undefined && !isDisposed()) {
          const again = healthAgain
          healthAgain = undefined
          void checkRepoHealth(again)
        }
      }
    }
    const prompt = (key: PromptKey, vars?: PromptVars) => fillPrompt(customPrompt(key) ?? defaultPrompt(key), vars)

    const ui = ctx.ui
    const isMac = ctx.desktop?.os === "macos" || (typeof navigator !== "undefined" && /Mac/i.test(navigator.platform))
    const runGit = createRunGit({
      branch,
      checkRepoHealth,
      ctx,
      fixFailure,
      gitRpc,
      gitRuns,
      gitSummary,
      lastLine,
      prompt,
      refreshGitFor,
      scheduleBranchPrs,
      stateSnapshot,
      terminalText,
      ui,
      withSiblingWorktrees,
    })

    // Includes sessions opened in a folder under the worktree, since git actions change their files too, but not ones
    // in another worktree placed inside it, which git actions here leave alone.
    const runningInside = (directory: string) => {
      const nested = projects()
        .flatMap((project) => project.directories)
        .filter((other) => other !== directory && isInside(directory, other))
      return (sessions() ?? []).some(
        (session) =>
          isInside(directory, session.directory) &&
          !nested.some((other) => isInside(other, session.directory)) &&
          running(session.id),
      )
    }
    const confirmIfRunning = async (directory: string, title: string) => {
      if (!runningInside(directory)) return true
      return ctx.dialogs.confirm({
        title,
        description: ctx.t("git.runningWarning"),
        confirm: ctx.t("git.continue"),
      })
    }

    const pull = (directory: string) =>
      prepareGit(directory, async () => {
        if (!(await confirmIfRunning(directory, ctx.t("git.title.pull")))) return
        runPull(directory)
      })

    // A pull that local changes would block offers to stash them, pull, then reapply them; only a stashed pull that
    // still fails goes to Fix in new session.
    const runPull = (directory: string, stash = false) => {
      const target = branch(directory)
      runGit({
        action: "pull",
        directory,
        start: (rpc, runID) => rpc.gitPull({ directory, runID, ...(stash && { stash: true }) }) as Promise<GitResult>,
        retry: stash
          ? undefined
          : {
              label: ctx.t("git.stashPull"),
              when: (done) =>
                /would be overwritten by (?:merge|checkout)|commit your changes or stash them|commit or stash them|cannot pull with rebase/i.test(
                  done.output,
                ),
              run: () => runPull(directory, true),
            },
        fix: {
          action: target ? `pull ${target} into this folder` : "pull into this folder",
          command: "git pull --progress",
          source: stash ? "Loom's Pull, retried as Stash, pull and reapply" : "Loom's Pull",
          pr: failurePr(directory),
          details: stash
            ? [
                {
                  label: "How Loom ran it",
                  text: "stashed all local changes including untracked files, pulled, then reapplied the stash with --index",
                },
              ]
            : undefined,
        },
      })
    }

    const push = (directory: string) => {
      const target = branch(directory)
      runGit({
        action: "push",
        directory,
        start: (rpc, runID) => rpc.gitPush({ directory, runID }) as Promise<GitResult>,
        // A fork checkout counts ↑ against the PR's latest commit, which only the PR refresh brings in.
        onDone: (done) => {
          if (done.ok && gitStates()[directory]?.tracking) scheduleBranchPrs(true)
        },
        fix: {
          action: target ? `push ${target}` : "push the checked-out branch",
          command: PUSH_COMMAND,
          source: "Loom's Push",
          pr: failurePr(directory),
        },
      })
    }

    const switchBranch = (directory: string) => prepareGit(directory, () => pickAndSwitch(directory))
    const checkoutBranch = (directory: string, name: string) =>
      prepareGit(directory, () => checkoutNamed(directory, name))

    const pickAndSwitch = async (directory: string) => {
      const rpc = gitRpc()
      if (!rpc) return
      let list: { current?: string; defaultBranch?: string; home?: string; branches: GitBranch[] }
      try {
        list = (await rpc.gitBranches({ directory })) as {
          current?: string
          defaultBranch?: string
          home?: string
          branches: GitBranch[]
        }
      } catch {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("git.branchesFailed"),
        })
        return
      }
      const branches = list.branches.filter((branch) => branch.remote || branch.name !== list.current)
      // The folder's base leads the list unless it's already checked out: a linked worktree's own branch, else where
      // its work goes (its PR's target, else the repo's default), as the local branch when there is one, else origin's.
      const baseName =
        list.home ??
        commitBase(directory) ??
        list.defaultBranch ??
        ["main", "master"].find((name) =>
          list.branches.some((branch) => branch.name === name || branch.name === `origin/${name}`),
        )
      const base =
        baseName && baseName !== list.current
          ? (branches.find((branch) => !branch.remote && branch.name === baseName) ??
            branches.find((branch) => branch.remote && branch.name === `origin/${baseName}`))
          : undefined
      const choice = await ctx.dialogs.select<GitBranch>({
        title: ctx.t("git.switchTitle", { folder: basename(directory) }),
        placeholder: ctx.t("git.switchPlaceholder"),
        options: (base ? [base, ...branches.filter((branch) => branch !== base)] : branches).map((branch) => ({
          title: branch.name,
          value: branch,
          group: ctx.t(branch.remote ? "git.remoteBranches" : "git.localBranches"),
          description:
            [
              branch === base ? ctx.t("git.baseBranch") : undefined,
              branch.worktree ? ctx.t("git.openIn", { folder: basename(branch.worktree) }) : undefined,
            ]
              .filter(Boolean)
              .join(" · ") || undefined,
        })),
      })
      if (!choice) return
      if (choice.worktree) {
        await ctx.dialogs.alert({
          title: ctx.t("git.switchTitle", { folder: basename(directory) }),
          description: ctx.t("git.branchInUse", {
            branch: choice.name,
            folder: choice.worktree,
          }),
        })
        return
      }
      const target = choice.remote ? choice.name.slice(choice.name.indexOf("/") + 1) : choice.name
      if (!(await confirmIfRunning(directory, ctx.t("git.title.switch")))) return
      runSwitch(directory, target, choice)
    }

    // A switch that local changes would overwrite offers to stash them, switch, then reapply them on the new branch.
    const runSwitch = (directory: string, target: string, choice: GitBranch, stash = false) =>
      runGit({
        action: "switch",
        directory,
        target,
        start: (rpc, runID) =>
          rpc.gitSwitch({
            directory,
            runID,
            branch: choice.name,
            remote: choice.remote,
            ...(stash && { stash: true }),
          }) as Promise<GitResult>,
        retry: stash
          ? undefined
          : {
              label: ctx.t("git.stashSwitch"),
              when: (done) => /would be overwritten by checkout|commit your changes or stash them/i.test(done.output),
              run: () => runSwitch(directory, target, choice, true),
            },
        fix: {
          action: `switch this folder to branch ${target}`,
          command: choice.remote
            ? `git switch --track ${choice.name} (or git switch ${target} if that local branch exists)`
            : `git switch ${choice.name}`,
          source: stash ? "Loom's Switch branch, retried as Stash, switch and reapply" : "Loom's Switch branch",
          details: [
            { label: "Chosen branch", text: choice.remote ? `${choice.name} (remote)` : `${choice.name} (local)` },
            ...(stash
              ? [
                  {
                    label: "How Loom ran it",
                    text: "stashed all local changes including untracked files, switched, then reapplied the stash with --index",
                  },
                ]
              : []),
          ],
        },
      })

    const checkoutNamed = async (directory: string, name: string) => {
      const rpc = gitRpc()
      if (!rpc) return
      let list: { current?: string; branches: GitBranch[] }
      try {
        list = (await rpc.gitBranches({ directory })) as { current?: string; branches: GitBranch[] }
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("git.branchesFailed") })
        return
      }
      const match =
        list.branches.find((item) => !item.remote && item.name === name) ??
        list.branches.find((item) => item.remote && item.name === `origin/${name}`) ??
        list.branches.find((item) => item.remote && item.name.slice(item.name.indexOf("/") + 1) === name)
      if (!match) {
        await pickAndSwitch(directory)
        return
      }
      if (match.worktree) {
        await ctx.dialogs.alert({
          title: ctx.t("git.switchTitle", { folder: basename(directory) }),
          description: ctx.t("git.branchInUse", { branch: match.name, folder: match.worktree }),
        })
        return
      }
      if (!(await confirmIfRunning(directory, ctx.t("git.title.switch")))) return
      runSwitch(directory, name, match)
    }
    const {
      automaticOpenApp,
      availableOpenApps,
      desktopApps,
      installedApps,
      openInAction,
      openInApp,
      selectedOpenApp,
    } = createOpenInApp({ ctx, stores })

    // Lists of other people's PRs know only the review decision, so their dot shows only that: red for changes
    // requested, green once approved.
    const reviewReadiness = (pr: BranchPullRequest): PrReadiness | undefined =>
      pr.state !== "open"
        ? undefined
        : pr.review === "CHANGES_REQUESTED"
          ? "attention"
          : pr.review === "APPROVED"
            ? "ready"
            : undefined
    // Opens a PR for review in `directory` without checking it out: the PR panel, with the PR's Changes tab beside it.
    const openPrPreview = async (
      directory: string,
      pr: Pick<PullRequest, "repo" | "number" | "title" | "url" | "branch" | "base" | "id">,
    ) => {
      currentDialog()?.close()
      const sessionID = await newSession(directory)
      if (!sessionID) return
      openPrWithChanges(sessionID, {
        repo: pr.repo,
        number: pr.number,
        branch: pr.branch,
        base: pr.base ?? "",
        title: pr.title,
        url: pr.url,
        ...(pr.id ? { id: pr.id } : {}),
      })
    }
    // The review starts on the PR; its Changes tab waits beside it.
    const openPrWithChanges = (sessionID: string, pr: PrPreview) => {
      setPrTarget(sessionID, { repo: pr.repo, number: pr.number })
      if (pr.base) savePrDetails(pr)
      if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
      whenRouted(sessionID, () => {
        const session = ctx.sessions.current()
        if (!session) return
        ctx.layout.open(prPanel.panelKey, session)
        ctx.layout.open(prChangesKey(session, pr), session, { tab: "append" })
      })
    }
    const {
      askAliasKey,
      backFromPrStep,
      backFromReviewStep,
      ClearSearch,
      EmptyState,
      openReview,
      PrMark,
      prStep,
      PrStep,
      prStepOpenedPopup,
      PrUpdated,
      reviewOpenedPopup,
      reviewPr,
      ReviewPrMark,
      reviewStep,
      ReviewStep,
      setAskAliasKey,
      setNoCheckoutKey,
      setPrStep,
      setPrStepOpenedPopup,
      setReviewOpenedPopup,
      setReviewStep,
    } = createReviewFlow({
      branchPr,
      confirmIfRunning,
      ctx,
      currentDialog,
      discardAll: (...args: Parameters<typeof discardAll>) => discardAll(...args),
      endPrStep,
      endReviewStep,
      fixFailure,
      gitRpc,
      gitStates,
      isMac,
      labelNow,
      newSession,
      openDialog,
      openPrPreview,
      openPrWithChanges,
      prepareGit,
      projects,
      prReadiness,
      prSummary,
      PrTooltip,
      readGitBatches,
      reviewReadiness,
      runGit,
      running,
      runningInside,
      scheduleLoad,
      server,
      sessions,
      setAliasFolder: late(() => setAliasFolder),
      setMoveStep,
      stateSnapshot,
      stores,
      ui,
      withSiblingWorktrees,
    })
    const { baseHints, baseState, commitBase, freshGitState } = createBaseState({
      applyGit,
      branch,
      branchPr,
      branchPrs,
      ctx,
      gitDirectories,
      gitRpc,
      gitStates,
      nextGitSeq,
      refreshGitFor,
      stores,
    })
    const failurePr = (directory: string): FailurePr | undefined => {
      const pr = branchPr(directory)
      return pr && pr.state !== "merged"
        ? {
            repo: pr.repo,
            number: pr.number,
            title: pr.title,
            url: pr.url,
            branch: pr.branch,
            base: pr.base,
            headSha: pr.headSha,
          }
        : undefined
    }
    const { copyText, discardAll, discardChanges, mergeBase } = createMergeAndDiscard({
      baseState,
      confirmIfRunning,
      ctx,
      failurePr,
      fixFailure,
      freshGitState,
      gitRpc,
      prepareGit,
      runGit,
      runningInside,
      stateSnapshot,
      terminalText,
    })
    const linkedWorktree = (directory: string) =>
      removableWorktrees().has(directory) && !deletingWorktrees.has(directory)
        ? projects().find((item) => item.directories.includes(directory))
        : undefined

    const deleteWorktree = async (directory: string) => {
      const ref = server()
      const project = linkedWorktree(directory)
      if (!ref || !project) return
      deletingWorktrees.add(directory)
      try {
        await removeWorktree(ref.client, project.id, project.canonical, directory)
      } finally {
        deletingWorktrees.delete(directory)
      }
    }
    const { dismissGroupSuggestion, folderMenu, GroupIconSvg, groupMenu, openGroupDialog, suggestedGroups } =
      createFolderMenu({
        baseState,
        branch,
        branchPr,
        copyText,
        ctx,
        deleteWorktree,
        desktopApps,
        discardChanges,
        folderGroups,
        gitDirectories,
        gitStates,
        groupFor,
        linkedWorktree,
        mergeBase,
        openInApp,
        projects,
        pull,
        push,
        reviewPr,
        selectedOpenApp,
        sessions,
        setFolderGroups,
        setHidden,
        showChanges: (...args: Parameters<typeof showChanges>) => showChanges(...args),
        stores,
        switchBranch,
        ui,
      })

    const deletingWorktrees = new Set<string>()

    // Unarchived top-level sessions in the worktree or a folder under it, including ones past the sidebar's limit.
    const worktreeSessions = async (client: OpenCodeClient, projectID: string, directory: string) => {
      const found = (sessions() ?? []).filter((session) => isInside(directory, session.directory))
      let cursor: string | undefined
      try {
        do {
          const page = await client.session.list(
            cursor
              ? { cursor, limit: PAGE_SIZE }
              : { limit: PAGE_SIZE, project: projectID, parentID: null, archived: false },
          )
          for (const info of page.data) {
            if (info.parentID || info.time.archived) continue
            const row = sessionRow(info)
            if (isInside(directory, row.directory)) found.push(row)
          }
          cursor = page.cursor.next ?? undefined
        } while (cursor)
      } catch {
        // The loaded sessions still cover the folder as the sidebar shows it.
      }
      return [...new Map(found.map((session) => [session.id, session])).values()]
    }

    const toFailureState = (state: GitState): FailureState => {
      const { directory: _, watched: __, ...rest } = state
      return rest
    }
    const removeWorktree = createRemoveWorktree({
      activeID,
      archivingHere,
      ctx,
      fixFailure,
      gitStates,
      newSession,
      openSession,
      running,
      scheduleLoad,
      sessions,
      setArchived,
      toFailureState,
      visited,
      worktreeSessions,
    })
    const { sendToNewSession, sessionCreating, startNewSession } = createSessionStart({
      ctx,
      expandDirectory,
      newSession,
      scheduleLoad,
      server,
      sessions,
      sessionsLive,
      whenRouted,
    })
    const {
      cleanUpRepo,
      closeMaintenanceToast,
      healthSummary,
      remindMaintenance,
      repoHealth,
      repoName,
      setMaintenanceMuted,
      setRepoHealth,
    } = createMaintenance({ checkRepoHealth, ctx, prompt, sendToNewSession, stores })

    const {
      isPr,
      prDetailsErrors,
      prDetailsOf,
      prSourceKey,
      prSources,
      readPullRequest,
      refreshPrDetails,
      savedPrSource,
      savePrDetails,
      savePrSource,
    } = createPrDetails({ gitDirectories, gitRpc, gitStates, requests, stores })
    const { customPrompt, defaultChanged, defaultPrompt, savedMemory, setPrompt } = createPromptSettings({
      ctx,
      stores,
    })
    const {
      expandedPanels,
      gitChanges,
      PolishField,
      prChangesKey,
      prViews,
      queueViews,
      scrollEntries,
      showChanges,
      showPrChanges,
    } = createChangesWiring({
      branchPr,
      commitBase,
      ctx,
      customPrompt,
      failurePr,
      fixFailure,
      gitRpc,
      gitStates,
      isPr,
      newSession,
      openInAction,
      prDetailsErrors,
      prDetailsOf,
      prompt,
      refreshGitFor,
      refreshPrDetails,
      requests,
      savedMemory,
      savePrDetails,
      scheduleBranchPrs,
      server,
      sessionsById,
      stateSnapshot,
      stores,
      switchBranch,
      whenRouted,
    })
    const [limits, setLimits] = createStore<Record<string, number>>({})
    const sessionStep = () => stores.perFolder.value.count
    createEffect(() => setMarqueeEnabled(stores.marquee.value.enabled))
    createEffect(() => {
      const px = stores.folderSize.value.px
      setFolderFontSize(px)
      const style = document.documentElement.style
      style.setProperty("--wts-folder-size", `${px}px`)
      style.setProperty("--wts-folder-tracking", px > 13 ? `${(-0.005 * (px - 13)).toFixed(3)}em` : "0")
      style.setProperty("--wts-folder-icon-top", `${Math.max(0.5, (px * 1.25 - 14) / 2).toFixed(1)}px`)
      style.setProperty("--wts-folder-line-height", `${Math.max(16, Math.round(px * 1.25))}px`)
    })
    const { cancelSearchClear, flatOf, makeSearch, openedFromSidebarSearch, sidebarProjects, sidebarSearch } =
      createSidebarSearch({
        folderGroups,
        groupFor,
        groupsFor,
        pinnedGlobally,
        pinsFor,
        projects,
        query,
        setQuery,
        stores,
      })
    // A new search, or clearing it by hand, starts over: the timer runs again from the next session opened.
    createEffect(on(query, cancelSearchClear, { defer: true }))
    onCleanup(cancelSearchClear)
    const {
      ALL_SHOWN,
      hideIdle,
      hideIdleFolders,
      idleAfterDays,
      idleFolder,
      idleFoldersHint,
      idleSession,
      pinnedSession,
      resetSidebarFilter,
      SearchContext,
      sessionFilterOn,
      sessionShow,
      setSessionShow,
      setStripFilter,
      SHOW_KINDS,
      sidebarFiltered,
      stripFilter,
    } = createFilterState({
      activeID,
      branchPr,
      ctx,
      gitStates,
      pinnedGlobally,
      pinnedLocally,
      sessions,
      sidebarSearch,
      stores,
      stripKindOf,
    })

    // Clicking a folder's PR icon opens the PR panel on the current session when it belongs to that folder,
    // otherwise starts (or reuses an empty) session in that folder.
    const openFolderPr = async (directory: string, pr: BranchPullRequest) => {
      const current = ctx.sessions.current()
      const sessionID = current?.directory === directory ? current.id : await newSession(directory)
      if (!sessionID) return
      setPrTarget(sessionID, { repo: pr.repo, number: pr.number })
      if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
      whenRouted(sessionID, () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(prPanel.panelKey, session)
      })
    }
    const { BranchPrIcon, GroupBlock, listDragHandlers, PinnedSection, SessionItem, WorktreeNode } = createSidebarItems(
      {
        activeID,
        archive,
        baseState,
        branch,
        branchPr,
        canAskAlias: (...args: Parameters<typeof canAskAlias>) => canAskAlias(...args),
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
        pickFolder: (...args: Parameters<typeof pickFolder>) => pickFolder(...args),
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
        syncSpin: (...args: Parameters<typeof syncSpin>) => syncSpin(...args),
        toggleCollapsed,
        ui,
        unread,
      },
    )
    const { markArchived, stripPrs, stripSessions, syncSpin } = createSessionTabs({
      activeID,
      allActiveSessions: () => allActiveSessions(),
      branchPr,
      ctx,
      gitDirectories,
      isDisposed,
      needsAttention,
      pinnedSession,
      prViews,
      queueViews,
      running,
      savedMemory,
      scrollEntries,
      server,
      sessionsById,
      sessionsLive,
      setStripFilter,
      stores,
      stripFilter,
      stripKindOf,
    })

    // Opens the History tab, with `text` as its search when given.
    const showMessageSearch = (text?: string) => {
      if (!currentDialog()) openDialog("messages")
      else if (visibleTabs().includes("messages")) setDialogTab("messages")
      else setDialogTabSignal({ tab: "messages", direct: true })
      if (text !== undefined) setMessagesQuery(text)
    }
    const Tree = createTree({
      isMac,
      ALL_SHOWN,
      BranchPrIcon,
      ClearSearch,
      collapsed,
      ctx,
      dismissGroupSuggestion,
      EmptyState,
      error,
      flatOf,
      folderGroups,
      GroupBlock,
      groupsFor,
      hideIdle,
      hideIdleFolders,
      idleAfterDays,
      idleFolder,
      idleFoldersHint,
      idleSession,
      listDragHandlers,
      load,
      makeSearch,
      MessageResults: (...args: Parameters<typeof MessageResults>) => MessageResults(...args),
      openedFromSidebarSearch,
      openGroupDialog,
      openSession,
      PinnedSection,
      prReadiness,
      query,
      resetSidebarFilter,
      SearchContext,
      sessionFilterOn,
      SessionItem,
      sessions,
      sessionShow,
      setQuery,
      setSessionShow,
      setStripFilter,
      SHOW_KINDS,
      showMessageSearch,
      sidebarFiltered,
      sidebarSearch,
      stores,
      stripFilter,
      stripKindOf,
      stripPrs,
      stripSessions,
      suggestedGroups,
      syncSpin,
      toggleCollapsed,
      ui,
      WorktreeNode,
    })
    const loadSprint = async (force = false, poll = false, lane: Lane = poll ? "background" : "interactive") => {
      const direct = gitRpc()
      if (!direct || sprintLoading()) return
      const rpc = requests.wrap(direct, lane)
      clearTimeout(sprintPoll)
      setSprintLoading(true)
      if (!poll) {
        setSprintTriedAt(Date.now())
        statusAsked = new Set()
      }
      const teamsKey = hiddenTeamsKey()
      const failed = (result: SprintPullRequests) => {
        if (result.status === "unavailable") setLinearReady(false)
        // GitHub can fail while Linear is still loading; keep asking so the list fills in once both answer.
        if (result.refreshing && sprintWatchers > 0)
          sprintPoll = setTimeout(() => void loadSprint(false, true), SPRINT_POLL_MS)
        if (sprint()?.status === "ok" && result.status === "error") {
          setSprintRefreshError(result.message?.split("\n")[0] ?? "")
          return
        }
        setSprintRefreshError(undefined)
        setSprint(result)
      }
      try {
        const result = (await rpc.linearSprintPrs({
          directories: gitDirectories(),
          force,
          hiddenTeams: [...stores.sprintTeams.value.hidden],
          poll,
        })) as SprintPullRequests
        if (result.status !== "ok") return failed(result)
        // Review decisions and checks already known, from the last load or the other lists, show until fresh ones
        // arrive, so a refresh doesn't flicker.
        const known = new Map<string, PullRequest>()
        for (const pr of [...(prs()?.prs ?? []), ...(prs()?.requested ?? [])]) known.set(prKey(pr), pr)
        for (const ticket of sprint()?.tickets ?? []) for (const pr of ticket.prs) known.set(prKey(pr), pr)
        const keep = (pr: SprintPullRequest) => {
          const old = known.get(prKey(pr))
          return old ? { ...pr, review: old.review, checks: old.checks } : pr
        }
        setSprintRefreshError(result.refreshError?.split("\n")[0])
        setSprint({ ...result, tickets: result.tickets.map((ticket) => ({ ...ticket, prs: ticket.prs.map(keep) })) })
        setSprintLoadedAt(result.at ?? Date.now())
        if (result.refreshing && sprintWatchers > 0)
          sprintPoll = setTimeout(() => void loadSprint(false, true), SPRINT_POLL_MS)
        const ids = [
          ...new Set(result.tickets.flatMap((ticket) => ticket.prs.flatMap((pr) => (pr.id ? [pr.id] : [])))),
        ].filter((id) => !statusAsked.has(id))
        if (ids.length === 0) return
        for (const id of ids) statusAsked.add(id)
        const statuses = (await rpc.githubPullRequestStatuses({ ids }).catch(() => undefined)) as
          PullRequestStatuses | undefined
        if (!statuses) return
        setSprint((current) =>
          current?.status === "ok"
            ? {
                ...current,
                tickets: current.tickets.map((ticket) => ({
                  ...ticket,
                  prs: ticket.prs.map((pr) => {
                    const status = pr.id ? statuses.statuses[pr.id] : undefined
                    return status ? { ...pr, ...status } : pr
                  }),
                })),
              }
            : current,
        )
      } catch (cause) {
        failed({ status: "error", message: String(cause), cycles: [], tickets: [], folders: {} })
      } finally {
        setSprintLoading(false)
        // Teams changed while this load ran: it's out of date already.
        if (hiddenTeamsKey() !== teamsKey) setSprintTriedAt(0)
      }
    }
    // Applies what the PR panel just loaded to the PRs tab's lists, ahead of their next refresh.
    const setListedPrStatus = (target: LoadedPr, waiting: number) => {
      const { review, checks, mergeState, draft, updated, title } = target
      const closed = target.state === "CLOSED" || target.state === "MERGED"
      const stale = (pr: PullRequest) =>
        isPr(pr, target) &&
        (closed ||
          pr.review !== review ||
          pr.checks !== checks ||
          pr.mergeState !== mergeState ||
          pr.draft !== draft ||
          pr.waiting !== waiting ||
          pr.updated !== updated ||
          pr.title !== title)
      const patch = <T extends PullRequest>(list: T[]) =>
        closed
          ? list.filter((pr) => !isPr(pr, target))
          : list.map((pr) => (stale(pr) ? { ...pr, review, checks, mergeState, draft, waiting, updated, title } : pr))
      const listed = prs()
      if (listed?.status === "ok" && [...listed.prs, ...(listed.requested ?? [])].some(stale))
        setPrs({ ...listed, prs: patch(listed.prs), requested: listed.requested && patch(listed.requested) })
      const linked = sprint()
      if (linked?.status === "ok" && linked.tickets.some((ticket) => ticket.prs.some(stale)))
        setSprint({ ...linked, tickets: linked.tickets.map((ticket) => ({ ...ticket, prs: patch(ticket.prs) })) })
    }
    const { prPanel, prTargetOf, setPrTarget, showPrTab } = createPanels({
      branch,
      branchPr,
      checkoutBranch,
      ctx,
      dropPrEntries,
      expandedPanels,
      fixFailure,
      gitChanges,
      gitDirectories,
      gitRpc,
      gitStates,
      isPr,
      loadBranchPrs,
      loadPrs,
      loadSprint,
      openInAction,
      PolishField,
      prDetailsErrors,
      prDetailsOf,
      prEntries,
      prompt,
      prSourceKey,
      prSources,
      prViews,
      pull,
      readPullRequest,
      refreshPrDetails,
      savedPrSource,
      savePrDetails,
      savePrSource,
      server,
      sessionsById,
      setBranchPrStatus,
      setListedPrStatus,
      showPrChanges,
      sprint: () => sprint(),
      stateSnapshot,
      stores,
    })

    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "changes",
        title: ctx.t("changes.title"),
        icon: "review",
        opened: !!session && ctx.layout.state(gitChanges.panelKey, session) !== "closed",
        run: () => {
          if (session) ctx.layout.open(gitChanges.panelKey, session)
        },
      }
    })

    ctx.add(Command, (): Command => ({
      id: "toggle",
      title: ctx.t("command.toggle"),
      group: ctx.t("title"),
      section: "navigation",
      bind: "mod+shift+e",
      run: () => openDialog(),
    }))

    // Opens the PRs tab for a pasted link; a PR link already on the clipboard (say, copied from chat) replaces the
    // search. The macOS Quick Action presses this shortcut after copying the link, so keep the two in step.
    ctx.add(Command, (): Command => ({
      id: "review-pr",
      title: ctx.t("command.reviewPr"),
      group: ctx.t("title"),
      section: "navigation",
      bind: "mod+alt+shift+e",
      run: () => {
        if (!currentDialog()) openDialog("prs")
        else if (visibleTabs().includes("prs")) setDialogTab("prs")
        else setDialogTabSignal({ tab: "prs", direct: true })
        // The app can refuse a clipboard read just after the window comes forward, as it does when the Quick
        // Action presses this shortcut, so the server reads it first. It only can on macOS.
        void (async () => {
          const server = await gitRpc()
            ?.readClipboard({})
            .catch(() => "")
          const text =
            typeof server === "string" && PR_LINK.test(server)
              ? server
              : await navigator.clipboard?.readText().catch(() => "")
          if (text && PR_LINK.test(text)) setPrQuery(text.trim())
        })()
      },
    }))
    ctx.add(Command, (): Command => ({
      id: "search-messages",
      title: ctx.t("command.searchMessages"),
      group: ctx.t("title"),
      section: "navigation",
      run: () => showMessageSearch(),
    }))

    // Shares OpenCode's Search sessions shortcut by default. The shortcut belongs to the sidebar only while its search
    // box is on screen; otherwise the command declines it and OpenCode's own search runs.
    const sidebarSearchInput = () => {
      const input = document.querySelector<HTMLInputElement>(".wts-left[data-ready] .wts-search input")
      return input && input.offsetParent !== null ? input : undefined
    }
    const focusSidebarSearch = () => {
      const input = sidebarSearchInput()
      if (!input) return false
      input.focus()
      input.select()
    }
    ctx.add(Command, (): Command => ({
      id: "search-sidebar",
      title: ctx.t("command.searchSidebar"),
      group: ctx.t("title"),
      section: "navigation",
      bind: "mod+shift+f",
      enabled: stores.left.value.mode !== "off",
      run: focusSidebarSearch,
    }))
    // Both commands sit on the same keys and OpenCode runs whichever it registered first, so the sidebar's takes the
    // key on the window, before OpenCode's keymap sees it.
    const sidebarSearchKey = (event: KeyboardEvent) => {
      if (event.isComposing || currentDialog() || stores.left.value.mode === "off") return
      if (!ctx.keybinds.matches(`${ctx.id}.search-sidebar`, event)) return
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return
      if (focusSidebarSearch() === false) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener("keydown", sidebarSearchKey, true)
    onCleanup(() => window.removeEventListener("keydown", sidebarSearchKey, true))

    // Shift+Tab also opens the pop-up, except where it still has a job: moving back through form fields, and inside
    // dialogs, menus and lists. The message box and plain page focus are taken over; the open pop-up cycles its tabs.
    const shiftTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.isComposing || currentDialog() || menu() || !stores.shiftTab.value.enabled) return
      const target = event.target instanceof Element ? event.target : undefined
      if (
        target?.closest('input, select, textarea, [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"]')
      )
        return
      event.preventDefault()
      event.stopPropagation()
      openDialog()
    }
    document.addEventListener("keydown", shiftTab, true)
    onCleanup(() => document.removeEventListener("keydown", shiftTab, true))

    // The tree's pop-up, for drafts, Home and anywhere the left sidebar isn't showing it.
    // Sessions that want a look: waiting for you first, then running, then unread; newest first within each.
    const visibleTabs = createMemo(() => {
      const tabs = DIALOG_TABS.filter((tab) => !stores.popupTabVisibility.value.hidden.includes(tab))
      return tabs.length ? tabs : ["all" as const]
    })

    const allActiveSessions = createMemo(() => {
      const rank = (session: SessionRow) =>
        needsAttention(session.id) ? 0 : running(session.id) ? 1 : unread(session) ? 2 : 3
      return (sessions() ?? [])
        .filter((session) => rank(session) < 3)
        .sort((a, b) => rank(a) - rank(b) || b.updated - a.updated)
    })
    const activeSessionIds = createMemo(() => {
      const needle = activeQuery().trim().toLowerCase()
      return allActiveSessions()
        .filter((session) => sessionMatches(session, needle))
        .map((session) => session.id)
    })

    const ActiveList = (props: { onPick?: () => void; onTab: (tab: DialogTab) => void }) => (
      <div class="wts">
        <div class="wts-search">
          <ui.TextInput
            type="search"
            label={ctx.t("search")}
            placeholder={ctx.t("search")}
            value={activeQuery()}
            onInput={setActiveQuery}
          />
        </div>
        <Show
          when={activeSessionIds().length > 0}
          fallback={
            <Show
              when={activeQuery().trim()}
              fallback={
                <EmptyState
                  actions={
                    <>
                      <Show when={visibleTabs().includes("all")}>
                        <ui.Button size="small" variant="ghost" onClick={() => props.onTab("all")}>
                          {ctx.t("dialog.showAll")}
                        </ui.Button>
                      </Show>
                      <Show when={visibleTabs().includes("new")}>
                        <ui.Button size="small" variant="ghost" onClick={() => props.onTab("new")}>
                          {ctx.t("dialog.newSession")}
                        </ui.Button>
                      </Show>
                    </>
                  }
                >
                  {ctx.t("dialog.noActive")}
                </EmptyState>
              }
            >
              <EmptyState actions={<ClearSearch set={setActiveQuery} />}>{ctx.t("empty")}</EmptyState>
            </Show>
          }
        >
          <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.active")}>
            <For each={activeSessionIds()}>
              {(id) => <SessionItem id={id} context hidePin option onPick={props.onPick} />}
            </For>
          </div>
        </Show>
      </div>
    )

    // Drops the common markdown markers from an excerpt, so agent replies read as text: fences, headings, bullets,
    // bold, inline code ticks and link targets.
    const plainText = (markdown: string) =>
      markdown
        .replace(/^\s*```[^\n]*$/gm, "")
        .replace(/^\s{0,3}#{1,6}\s+/gm, "")
        .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
        .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
        .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "$1")
        .replace(/`([^`\n]+)`/g, "$1")
        // Excerpts are cut mid-text, so a marker can lose its partner at the edge.
        .replace(/\*\*|`/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim()

    // Marks the search's words in a snippet case-insensitively, at the start of a word: the index matches whole words,
    // their other forms ("deploy" finds "deployed") and the last word as a prefix.
    const markTerms = (snippet: string, query: string) => {
      const terms = [...new Set((query.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.toLowerCase()))].sort(
        (a, b) => b.length - a.length,
      )
      if (terms.length === 0) return snippet
      // A one-letter word isn't searched as a prefix, so it only marks a whole word.
      const alternatives = terms.map((term) => (term.length > 1 ? term : `${term}(?![\\p{L}\\p{N}])`))
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${alternatives.join("|")})`, "giu")
      return snippet.split(pattern).map((part, index) => (index % 2 ? <mark>{part}</mark> : part))
    }
    const MessageResults = createMessageResults({
      activeID,
      ClearSearch,
      ctx,
      EmptyState,
      isMac,
      labelNow,
      markTerms,
      menu,
      messageCache,
      messageScope,
      messageSort,
      openMenu,
      openSession,
      plainText,
      projects,
      server,
      sessionMenu,
      sessionsById,
      setArchived,
      setMessageScope,
      setMessageSort,
      sidebarProjects,
      ui,
    })

    const MessageSearch = (props: { onPick?: () => void }) => (
      <div class="wts">
        <div class="wts-search">
          <ui.TextInput
            type="search"
            label={ctx.t("messages.search")}
            placeholder={ctx.t("messages.search")}
            value={messagesQuery()}
            onInput={setMessagesQuery}
          />
        </div>
        <MessageResults query={messagesQuery} set={setMessagesQuery} onPick={props.onPick} />
      </div>
    )

    // Each folder's session count and latest session activity.
    const folderActivity = createMemo(() => {
      const map = new Map<string, { count: number; latest: number }>()
      for (const row of sessions() ?? []) {
        const entry = map.get(row.directory) ?? { count: 0, latest: 0 }
        entry.count++
        entry.latest = Math.max(entry.latest, row.updated)
        map.set(row.directory, entry)
      }
      return map
    })
    // Most recent session activity first; folders without sessions follow alphabetically.
    const newFolders = createMemo(() => {
      const needle = newQuery().trim().toLowerCase()
      const activity = folderActivity()
      const latest = new Map([...activity].map(([directory, entry]) => [directory, entry.latest]))
      return gitDirectories()
        .filter((directory) => !needle || folderMatches(directory, needle))
        .sort(
          (a, b) =>
            (latest.get(b) ?? 0) - (latest.get(a) ?? 0) ||
            FOLDER_NAMES.compare(basename(a), basename(b)) ||
            a.localeCompare(b),
        )
    })

    // Opens the session, then the app's own model picker on it, so the list, favorites and variants are the user's.
    // The picker's command id isn't a stable API; if it ever stops existing, the session just opens without it.
    const MODEL_PICKER_COMMAND = "model.choose"
    const openModelPicker = (id: string) =>
      whenRouted(id, () => {
        const started = Date.now()
        const timer = setInterval(() => {
          if (ctx.commands.run(MODEL_PICKER_COMMAND) || Date.now() - started > 3000) clearInterval(timer)
        }, 100)
      })

    if (stores.settings.value.modelPicker) {
      stores.afterCreate.set({ do: "picker" })
      stores.settings.set({ modelPicker: false })
    }
    const {
      aliases,
      aliasFolder,
      aliasOpenedPopup,
      aliasSource,
      canAskAlias,
      finishWithAlias,
      MoveStep,
      NewList,
      pickFolder,
      rememberedChoice,
      setAliasFolder,
      setAliasOpenedPopup,
    } = createNewSessionFlow({
      askAliasKey,
      backFromMoveStep,
      branch,
      BranchPrIcon,
      ClearSearch,
      ctx,
      currentDialog,
      EmptyState,
      endReviewStep,
      finishMove,
      folderActivity,
      folderMatches,
      gitDirectories,
      groupFor,
      labelNow,
      newFolders,
      newQuery,
      newSession,
      openDialog,
      openModelPicker,
      projects,
      server,
      sessions,
      setMoveStep,
      setNewQuery,
      stores,
      ui,
      whenRouted,
    })

    // The user's open and draft pull requests in the GitHub repos behind the listed folders, through the `gh` CLI.
    const [prs, setPrs] = createSignal<PullRequests>()
    const [prsLoading, setPrsLoading] = createSignal(false)
    const [prsLoadedAt, setPrsLoadedAt] = createSignal(0)
    // A failed refresh keeps the last good list and reports here instead.
    const [prsRefreshError, setPrsRefreshError] = createSignal<string>()
    const [prFilter, setPrFilter] = createSignal<PrView>("mine")
    // A server from before Review requested existed sends no `requested`; the switch stays hidden until it does.
    const prsHaveRequested = () => prs()?.status === "ok" && !!prs()?.repos.length && prs()?.requested !== undefined

    // Tickets in the user's current Linear cycles with linked PRs, read through their Linear MCP server. Only loaded
    // while the Sprint list is shown; the server caches Linear's side, so a refresh mostly re-reads GitHub.
    const [sprint, setSprint] = createSignal<SprintPullRequests>()
    const [sprintLoading, setSprintLoading] = createSignal(false)
    const [sprintLoadedAt, setSprintLoadedAt] = createSignal(0)
    // When a load last started, successful or not; 0 makes the list due.
    const [sprintTriedAt, setSprintTriedAt] = createSignal(0)
    const [sprintRefreshError, setSprintRefreshError] = createSignal<string>()
    const {
      checkLinear,
      hiddenTeamKeys,
      hiddenTeamsKey,
      linearAuthInfo,
      linearAuthVersion,
      linearSignIn,
      LinearSignInControl,
      linearTeamList,
      loadLinearAuth,
      prSegments,
      prView,
      setLinearReady,
      setLinearTeamList,
    } = createLinearAccount({ ctx, gitRpc, prFilter, prs, prsHaveRequested, setSprintTriedAt, stores, ui })
    // While the server refreshes behind a result it already had, the list asks again every SPRINT_POLL_MS (without
    // starting another refresh) until it's done, but only while the Sprint list is on screen.
    const SPRINT_POLL_MS = 1_500
    let sprintPoll: ReturnType<typeof setTimeout> | undefined
    let sprintWatchers = 0
    onCleanup(() => clearTimeout(sprintPoll))
    // PRs whose review decision and checks were asked for since the last full load; polls only ask for new ones.
    let statusAsked = new Set<string>()
    // Your listed PR as the sidebar knows it: the sidebar's own entry where a folder has its branch checked out, so the
    // two always agree, else one built from the list, which has no approvals count or other people's comment times.
    const listedBranchPr = (pr: PullRequest): { pr: BranchPullRequest; directory?: string } => {
      const directory = prCheckedOut(pr)
      const known = directory ? branchPr(directory) : undefined
      if (known && known.repo.toLowerCase() === pr.repo.toLowerCase() && known.number === pr.number)
        return { pr: known, directory }
      return { directory, pr: asBranchPr(pr) }
    }

    // The folder checked out on the PR's branch; Review PR names a fork's branch after its owner.
    const foldersOf = (repo: string) => prs()?.folders[repo] ?? sprint()?.folders[repo] ?? []
    const prCheckedOut = (pr: PullRequest) =>
      foldersOf(pr.repo).find((item) => {
        const current = gitStates()[item]?.branch
        return current === pr.branch || (pr.fork && pr.author && current === `${pr.author}/${pr.branch}`)
      })
    const prFolder = (pr: PullRequest) => {
      const folders = foldersOf(pr.repo)
      const root = projects().find((project) => folders.includes(project.canonical))?.canonical
      return prCheckedOut(pr) ?? root ?? folders[0]
    }
    // When the current session's folder is already checked out on the PR's branch, the PR opens in that session
    // instead of a new one; if the panel already shows that PR, nothing changes. Returns false for any other session.
    const openPrInCurrent = (pr: PullRequest) => {
      const current = ctx.sessions.current()
      const checkedOut = prCheckedOut(pr)
      if (!current || !checkedOut || current.directory !== checkedOut) return false
      currentDialog()?.close()
      const target = prTargetOf(current.id)
      const shown = target?.repo === pr.repo && target.number === pr.number
      if (shown && ctx.layout.state(prPanel.panelKey, current) === "visible") return true
      if (!shown) setPrTarget(current.id, { repo: pr.repo, number: pr.number })
      ctx.layout.open(prPanel.panelKey, current)
      return true
    }
    const reviewItemOf = (pr: PullRequest): ReviewPrItem => ({
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      branch: pr.branch,
      base: pr.base ?? "",
      author: pr.author ?? "",
      draft: pr.draft,
      state: "open",
      fork: !!pr.fork,
      updated: pr.updated,
    })
    // Someone else's PR opens like a review: where it's already checked out, as it is, else through Review PR, which
    // checks it out. Either way the session gets the PR panel and Changes with the PR's commits.
    const openRequestedPr = (pr: PullRequest) => {
      if (openPrInCurrent(pr)) return
      const folder = prFolder(pr)
      if (!folder) return openPr(pr)
      const item = reviewItemOf(pr)
      const checkedOut = prCheckedOut(pr)
      if (!checkedOut) return reviewPr(folder, item)
      currentDialog()?.close()
      void openReview(checkedOut, item, { ok: true, output: "", branch: gitStates()[checkedOut]?.branch })
    }
    // A pull request link pasted into the PRs search: the folders whose origin is that repo can review it.
    const PR_LINK = /github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i
    // Folders by repo: from the PR list once it has loaded, else from the folders' origins, read when a link is pasted
    // so the link doesn't wait for the list.
    const [folderRepos, setFolderRepos] = createSignal<Record<string, string>>()
    let folderReposKey = ""
    const loadFolderRepos = () => {
      const rpc = gitRpc()
      const directories = gitDirectories()
      const key = directories.join("\n")
      if (!rpc || key === folderReposKey) return
      folderReposKey = key
      void (rpc.githubFolderRepos({ directories }) as Promise<{ repos: Record<string, string> }>)
        .then((result) => setFolderRepos(result.repos))
        .catch(() => undefined)
    }
    const repoFolders = (): Record<string, string[]> | undefined => {
      const listed = prs()
      if (listed?.status === "ok") return listed.folders
      const repos = folderRepos()
      if (!repos) return undefined
      const folders: Record<string, string[]> = {}
      for (const [directory, repo] of Object.entries(repos)) (folders[repo] ??= []).push(directory)
      return folders
    }
    // `known` is undefined while it isn't known yet which folders have the link's repo.
    const prLink = (text: string) => {
      const match = PR_LINK.exec(text.trim())
      if (!match) return undefined
      const typed = `${match[1]}/${match[2]}`.toLowerCase()
      const folders = repoFolders()
      const repo = folders ? Object.keys(folders).find((key) => key.toLowerCase() === typed) : undefined
      return {
        repo: repo ?? `${match[1]}/${match[2]}`,
        known: folders ? !!repo : undefined,
        number: Number(match[3]),
        url: match[0],
      }
    }
    // A link shows in place of the PR list, even while that list loads; when gh can't be used, its status shows instead.
    const pastedLink = () => (!prs() || prs()?.status === "ok" ? prLink(prQuery()) : undefined)
    const [linkBusy, setLinkBusy] = createSignal(false)
    const linkRoot = (repo: string) => {
      const folders = repoFolders()?.[repo] ?? []
      return projects().find((project) => folders.includes(project.canonical))?.canonical ?? folders[0]
    }
    const lookupLink = async (link: { repo: string; number: number; url: string }) => {
      const rpc = gitRpc()
      const root = linkRoot(link.repo)
      if (!rpc || !root) return undefined
      return (await rpc.githubSearchReviewPrs({ directory: root, query: `https://${link.url}` })) as ReviewPrSearch
    }
    // A pasted link is looked up right away, so a merged or closed PR is marked before it's picked.
    const [linkInfo, setLinkInfo] = createSignal<{ url: string; loading: boolean; item?: ReviewPrItem }>()
    createEffect(() => {
      const link = pastedLink()
      if (!link) return
      if (link.known === undefined) return loadFolderRepos()
      if (!link.known) return
      const url = link.url
      if (linkInfo()?.url === url) return
      setLinkInfo({ url, loading: true })
      lookupLink(link)
        .then((result) => {
          if (linkInfo()?.url !== url) return
          setLinkInfo({ url, loading: false, item: result?.items.find((entry) => entry.number === link.number) })
        })
        .catch(() => {
          if (linkInfo()?.url === url) setLinkInfo({ url, loading: false })
        })
    })
    const linkLoading = (link: { url: string; known?: boolean }) => {
      const info = linkInfo()
      return link.known === undefined || (info?.url === link.url && info.loading)
    }
    // A link to a repo no folder has is read from GitHub straight away, so access and the PR's state show before Enter.
    // A read that failed is tried again, and one over a minute old is redone, whenever the link shows again.
    const [remoteLink, setRemoteLink] = createSignal<{
      url: string
      loading: boolean
      at: number
      pr?: NonNullable<PullRequestDetails["pr"]>
    }>()
    const REMOTE_LINK_FRESH_MS = 60_000
    createEffect(() => {
      const link = pastedLink()
      if (!link || link.known !== false || !gitRpc()) return
      const url = link.url
      const known = untrack(remoteLink)
      if (known?.url === url && (known.loading || (known.pr && Date.now() - known.at < REMOTE_LINK_FRESH_MS))) return
      setRemoteLink({ url, loading: true, at: Date.now() })
      void refreshPrDetails(link).then((pr) => {
        if (remoteLink()?.url === url) setRemoteLink({ url, loading: false, at: Date.now(), ...(pr ? { pr } : {}) })
      })
    })
    const remoteLinkOf = (url: string) => {
      const info = remoteLink()
      return info?.url === url ? info : undefined
    }
    const remoteLinkError = (link: PrRef) => prDetailsErrors()[prRefKey(link).toLowerCase()]
    // Without a folder for the repo nothing can be checked out, so the PR and GitHub's diff open in the open session,
    // beside the PR the session already shows rather than in its place.
    const openRemoteLink = (link: { repo: string; number: number; url: string }) => {
      const pr = remoteLinkOf(link.url)?.pr
      const session = ctx.sessions.current()
      if (!pr || !session) return
      currentDialog()?.close()
      showPrTab(session, pr, "link")
      ctx.layout.open(prChangesKey(session, pr), session, { tab: "append" })
    }
    const linkItem = (url: string) => {
      const info = linkInfo()
      return info?.url === url ? info.item : undefined
    }
    // Uses the PR's details (branch and base), then opens it where it's checked out or runs Review PR.
    const reviewLink = async (link: { repo: string; number: number; url: string }) => {
      if (!gitRpc() || !linkRoot(link.repo) || linkBusy()) return
      const known = linkItem(link.url)
      if (known && known.state !== "open") return
      setLinkBusy(true)
      try {
        const result = known ? { items: [known] } : await lookupLink(link)
        const item = result?.items.find((entry) => entry.number === link.number)
        if (!item) {
          ctx.toast.show({
            variant: "error",
            title: ctx.t("prs.linkNotFound", { number: link.number }),
            ...(result && "message" in result && result.message ? { description: result.message } : {}),
          })
          return
        }
        if (item.state !== "open") return
        await openRequestedPr({
          repo: item.repo,
          number: item.number,
          title: item.title,
          url: item.url,
          draft: item.draft,
          branch: item.branch,
          base: item.base,
          author: item.author,
          fork: item.fork,
          updated: item.updated,
          review: "",
          checks: "",
          comments: 0,
          unresolved: 0,
        })
      } catch (cause) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("prs.linkNotFound", { number: link.number }),
          description: String(cause),
        })
      } finally {
        setLinkBusy(false)
      }
    }
    // Your own PR opens where its branch is checked out. When no folder has it, Review PR checks it out, asking which
    // worktree to use when there's a choice. Without a local folder, it opens in the current session.
    const openPr = async (pr: PullRequest) => {
      if (openPrInCurrent(pr)) return
      const folder = prFolder(pr)
      if (folder && !prCheckedOut(pr)) return reviewPr(folder, reviewItemOf(pr))
      return openPrPanel(folder, pr)
    }
    // Opens the PR panel in a new (or unused) session in `directory`, as the folder is; without one, in the open session.
    const openPrPanel = async (directory: string | undefined, pr: { repo: string; number: number }) => {
      currentDialog()?.close()
      const sessionID = directory ? await newSession(directory) : ctx.sessions.current()?.id
      if (!sessionID) return
      setPrTarget(sessionID, { repo: pr.repo, number: pr.number })
      if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
      whenRouted(sessionID, () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(prPanel.panelKey, session)
      })
    }

    const RemoteLinkRow = (props: { link: { repo: string; number: number; url: string } }) => {
      const info = () => remoteLinkOf(props.link.url)
      const pr = () => info()?.pr
      const error = () => (info()?.loading || pr() ? undefined : remoteLinkError(props.link))
      const session = () => ctx.sessions.current()
      const state = () => {
        const value = pr()?.state.toLowerCase()
        return value === "merged" || value === "closed" ? value : undefined
      }
      return (
        <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.prs")}>
          <button
            type="button"
            role="option"
            class="wts-row wts-pr-row"
            disabled={!pr() || !session()}
            onClick={() => openRemoteLink(props.link)}
          >
            <span class="wts-stack">
              <span class="wts-label">
                {ctx.t("prs.linkOpenHere", { number: props.link.number })}
                <Show when={pr()}>{(item) => <span class="wts-pr-link-title">{item().title}</span>}</Show>
                <Show when={info()?.loading ?? true}>
                  <span class="wts-spinner wts-pr-link-spinner" aria-label={ctx.t("prs.linkChecking")} />
                </Show>
              </span>
              <span class="wts-subtext wts-pr-line">
                <span>{props.link.repo}</span>
                <Show when={state()}>
                  {(value) => (
                    <span class="wts-pr-state" data-state={value()}>
                      {ctx.t(value() === "merged" ? "review.merged" : "review.closed")}
                    </span>
                  )}
                </Show>
                <span>
                  {error() !== undefined
                    ? error()
                      ? ctx.t("prs.linkUnreadable", { number: props.link.number, message: error() ?? "" })
                      : ctx.t("prs.linkNotFound", { number: props.link.number })
                    : session()
                      ? ctx.t("prs.linkOpenHereHint", { repo: props.link.repo })
                      : ctx.t("prs.linkNoSession", { repo: props.link.repo })}
                </span>
              </span>
            </span>
          </button>
        </div>
      )
    }

    const watchPrLists = (showSprint: () => boolean) => {
      const start = setTimeout(() => {
        if (Date.now() - prsLoadedAt() > PRS_STALE_MS) void loadPrs()
      }, PRS_TAB_DELAY_MS)
      const timer = setInterval(() => {
        if (document.hidden || !document.hasFocus()) return
        void loadPrs("background")
        if (showSprint()) void loadSprint(false, false, "background")
      }, PRS_REFRESH_MS)
      onCleanup(() => {
        clearTimeout(start)
        clearInterval(timer)
      })
      untrack(checkLinear)
      // Like the tab itself, the Sprint list loads only once it has stayed selected for a moment.
      createEffect(() => {
        if (!showSprint()) return
        sprintWatchers++
        // Coming back while the server was still filling the list in picks the polling up again.
        if (untrack(() => sprint()?.status === "ok" && !!sprint()?.refreshing) && !untrack(sprintLoading)) {
          clearTimeout(sprintPoll)
          sprintPoll = setTimeout(() => void loadSprint(false, true), SPRINT_POLL_MS)
        }
        onCleanup(() => {
          sprintWatchers--
          if (sprintWatchers === 0) clearTimeout(sprintPoll)
        })
      })
      createEffect(() => {
        if (!showSprint() || sprintLoading()) return
        if (Date.now() - sprintTriedAt() <= PRS_STALE_MS) return
        const wait = setTimeout(() => void loadSprint(), PRS_TAB_DELAY_MS)
        onCleanup(() => clearTimeout(wait))
      })
    }
    const sprintTickets = createMemo(() =>
      (sprint()?.status === "ok" ? sprint()!.tickets : []).filter((ticket) => !hiddenTeamKeys().has(ticket.team)),
    )
    const queueKey = `${ctx.id}:prs`
    const queueTab: PanelTab = {
      id: "prs",
      group: "prs",
      closable: "compact",
      get title() {
        return ctx.t("prs.panel")
      },
    }
    const openQueue = () => {
      const session = ctx.sessions.current()
      if (!session) return
      currentDialog()?.close()
      ctx.layout.open(queueKey, session, { tab: "select" })
    }
    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "prs",
        title: ctx.t("prs.panel"),
        icon: ctx.icons.pr,
        opened: !!session && ctx.layout.state(queueKey, session) !== "closed",
        run: openQueue,
      }
    })
    const PrQueue = createPrQueue({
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
    })
    ctx.add(Panel, {
      id: "prs",
      region: "side",
      list: (input) => (input.open.includes("prs") ? [queueTab] : []),
      render: (props) => (
        <Show when={stores.prQueueViews.ready() && stores.prTabViews.ready() && props.session.id} keyed>
          {(id) => <PrQueue sessionID={id} directory={props.session.directory} />}
        </Show>
      ),
    })
    const PrList = createPrList({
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
    })
    const {
      dialogSelection,
      dialogTab,
      HintFooter,
      KeyHints,
      setDialogTab,
      setDialogTabSignal,
      tabQuery,
      TabVisibility,
    } = createHints({
      activeQuery,
      aliasFolder,
      aliasOpenedPopup,
      canAskAlias,
      ctx,
      dialogQuery,
      isMac,
      messagesQuery,
      moveOpenedPopup,
      moveStep,
      newQuery,
      prQuery,
      prSegments,
      prStep,
      prStepOpenedPopup,
      reviewOpenedPopup,
      reviewStep,
      setActiveQuery,
      setDialogQuery,
      setMessagesQuery,
      setNewQuery,
      setPrQuery,
      stores,
      ui,
      visibleTabs,
    })

    ctx.add(Slot, { at: "window.bottom", render: () => <ContextMenu /> })

    // The user's Linear teams, listed afresh when Settings or the teams dialog opens, showing the last list meanwhile.
    const [teamsState, setTeamsState] = createSignal<TeamsState>({ status: "loading" })
    const loadLinearTeams = async (fresh: boolean) => {
      const rpc = gitRpc()
      if (!rpc) return setTeamsState({ status: "error", message: ctx.t("prs.failed", { message: "" }) })
      setTeamsState({ status: "loading" })
      try {
        const result = (await rpc.linearTeams({ fresh })) as
          | { status: "ok"; teams: LinearTeamInfo[] }
          | { status: "unavailable" | "needs-auth" | "error"; message?: string }
        if (result.status !== "ok")
          return setTeamsState(
            result.status === "unavailable" || result.status === "needs-auth"
              ? { status: "unavailable" }
              : { status: "error", message: result.message?.split("\n")[0] ?? "" },
          )
        setLinearTeamList(result.teams)
        setTeamsState({ status: "ok" })
      } catch (cause) {
        setTeamsState({ status: "error", message: String(cause) })
      }
    }
    // Teams with a current cycle first, as only they can add tickets.
    const sortedTeams = () =>
      [...(linearTeamList() ?? [])].sort((a, b) => Number(!a.cycle) - Number(!b.cycle) || a.name.localeCompare(b.name))
    const setTeamShown = (id: string, shown: boolean) => {
      const hidden = stores.sprintTeams.value.hidden.filter((item) => item !== id)
      stores.sprintTeams.set({ hidden: shown ? hidden : [...hidden, id] })
    }
    const teamsMessage = () => {
      const current = teamsState()
      if (current.status === "unavailable") return ctx.t("settings.linearUnavailable")
      if (current.status === "error") return ctx.t("settings.linearTeamsFailed", { message: current.message })
      if (current.status === "loading" && !linearTeamList()) return ctx.t("settings.linearTeamsLoading")
      if (current.status === "ok" && sortedTeams().length === 0) return ctx.t("settings.linearTeamsNone")
      return undefined
    }
    const { LinearAccountRow, LinearTeamsRow } = createLinearSettings({
      ctx,
      linearAuthInfo,
      linearAuthVersion,
      linearSignIn,
      LinearSignInControl,
      linearTeamList,
      loadLinearAuth,
      loadLinearTeams,
      setTeamShown,
      sortedTeams,
      stores,
      teamsMessage,
      teamsState,
      ui,
    })

    const gitCheckAge = (time: number) => ctx.t("settings.gitWatcherLastChecked", { time: formatElapsed(now() - time) })
    const lastGitCheck = createMemo(() =>
      Math.max(0, ...Object.values(gitChecks).map((check) => check?.checkedAt ?? 0)),
    )
    const gitWatcherSummary = () => {
      const count = gitDirectories().length
      if (count === 0) return ctx.t("settings.gitWatcherEmpty")
      const active = gitActivity().size
      const folders = ctx.t("settings.gitWatcherSummary", { active, idle: count - active })
      const checked = lastGitCheck()
      return checked ? ctx.t("settings.gitWatcherSummaryChecked", { folders, time: gitCheckAge(checked) }) : folders
    }
    const watcherScope = (scope: string) => {
      if (["local", "global", "worktree", "system", "command"].includes(scope))
        return ctx.t(`settings.gitWatcher.scope.${scope}`)
      return ctx.t("settings.gitWatcherScope", { scope })
    }
    const WatcherState = (props: { watcher: GitWatcher }) => {
      const off = () => props.watcher.config === "off" && props.watcher.daemon === "stopped"
      const tone = () =>
        props.watcher.daemon === "running" ? "good" : props.watcher.config === "configured" ? "attention" : "muted"
      const detail = () =>
        [
          off() ? undefined : ctx.t(`settings.gitWatcher.config.${props.watcher.config}`),
          props.watcher.scope ? watcherScope(props.watcher.scope) : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
      return (
        <>
          <span class="wts-git-badge" data-tone={tone()}>
            {off()
              ? ctx.t("settings.gitWatcher.config.off")
              : ctx.t(`settings.gitWatcher.daemon.${props.watcher.daemon}`)}
          </span>
          <Show when={detail()}>{(text) => <span class="wts-git-detail">{text()}</span>}</Show>
        </>
      )
    }
    const changelogDate = latestChangelogDate(changelog)
    const changelogUpdated = () =>
      changelogDate
        ? ctx.t("settings.changelogUpdated", { date: longDate(changelogDate) })
        : ctx.t("settings.changelogDescription")
    const showChangelog = () =>
      ctx.dialogs.open(() => (
        <ui.Dialog size="x-large" title={ctx.t("settings.changelog")} description={changelogUpdated()}>
          <ui.Markdown text={changelogForDialog(changelog)} />
        </ui.Dialog>
      ))
    const showGitWatcherSetup = createGitWatcherSetup({
      ctx,
      gitActivity,
      gitCheckAge,
      gitCheckFailed,
      gitChecks,
      gitDirectories,
      gitRefreshInterval,
      now,
      readGitBatches,
      server,
      ui,
      WatcherState,
    })
    const settingsEntries = createSettingsEntries({ changelogUpdated, ctx })
    addSettingsPage({
      aliases,
      automaticOpenApp,
      availableOpenApps,
      cancelSearchClear,
      changelogUpdated,
      cleanUpRepo,
      ctx,
      customPrompt,
      defaultChanged,
      defaultPrompt,
      gitRpc,
      gitWatcherSummary,
      healthSummary,
      hiddenFolders,
      installedApps,
      LinearAccountRow,
      LinearTeamsRow,
      rememberedChoice,
      repoHealth,
      repoName,
      sessionStep,
      setHidden,
      setLimits,
      setMaintenanceMuted,
      setPrompt,
      setStripFilter,
      settingsEntries,
      showChangelog,
      showGitWatcherSetup,
      stores,
      ui,
    })

    // Reported once per window; the built-in sidebar is already back by the time this runs.
    let sidebarErrorReported = false
    const reportSidebarError = (error: unknown) => {
      console.error("[opencode-loom] left sidebar failed", error)
      if (sidebarErrorReported) return
      sidebarErrorReported = true
      ctx.toast.show({
        variant: "error",
        title: ctx.t("left.failed"),
        description: ctx.t("left.failedDescription"),
      })
    }

    // Full width applies to whatever tab the side region shows, and follows the session rather than the tab.
    ctx.add(Slot, {
      at: "session.panel.end",
      render: (input) => {
        const expanded = () => expandedPanels.get(input.session.id) && ctx.layout.side.opened(input.session)
        const label = () => ctx.t(expanded() ? "panel.exitFullWidth" : "panel.fullWidth")
        return (
          <span class="wts-panel-expand" data-expanded={expanded() ? "" : undefined}>
            <ui.Tooltip placement="bottom" value={label()}>
              <ui.IconButton
                icon={expanded() ? ctx.icons.collapseH : ctx.icons.expandH}
                size="large"
                variant="ghost-muted"
                label={label()}
                onClick={() => expandedPanels.set(input.session.id, !expanded())}
              />
            </ui.Tooltip>
          </span>
        )
      },
    })

    ctx.add(Slot, {
      at: "window.bottom",
      render: () => (
        <LeftSidebarTree mode={stores.left.value.mode} hideNav={stores.nav.value.hidden} onError={reportSidebarError}>
          <Tree flat />
        </LeftSidebarTree>
      ),
    })

    ctx.add(Command, () => ({
      id: "toggle-nav",
      title: ctx.t(stores.nav.value.hidden ? "command.nav.show" : "command.nav.hide"),
      group: ctx.t("title"),
      run: () => stores.nav.set({ hidden: !stores.nav.value.hidden }),
    }))

    ctx.add(Command, () => ({
      id: "hidden-folders",
      title: ctx.t("command.hidden"),
      group: ctx.t("title"),
      run: () => ctx.layout.settings("settings"),
    }))

    ctx.add(Command, () => ({
      id: "left-sidebar",
      title: ctx.t(stores.left.value.mode === "off" ? "command.leftShow" : "command.leftHide"),
      group: ctx.t("title"),
      run: () => stores.left.set({ mode: stores.left.value.mode === "off" ? "replace" : "off" }),
    }))

    // Drafts and Home get a Sessions button; sessions and the Settings screen don't need one.
    ctx.add(TitlebarItem, (): TitlebarItem | undefined =>
      ctx.sessions.current() || ctx.router.path().startsWith("/settings")
        ? undefined
        : {
            id: "tree",
            label: ctx.t("title"),
            icon: "sessions-stack",
            run: openDialog,
          },
    )

    ctx.add(Command, () => ({
      id: "refresh",
      title: ctx.t("command.refresh"),
      group: ctx.t("title"),
      run: () => {
        refreshWorktrees()
        void load(true)
      },
    }))
  },
})
