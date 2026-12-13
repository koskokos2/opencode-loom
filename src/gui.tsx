import { createSessionList } from "./gui/sessions/session-list"
import { addCommands } from "./gui/commands"
import { addWindowSlots } from "./gui/window-slots"
import { createPrQueuePanel } from "./gui/prs/pr-queue-panel"
import { createPrLinks } from "./gui/prs/pr-links"
import { createRepoHealth } from "./gui/git/repo-health"
import { Plugin, Slot, Style } from "@opencode/plugin/gui"
import { createEffect, createSignal, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import changesCss from "./changes.css?inline"
import expandCss from "./expand.css?inline"
import { type FailurePr } from "./git-recovery"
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
import { SERVER } from "./gui/plugin-context"
import type { LoadedPr, PrReadiness, PrView, ReviewTarget } from "./gui/pr-types"
import { createBranchPrs } from "./gui/prs/branch-prs"
import { createPrDetails } from "./gui/prs/pr-details"
import { createSprintPolling } from "./gui/prs/sprint-polling"
import { createReviewFlow } from "./gui/review/review-flow"
import { setFolderFontSize, setMarqueeEnabled } from "./gui/scrolling-text"
import { createSessionStart } from "./gui/session-start"
import type { SessionRow } from "./gui/session-types"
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
import { type PrPreview } from "./pr-panel"
import { fillPrompt, type PromptKey, type PromptVars } from "./prompts"
import { type Lane } from "./requests"
import { Loom } from "./rpc"
import {
  type BranchPullRequest,
  type PullRequest,
  type PullRequests,
  type PullRequestStatuses,
} from "./rpc/github-types"
import { type SprintPullRequests } from "./rpc/linear-types"
import { type SessionTextSearch } from "./rpc/session-types"
import css from "./tree.css?inline"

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
    const {
      isDisposed,
      load,
      projects,
      refreshWorktrees,
      removableWorktrees,
      requests,
      saveSnapshot,
      scheduleLoad,
      scheduleRow,
      sessionRow,
      sessions,
      sessionsById,
      sessionsLive,
      snapshot,
    } = createSessionList({
      branchPrs: () => branchPrs(),
      ctx,
      gitStates: () => gitStates(),
      pruneFolderGroups: () => pruneFolderGroups(),
      server,
      setError,
      stores,
    })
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
    const prompt = (key: PromptKey, vars?: PromptVars) => fillPrompt(customPrompt(key) ?? defaultPrompt(key), vars)
    const { checkRepoHealth, fixFailure, stateSnapshot } = createRepoHealth({
      closeMaintenanceToast: (...args: Parameters<typeof closeMaintenanceToast>) => closeMaintenanceToast(...args),
      ctx,
      gitDirectories,
      gitStates,
      isDisposed,
      prompt,
      remindMaintenance: (...args: Parameters<typeof remindMaintenance>) => remindMaintenance(...args),
      requests,
      sendToNewSession: (...args: Parameters<typeof sendToNewSession>) => sendToNewSession(...args),
      server,
      setRepoHealth: late(() => setRepoHealth),
      stores,
      toFailureState: (...args: Parameters<typeof toFailureState>) => toFailureState(...args),
    })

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
    addCommands({
      ctx,
      currentDialog,
      gitChanges,
      gitRpc,
      menu,
      openDialog,
      setDialogTab: (...args: Parameters<typeof setDialogTab>) => setDialogTab(...args),
      setDialogTabSignal: late(() => setDialogTabSignal),
      setPrQuery,
      showMessageSearch,
      stores,
      visibleTabs: () => visibleTabs(),
    })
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
    const {
      linkBusy,
      linkItem,
      linkLoading,
      listedBranchPr,
      openPr,
      openRequestedPr,
      pastedLink,
      prLink,
      RemoteLinkRow,
      reviewLink,
    } = createPrLinks({
      branchPr,
      ctx,
      currentDialog,
      gitDirectories,
      gitRpc,
      gitStates,
      newSession,
      openReview,
      prChangesKey,
      prDetailsErrors,
      projects,
      prPanel,
      prQuery,
      prs,
      prTargetOf,
      refreshPrDetails,
      reviewPr,
      setPrTarget,
      showPrTab,
      sprint,
      whenRouted,
    })
    const PrList = createPrQueuePanel({
      ClearSearch,
      ctx,
      currentDialog,
      EmptyState,
      gitRpc,
      hiddenTeamKeys,
      isPr,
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
      openRequestedPr,
      pastedLink,
      prFacts,
      prLink,
      PrMark,
      prPanel,
      prQuery,
      prReadiness,
      prs,
      prSegments,
      prsLoadedAt,
      prsLoading,
      prsRefreshError,
      prSummary,
      PrTooltip,
      PrUpdated,
      prView,
      queueViews,
      RemoteLinkRow,
      reviewLink,
      ReviewPrMark,
      setPrFilter,
      setPrQuery,
      showPrTab,
      sprint,
      sprintLoadedAt,
      sprintLoading,
      sprintRefreshError,
      stores,
      stripPrs,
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
    addWindowSlots({ ctx, expandedPanels, load, openDialog, refreshWorktrees, stores, Tree, ui })
  },
})
