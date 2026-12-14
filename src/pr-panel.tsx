import type { EarlierComments } from "./pr-panel/view/earlier-comments"
import type { Context } from "@opencode/plugin/gui"
import { createTitleRow } from "./pr-panel/view/title-row"
import { createMetaRow } from "./pr-panel/view/meta-row"
import { createWhoRow } from "./pr-panel/view/who-row"
import { createBlockers } from "./pr-panel/view/blockers"
import { createTabs } from "./pr-panel/view/tabs"
import { createThreadBar } from "./pr-panel/view/thread-bar"
import { createConversationTab } from "./pr-panel/view/conversation-tab"
import { createThreadsTab } from "./pr-panel/view/threads-tab"
import { createChecksTab } from "./pr-panel/view/checks-tab"
import { createLayout } from "./pr-panel/view/layout"
import { createLoading } from "./pr-panel/view/loading"
import { createConversationRead } from "./pr-panel/view/conversation-read"
import { createJump } from "./pr-panel/view/jump"
import { createAskAgent } from "./pr-panel/view/ask-agent"
import { createThreadActions } from "./pr-panel/view/thread-actions"
import { createSuggestions } from "./pr-panel/view/suggestions"
import { createCommentEditing } from "./pr-panel/view/comment-editing"
import { createReview } from "./pr-panel/view/review"
import { createMerge } from "./pr-panel/view/merge"
import { createRequestChanges } from "./pr-panel/view/request-changes"
import { createPrState } from "./pr-panel/view/pr-state"
import { createBranchActions } from "./pr-panel/view/branch-actions"
import { createEarlierComments } from "./pr-panel/view/earlier-comments"
import { createStatusLabels } from "./pr-panel/view/status-labels"
import { createThreadGroups } from "./pr-panel/view/thread-groups"
import { createChecks } from "./pr-panel/view/checks"
import { createBranchState } from "./pr-panel/view/branch-state"
import { createMarkdown } from "./pr-panel/view/markdown"
import { createReviewers } from "./pr-panel/view/reviewers"
import { createFailure } from "./pr-panel/view/failure"
import { createEffect, createMemo, createSignal, For, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { isMacPlatform, KeyHint, submitKeys } from "./key-hint"
import type { PrPanelDeps } from "./pr-panel/deps"
import { badgeOf, splitPath } from "./pr-panel/file-badges"
import { QUIET_MENU_WIDTH, REVIEWERS_MENU_WIDTH } from "./pr-panel/layout"
import type { Details, LoadError, PrTab, PrTarget, ThreadGroup, UpdateMethod } from "./pr-panel/types"
import type { ConversationCursors, PrConversationComment } from "./rpc/github-types"

export function createPrPanel(ctx: Context, deps: PrPanelDeps) {
  const ui = ctx.ui
  const panelKey = `${ctx.id}:pr`

  // Without `pr`, the session's own PR tab (`targetOf`, under `panelKey`); with it, an extra tab for that PR under
  // `tabKey`.
  function View(props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }): JSX.Element {
    // Keeps the same PR when its source refreshes, since a new target resets the view.
    const target = createMemo(
      (): PrTarget | undefined => props.pr ?? deps.targetOf(props.sessionID) ?? deps.branchPrOf?.(props.directory),
      undefined,
      { equals: (a, b) => a?.repo === b?.repo && a?.number === b?.number },
    )
    const tabKey = () => props.tabKey ?? panelKey
    const memoryKey = () => `${props.sessionID}\n${tabKey()}`
    // Reconciled by stable id so 30s polls update in place without remounting threads or stealing reply focus.
    const [prStore, setPrStore] = createStore<{ data?: Details }>({})
    const pr = () => prStore.data
    const [loadError, setLoadError] = createSignal<LoadError>()
    const [loading, setLoading] = createSignal(false)
    const [activeTab, setActiveTab] = createSignal<PrTab>("threads")
    const [blockersOpen, setBlockersOpen] = createSignal(false)
    const [copiedBranch, setCopiedBranch] = createSignal(false)
    const [copiedPath, setCopiedPath] = createSignal<string>()
    const [showPassedChecks, setShowPassedChecks] = createSignal(false)
    // Which thread groups the Threads tab shows; unset until the user changes it, so each PR opens with its default.
    const [shownGroups, setShownGroups] = createSignal<ReadonlySet<ThreadGroup>>()
    // Counts filter changes, so threads that move to a hidden group stay on screen until the next one.
    const [filterEpoch, setFilterEpoch] = createSignal(0)
    const [foldedChips, setFoldedChips] = createSignal(0)
    const [collapsedThreads, setCollapsedThreads] = createStore<Partial<Record<string, boolean>>>({})
    const [expandedBots, setExpandedBots] = createStore<Partial<Record<string, boolean>>>({})
    const [openRead, setOpenRead] = createStore<Partial<Record<string, boolean>>>({})
    const [flashId, setFlashId] = createSignal<string>()
    // Older conversation pages loaded on request; polls refresh only the newest page.
    const [older, setOlder] = createSignal<PrConversationComment[]>([])
    const [olderMore, setOlderMore] = createSignal<ConversationCursors>()
    const [olderLoaded, setOlderLoaded] = createSignal(false)
    const [loadingOlder, setLoadingOlder] = createSignal(false)
    // Earlier replies loaded into long threads, by thread. `base` is the thread's cursor when they loaded; once a new
    // reply moves it, they no longer join up with the latest page and are dropped.
    const [earlier, setEarlier] = createStore<EarlierComments>({})
    const [busyThreads, setBusyThreads] = createStore<Partial<Record<string, boolean>>>({})
    const [replyingId, setReplyingId] = createSignal<string>()
    const [replyBody, setReplyBody] = createSignal("")
    const [polishingReply, setPolishingReply] = createSignal(false)
    const [composingConvo, setComposingConvo] = createSignal(false)
    const [convoBody, setConvoBody] = createSignal("")
    const [polishingConvo, setPolishingConvo] = createSignal(false)
    const [postingConvo, setPostingConvo] = createSignal(false)
    // The comment being edited and the body it had when editing started.
    const [editing, setEditing] = createSignal<{ id: string; original: string }>()
    const [editBody, setEditBody] = createSignal("")
    const [savingEdit, setSavingEdit] = createSignal(false)
    const [polishingEdit, setPolishingEdit] = createSignal(false)
    const [deletingId, setDeletingId] = createSignal<string>()
    const [markingReady, setMarkingReady] = createSignal(false)
    const [updatingBranch, setUpdatingBranch] = createSignal(false)
    // What is being re-run: "failed", "all", or one job's ID.
    const [rerunning, setRerunning] = createSignal<"failed" | "all" | number>()
    const [updateMenuOpen, setUpdateMenuOpen] = createSignal(false)
    let updateCaret: HTMLButtonElement | undefined
    const updateCaretEl = () => updateCaret
    const setUpdateCaret = (element: HTMLButtonElement) => (updateCaret = element)
    const [quietUpdateOpen, setQuietUpdateOpen] = createSignal(false)
    const [quietMenuBox, setQuietMenuBox] = createSignal({ left: 0, width: QUIET_MENU_WIDTH })
    let quietUpdateButton: HTMLButtonElement | undefined
    const quietUpdateButtonEl = () => quietUpdateButton
    const setQuietUpdateButton = (element: HTMLButtonElement) => (quietUpdateButton = element)
    const updateMethod = (): UpdateMethod => deps.updateMethodOf(pr()?.repo ?? "") ?? "merge"
    const [approving, setApproving] = createSignal(false)
    const [changingState, setChangingState] = createSignal(false)
    const [requestingChanges, setRequestingChanges] = createSignal(false)
    // Which reply button is in flight, so that one shows a spinner.
    const [replySending, setReplySending] = createSignal<"post" | "resolve">()
    const [now, setNow] = createSignal(Date.now())
    const [wide, setWide] = createSignal(false)
    const [stackedActions, setStackedActions] = createSignal(false)
    const [narrow, setNarrow] = createSignal(false)
    const [toolsInline, setToolsInline] = createSignal(false)
    const [metaJoined, setMetaJoined] = createSignal(false)
    const [reviewersOpen, setReviewersOpen] = createSignal(false)
    const [reviewersMenuBox, setReviewersMenuBox] = createSignal({ left: 0, width: REVIEWERS_MENU_WIDTH })
    let reviewersButton: HTMLButtonElement | undefined
    const reviewersButtonEl = () => reviewersButton
    const setReviewersButton = (element: HTMLButtonElement) => (reviewersButton = element)
    const [activeFile, setActiveFile] = createSignal<string>()
    const [scrolling, setScrolling] = createSignal(false)
    const [fadeTop, setFadeTop] = createSignal(false)
    const [fadeBottom, setFadeBottom] = createSignal(false)
    const threadSections = new Map<string, HTMLElement>()
    const convoItems = new Map<string, HTMLElement>()
    const isMac = isMacPlatform(ctx.desktop?.os)
    const SubmitKeys = () => <KeyHint keys={submitKeys(isMac)} mac={isMac} />
    const { observeMeta, observeRoot, rootElement } = createLayout({
      setMetaJoined,
      setNarrow,
      setStackedActions,
      setToolsInline,
      setWide,
      stackedActions,
    })
    createEffect(() => {
      if (!narrow()) setReviewersOpen(false)
    })
    const {
      cacheOlder,
      closedOrMerged,
      fresh,
      load,
      markCommentsSeen,
      markSeen,
      markThreadsSeen,
      observeScroll,
      onScroll,
      scrollElement,
      seenKey,
      switchTab,
      updateScrollEdges,
    } = createLoading({
      activeFile,
      activeTab,
      convoItems,
      deps,
      fileSection: (...args: Parameters<typeof fileSection>) => fileSection(...args),
      groupPaths: () => groupPaths(),
      memoryKey,
      older,
      olderLoaded,
      olderMore,
      pr,
      rootElement,
      setActiveFile,
      setActiveTab,
      setBlockersOpen,
      setCollapsedThreads,
      setComposingConvo,
      setConvoBody,
      setEarlier,
      setEditing,
      setExpandedBots,
      setFadeBottom,
      setFadeTop,
      setFilterEpoch,
      setFlashId,
      setLoadError,
      setLoading,
      setNow,
      setOlder,
      setOlderLoaded,
      setOlderMore,
      setOpenRead,
      setPrStore,
      setQuietUpdateOpen,
      setReplyBody,
      setReplyingId,
      setScrolling,
      setShownGroups,
      setShowPassedChecks,
      setUpdateMenuOpen,
      target,
      threadSections,
    })
    const {
      conversation,
      isOwn,
      loadOlder,
      markAllRead,
      olderCursors,
      readState,
      setRead,
      unreadComments,
      unreadWarning,
    } = createConversationRead({
      cacheOlder,
      ctx,
      deps,
      loadingOlder,
      older,
      olderLoaded,
      olderMore,
      pr,
      seenKey,
      setLoadingOlder,
      setOlder,
      setOlderLoaded,
      setOlderMore,
      setOpenRead,
      target,
    })
    const threadEls = createJump({
      activeTab,
      collapsedThreads,
      convoItems,
      flashId,
      groupedThreads: () => groupedThreads(),
      rootElement,
      scrollElement,
      setCollapsedThreads,
      setFlashId,
      threadSections,
      unreadComments,
      yourTurn: (...args: Parameters<typeof yourTurn>) => yourTurn(...args),
    })
    // A "current" item left over from the other tab would make J skip ahead.
    createEffect(() => {
      void activeTab()
      setFlashId(undefined)
    })
    const {
      ask,
      askConversation,
      attachConversation,
      attachThread,
      canAsk,
      canAttach,
      copyBranch,
      copyPathValue,
      firstLine,
      fixCi,
      fixConflicts,
      mergeBase,
    } = createAskAgent({ copiedPath, ctx, deps, markThreadsSeen, props, setCopiedBranch, setCopiedPath })
    const failure = createFailure({ ctx, deps, props })
    const { prName, submitReply, toggleResolve } = createThreadActions({
      busyThreads,
      ctx,
      deps,
      failure,
      load,
      markThreadsSeen,
      polishingReply,
      pr,
      replyBody,
      replyingId,
      setBusyThreads,
      setReplyBody,
      setReplyingId,
      setReplySending,
    })
    const { suggestionContext, toggleTask } = createSuggestions({
      ask,
      closedOrMerged,
      ctx,
      deps,
      load,
      markThreadsSeen,
    })
    const { canEditComment, CommentEditor, CommentTools, startEdit } = createCommentEditing({
      cacheOlder,
      ctx,
      deletingId,
      deps,
      earlier,
      editBody,
      editing,
      failure,
      isOwn,
      load,
      older,
      polishingEdit,
      prName,
      savingEdit,
      seenKey,
      setDeletingId,
      setEarlier,
      setEditBody,
      setEditing,
      setOlder,
      setOpenRead,
      setPolishingEdit,
      setSavingEdit,
      SubmitKeys,
      ui,
    })
    const { approve, approved, canApprove, submitPrComment } = createReview({
      approving,
      convoBody,
      ctx,
      deps,
      failure,
      load,
      polishingConvo,
      postingConvo,
      prName,
      setApproving,
      setComposingConvo,
      setConvoBody,
      setPostingConvo,
    })
    const { mergePr, mergeState, merging } = createMerge({ ctx, deps, failure, load, prName, ui })
    const requestChangesOn = createRequestChanges({
      ctx,
      deps,
      failure,
      load,
      prName,
      requestingChanges,
      setRequestingChanges,
      SubmitKeys,
      ui,
    })
    const { closePr, markReady, reopenPr, stateAction } = createPrState({
      changingState,
      ctx,
      deps,
      failure,
      load,
      markingReady,
      prName,
      setChangingState,
      setMarkingReady,
      SubmitKeys,
      ui,
    })
    const { rerun, updateBranch } = createBranchActions({
      ctx,
      deps,
      failure,
      load,
      prName,
      rerunnableRuns: (...args: Parameters<typeof rerunnableRuns>) => rerunnableRuns(...args),
      rerunning,
      setQuietUpdateOpen,
      setRerunning,
      setUpdateMenuOpen,
      setUpdatingBranch,
      updateMethod,
      updatingBranch,
      watchRerun: (...args: Parameters<typeof watchRerun>) => watchRerun(...args),
    })
    const { canLoadEarlier, earlierLeft, earlierOf, freshIn, loadEarlier } = createEarlierComments({
      ctx,
      deps,
      earlier,
      fresh,
      seenKey,
      setEarlier,
    })
    const { emptyMessage, errorMessage, inlineStatus, stateKind, stateLabel, yourTurn } = createStatusLabels({
      ctx,
      loadError,
      pr,
      target,
    })
    const {
      allOpenShown,
      fileSection,
      freshThreadCount,
      groupByPath,
      groupCount,
      groupedThreads,
      groupPaths,
      groupsShown,
      jumpToFile,
      observeThreadBar,
      orderedThreads,
      railAvailable,
      resolvedActiveFile,
      shownChips,
      ThreadsEmpty,
      toggleGroup,
      unresolvedThreads,
      visibleOpenThreads,
      visibleThreads,
      yourTurnCount,
    } = createThreadGroups({
      activeFile,
      activeTab,
      ctx,
      filterEpoch,
      freshIn,
      pr,
      scrollElement,
      setActiveFile,
      setCollapsedThreads,
      setFilterEpoch,
      setFoldedChips,
      setShownGroups,
      shownGroups,
      threadSections,
      wide,
      yourTurn,
    })
    const {
      cancelledChecks,
      canRerun,
      canRerunJob,
      checkItems,
      failingChecks,
      hasNonPassingChecks,
      passingChecks,
      rerunnableRuns,
      unsuccessfulCount,
      visibleChecks,
      watchRerun,
    } = createChecks({ closedOrMerged, load, pr, showPassedChecks })
    const {
      behindBase,
      behindLabel,
      behindQuietly,
      blockerSummary,
      otherRepo,
      showThreadBar,
      snapshotOf,
      unpulled,
      wrongBranch,
    } = createBranchState({
      activeTab,
      blockersOpen,
      closedOrMerged,
      composingConvo,
      conversation,
      ctx,
      deps,
      failingChecks,
      loadError,
      pr,
      props,
      shownGroups,
      showPassedChecks,
      updateScrollEdges,
      visibleThreads,
    })
    const { CommentBody, Hunk, RichMarkdown } = createMarkdown({ ctx, expandedBots, now, pr, setExpandedBots, ui })
    const {
      reviewerAge,
      reviewerGlyph,
      reviewerIcon,
      reviewersByUrgency,
      reviewerSummary,
      reviewerText,
      summaryLabel,
    } = createReviewers({ ctx, now, ui })
    const ChecksTab = createChecksTab({
      activeTab,
      canAsk,
      canRerun,
      canRerunJob,
      checkItems,
      closedOrMerged,
      ctx,
      failingChecks,
      fixCi,
      hasNonPassingChecks,
      passingChecks,
      rerun,
      rerunnableRuns,
      rerunning,
      setShowPassedChecks,
      showPassedChecks,
      ui,
      visibleChecks,
    })
    const ThreadsTab = createThreadsTab({
      activeTab,
      ask,
      attachThread,
      busyThreads,
      canAsk,
      canAttach,
      canLoadEarlier,
      closedOrMerged,
      collapsedThreads,
      CommentBody,
      CommentEditor,
      CommentTools,
      copiedPath,
      copyPathValue,
      ctx,
      deps,
      earlierLeft,
      earlierOf,
      editing,
      flashId,
      fresh,
      freshIn,
      groupedThreads,
      Hunk,
      loadEarlier,
      markCommentsSeen,
      markThreadsSeen,
      now,
      orderedThreads,
      polishingReply,
      props,
      replyBody,
      replyingId,
      replySending,
      setActiveFile,
      setCollapsedThreads,
      setPolishingReply,
      setReplyBody,
      setReplyingId,
      snapshotOf,
      SubmitKeys,
      submitReply,
      suggestionContext,
      threadEls,
      threadSections,
      ThreadsEmpty,
      toggleResolve,
      toggleTask,
      ui,
      yourTurn,
    })
    const ConversationTab = createConversationTab({
      activeTab,
      askConversation,
      attachConversation,
      canAsk,
      canAttach,
      canEditComment,
      closedOrMerged,
      CommentBody,
      CommentEditor,
      CommentTools,
      composingConvo,
      conversation,
      convoBody,
      convoItems,
      ctx,
      deps,
      editing,
      firstLine,
      flashId,
      isOwn,
      loadingOlder,
      loadOlder,
      markAllRead,
      now,
      olderCursors,
      openRead,
      polishingConvo,
      postingConvo,
      readState,
      setComposingConvo,
      setConvoBody,
      setOpenRead,
      setPolishingConvo,
      setRead,
      startEdit,
      SubmitKeys,
      submitPrComment,
      toggleTask,
      ui,
      unreadComments,
    })
    const ThreadBar = createThreadBar({
      activeTab,
      allOpenShown,
      ask,
      canAsk,
      closedOrMerged,
      ctx,
      deps,
      foldedChips,
      fresh,
      groupCount,
      groupsShown,
      markSeen,
      observeThreadBar,
      railAvailable,
      shownChips,
      showThreadBar,
      toggleGroup,
      ui,
      visibleOpenThreads,
    })
    const Tabs = createTabs({
      activeTab,
      checkItems,
      conversation,
      ctx,
      deps,
      freshThreadCount,
      hasNonPassingChecks,
      narrow,
      passingChecks,
      switchTab,
      ui,
      unreadComments,
      unreadWarning,
      unresolvedThreads,
      unsuccessfulCount,
      yourTurnCount,
    })
    const Blockers = createBlockers({
      behindBase,
      blockersOpen,
      blockerSummary,
      canAsk,
      cancelledChecks,
      checkItems,
      closedOrMerged,
      ctx,
      deps,
      errorMessage,
      failingChecks,
      fixCi,
      fixConflicts,
      load,
      loadError,
      loading,
      markingReady,
      markReady,
      mergeBase,
      otherRepo,
      passingChecks,
      props,
      setBlockersOpen,
      setUpdateCaret,
      setUpdateMenuOpen,
      switchTab,
      ui,
      unpulled,
      unsuccessfulCount,
      updateBranch,
      updateCaretEl,
      updateMenuOpen,
      updateMethod,
      updatingBranch,
      wrongBranch,
    })
    const WhoRow = createWhoRow({
      approve,
      approved,
      approving,
      canApprove,
      ctx,
      inlineStatus,
      mergePr,
      mergeState,
      merging,
      narrow,
      now,
      requestChangesOn,
      requestingChanges,
      reviewerAge,
      reviewerGlyph,
      reviewerIcon,
      reviewersButtonEl,
      reviewersByUrgency,
      reviewersMenuBox,
      reviewersOpen,
      reviewerSummary,
      reviewerText,
      setReviewersButton,
      setReviewersMenuBox,
      setReviewersOpen,
      stackedActions,
      summaryLabel,
      ui,
    })
    const MetaRow = createMetaRow({
      behindLabel,
      behindQuietly,
      canAsk,
      copiedBranch,
      copyBranch,
      ctx,
      deps,
      mergeBase,
      props,
      quietMenuBox,
      quietUpdateButtonEl,
      quietUpdateOpen,
      setQuietMenuBox,
      setQuietUpdateButton,
      setQuietUpdateOpen,
      snapshotOf,
      ui,
      updateBranch,
      updateMethod,
      updatingBranch,
    })
    const TitleRow = createTitleRow({
      changingState,
      closePr,
      copiedPath,
      copyPathValue,
      ctx,
      deps,
      load,
      loading,
      reopenPr,
      stateAction,
      stateKind,
      stateLabel,
      ui,
    })

    return (
      <div
        class="wpr"
        ref={observeRoot}
        data-narrow={narrow() ? "" : undefined}
        data-tools-inline={toolsInline() ? "" : undefined}
      >
        <Show
          when={pr()}
          fallback={
            <div class="wpr-empty">
              <span class="wpr-empty-message">
                <Show when={target() && !loadError()}>
                  <span class="wts-spinner" aria-hidden="true" />
                </Show>
                {emptyMessage()}
              </span>
              <Show when={loadError()}>
                <ui.Button size="small" variant="ghost" icon="refresh" disabled={loading()} onClick={() => void load()}>
                  {ctx.t("pr.retry")}
                </ui.Button>
              </Show>
            </div>
          }
        >
          {(currentPr) => (
            <>
              <header class="wpr-head">
                <TitleRow currentPr={currentPr} />

                <div class="wpr-meta-stack" ref={observeMeta} data-joined={metaJoined() ? "" : undefined}>
                  <MetaRow currentPr={currentPr} />
                  <WhoRow currentPr={currentPr} />
                </div>
              </header>

              <Blockers currentPr={currentPr} />

              <Tabs currentPr={currentPr} />

              <ThreadBar currentPr={currentPr} />

              <div class="wpr-body">
                <div
                  class="wpr-scroll"
                  tabIndex={-1}
                  classList={{ "wpr-scrolling": scrolling() }}
                  data-fade-top={fadeTop() ? "" : undefined}
                  data-fade-bottom={fadeBottom() ? "" : undefined}
                  ref={observeScroll}
                  onScroll={onScroll}
                >
                  <ConversationTab currentPr={currentPr} />
                  <ThreadsTab currentPr={currentPr} />

                  <ChecksTab currentPr={currentPr} />

                  <Show when={activeTab() === "description"}>
                    <Show
                      when={currentPr().description.trim()}
                      fallback={<p class="wpr-muted wpr-desc-pane">{ctx.t("pr.noDescription")}</p>}
                    >
                      {(description) => (
                        <div class="wpr-desc-pane">
                          <RichMarkdown
                            text={description()}
                            source={description()}
                            onTask={
                              currentPr().canEditDescription
                                ? (index, checked) =>
                                    toggleTask({ id: currentPr().id, body: description() }, index, checked)
                                : undefined
                            }
                          />
                        </div>
                      )}
                    </Show>
                  </Show>
                </div>
                <Show when={railAvailable() && deps.filesRail.shown()}>
                  <aside class="wpr-rail" aria-label={ctx.t("pr.filesRail")}>
                    <div class="wpr-rail-head">{ctx.t("pr.filesRail")}</div>
                    <For each={groupPaths()}>
                      {(path) => {
                        const badge = badgeOf(path)
                        const parts = splitPath(path)
                        const count = () => groupByPath().get(path)?.threads.length ?? 0
                        const isActive = () => resolvedActiveFile() === path
                        return (
                          <button
                            type="button"
                            class="wpr-rail-row"
                            classList={{ "wpr-rail-active": isActive() }}
                            title={path}
                            onClick={() => jumpToFile(path)}
                          >
                            <span class="wpr-file-badge" style={{ color: badge.color }}>
                              {badge.label}
                            </span>
                            <span class="wpr-rail-name">{parts.name}</span>
                            <span class="wpr-rail-count">{count()}</span>
                          </button>
                        )
                      }}
                    </For>
                  </aside>
                </Show>
              </div>
            </>
          )}
        </Show>
      </div>
    )
  }

  return { View, panelKey }
}
