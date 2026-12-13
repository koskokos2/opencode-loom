import type { OpenCodeClient } from "@opencode/client"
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
import { createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { prRefKey, type PrRef } from "./changes-panel"
import changesCss from "./changes.css?inline"
import expandCss from "./expand.css?inline"
import { failureReportText, type FailurePr, type FailureReport } from "./git-recovery"
import { createChangesWiring } from "./gui/changes/changes-wiring"
import { createContextMenu } from "./gui/context-menu"
import { createHints } from "./gui/dialog/hints"
import { createMessageSearch } from "./gui/dialog/message-search"
import { createNewSessionFlow } from "./gui/dialog/new-session"
import { createPopup } from "./gui/dialog/popup"
import { createBaseState } from "./gui/git/base-state"
import { createBranchActions } from "./gui/git/branch-actions"
import { createGitState } from "./gui/git/git-state"
import { createGitSummary } from "./gui/git/git-summary"
import { createMaintenance } from "./gui/git/maintenance"
import { createMergeAndDiscard } from "./gui/git/merge-discard"
import { createRunGit } from "./gui/git/run-git"
import { createWorktreeRemoval } from "./gui/git/worktree-removal"
import { createFolderMenu } from "./gui/groups/folder-menu"
import { heldStores } from "./gui/held-stores"
import { pluginIcons } from "./gui/icons"
import { late } from "./gui/late"
import { createLinearAccount } from "./gui/linear/linear-account"
import { createOpenInApp } from "./gui/open-in-app"
import { createPanels } from "./gui/panels"
import { basename } from "./gui/paths"
import { SERVER } from "./gui/plugin-context"
import type { LoadedPr, PrReadiness, PrView, ReviewTarget } from "./gui/pr-types"
import { createBranchPrs } from "./gui/prs/branch-prs"
import { createPrDetails } from "./gui/prs/pr-details"
import { createPrList } from "./gui/prs/pr-list"
import { createPrQueue } from "./gui/prs/pr-queue"
import { createSprintPolling } from "./gui/prs/sprint-polling"
import { createReviewFlow } from "./gui/review/review-flow"
import { setFolderFontSize, setMarqueeEnabled } from "./gui/scrolling-text"
import { createSessionStart } from "./gui/session-start"
import type { ProjectInfo, ProjectRow, SessionInfo, SessionRow } from "./gui/session-types"
import { MAX_SESSIONS, PAGE_SIZE } from "./gui/session-types"
import { createMoves } from "./gui/sessions/moves"
import { createPromptSettings } from "./gui/settings/prompt-settings"
import { createSettingsEntries } from "./gui/settings/settings-entries"
import { createSettingsHelpers } from "./gui/settings/settings-helpers"
import { addSettingsPage } from "./gui/settings/settings-page"
import { createActivity } from "./gui/sidebar/activity"
import { createFilterState } from "./gui/sidebar/filter-state"
import { createGrouping } from "./gui/sidebar/grouping"
import { createSidebarSearch } from "./gui/sidebar/search"
import { createSessionMarks } from "./gui/sidebar/session-marks"
import { createSessionMenu } from "./gui/sidebar/session-menu"
import { createSessionTabs } from "./gui/sidebar/session-tabs"
import { createSidebarItems } from "./gui/sidebar/sidebar-items"
import { createTree } from "./gui/sidebar/tree"
import { pluginStores } from "./gui/stores"
import { englishText } from "./gui/text/en"
import { LeftSidebarTree } from "./left-sidebar"
import { type PrPreview } from "./pr-panel"
import { asBranchPr } from "./pr-queue"
import { fillPrompt, type PromptKey, type PromptVars } from "./prompts"
import { createScheduler, type Lane } from "./requests"
import { Loom } from "./rpc"
import { type RepoHealth } from "./rpc/git-types"
import {
  type BranchPullRequest,
  type PullRequest,
  type PullRequestDetails,
  type PullRequests,
  type PullRequestStatuses,
  type ReviewPrItem,
  type ReviewPrSearch,
} from "./rpc/github-types"
import { type SprintPullRequests } from "./rpc/linear-types"
import { type SessionTextSearch } from "./rpc/session-types"
import css from "./tree.css?inline"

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
    const { currentDialog, openDialog } = createPopup(() => ({
      ActiveList,
      aliases,
      aliasFolder,
      aliasOpenedPopup,
      aliasSource,
      allActiveSessions,
      backFromMoveStep,
      backFromPrStep,
      backFromReviewStep,
      branchPrsOff,
      ctx,
      dialogQuery,
      dialogSelection,
      dialogTab,
      endPrStep,
      endReviewStep,
      finishWithAlias,
      gitDirectories,
      HintFooter,
      KeyHints,
      loadPrs,
      makeSearch,
      menu,
      MessageSearch,
      moveOpenedPopup,
      moveStep,
      MoveStep,
      NewList,
      PrList,
      prs,
      prSegments,
      prsLoadedAt,
      prStep,
      PrStep,
      prStepOpenedPopup,
      prView,
      refreshWorktrees,
      rememberedChoice,
      reviewOpenedPopup,
      reviewStep,
      ReviewStep,
      SearchContext,
      setActiveQuery,
      setAliasFolder,
      setAliasOpenedPopup,
      setAskAliasKey,
      setDialogQuery,
      setDialogTab,
      setDialogTabSignal,
      setMenuFromKeyboard,
      setMessageScope,
      setMessagesQuery,
      setMoveOpenedPopup,
      setMoveStep,
      setNewQuery,
      setNoCheckoutKey,
      setPrFilter,
      setPrQuery,
      setPrStepOpenedPopup,
      setReviewOpenedPopup,
      stores,
      tabQuery,
      TabVisibility,
      Tree,
      ui,
      visibleTabs,
    }))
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
    const { gitRuns, gitSummary, lastLine, prepareGit, terminalText } = createGitSummary({ ctx })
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
    const { checkoutBranch, confirmIfRunning, pull, push, runningInside, switchBranch } = createBranchActions({
      branch,
      commitBase: (...args: Parameters<typeof commitBase>) => commitBase(...args),
      ctx,
      failurePr,
      gitRpc,
      gitStates,
      prepareGit,
      projects,
      runGit,
      running,
      scheduleBranchPrs,
      sessions,
    })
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
    const { deletingWorktrees, removeWorktree, toFailureState } = createWorktreeRemoval({
      activeID,
      archivingHere,
      ctx,
      fixFailure,
      gitStates,
      newSession,
      openSession,
      running,
      scheduleLoad,
      sessionRow,
      sessions,
      setArchived,
      visited,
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
    const { loadSprint, sprintPollTimer, watchPrLists } = createSprintPolling(() => ({
      checkLinear,
      gitDirectories,
      gitRpc,
      hiddenTeamsKey,
      loadPrs,
      prs,
      prsLoadedAt,
      requests,
      setLinearReady,
      setSprint,
      setSprintLoadedAt,
      setSprintLoading,
      setSprintRefreshError,
      setSprintTriedAt,
      sprint,
      sprintLoading,
      sprintTriedAt,
      stores,
    }))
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
    const {
      ActiveList,
      allActiveSessions,
      folderActivity,
      MessageResults,
      MessageSearch,
      newFolders,
      openModelPicker,
      visibleTabs,
    } = createMessageSearch({
      activeID,
      activeQuery,
      ClearSearch,
      ctx,
      EmptyState,
      folderMatches,
      gitDirectories,
      isMac,
      labelNow,
      menu,
      messageCache,
      messageScope,
      messageSort,
      messagesQuery,
      needsAttention,
      newQuery,
      openMenu,
      openSession,
      projects,
      running,
      server,
      SessionItem,
      sessionMatches,
      sessionMenu,
      sessions,
      sessionsById,
      setActiveQuery,
      setArchived,
      setMessageScope,
      setMessageSort,
      setMessagesQuery,
      sidebarProjects,
      stores,
      ui,
      unread,
      whenRouted,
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
    onCleanup(() => clearTimeout(sprintPollTimer()))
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
    const {
      changelogUpdated,
      gitWatcherSummary,
      LinearAccountRow,
      LinearTeamsRow,
      showChangelog,
      showGitWatcherSetup,
    } = createSettingsHelpers({
      ctx,
      gitActivity,
      gitCheckFailed,
      gitChecks,
      gitDirectories,
      gitRefreshInterval,
      gitRpc,
      linearAuthInfo,
      linearAuthVersion,
      linearSignIn,
      LinearSignInControl,
      linearTeamList,
      loadLinearAuth,
      now,
      readGitBatches,
      server,
      setLinearTeamList,
      stores,
      ui,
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
