import type { PluginIconName, ServerRef, SessionRef } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createSignal } from "solid-js"
import { workingMode, type WorkMode } from "../../changes-panel/modes"
import { prChangesTabId, prOfChangesTab, type PrRef, prRefKey } from "../../changes-panel/pr-ref"
import type { ScrollSpot } from "../../changes-panel/scroll-spot"
import { errorText } from "../../error-text"
import type { FailurePr, FailureReport, FailureState } from "../../git-recovery"
import { createPolishField } from "../../polish"
import type { PrPreview, PrTabView } from "../../pr-panel/types"
import type { PromptKey, PromptVars } from "../../prompts"
import type { Scheduler } from "../../requests"
import type { GitState } from "../../rpc/git-types"
import type { BranchPullRequest, PullRequestDetails } from "../../rpc/github-types"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import { SERVER } from "../plugin-context"
import type { QueueView } from "../pr-types"
import type { SessionRow } from "../session-types"
import { CHANGES_VIEWS_KEPT } from "../stores"
import { createGitChanges } from "./git-changes"

// Commit and pull request preview views keep this many spots each per session, the most recently scrolled.
const SCROLL_VIEWS_KEPT = 5

export type ChangesWiringDeps = {
  push: (directory: string) => void
  hasOverlap: (directory: string) => boolean
  branchPr: (directory: string) => BranchPullRequest | undefined
  commitBase: (directory: string) => string | undefined
  ctx: GuiContext
  customPrompt: (key: PromptKey) => string | undefined
  failurePr: (directory: string) => FailurePr | undefined
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  gitRpc: () => LoomClient | undefined
  gitStates: Accessor<Partial<Record<string, GitState>>>
  isPr: (a: PrRef, b: PrRef) => boolean
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  openInAction: (
    directory: string,
    file?: string,
  ) => { label: string; icon: PluginIconName | "folder" | "terminal"; run: () => undefined } | undefined
  prDetailsErrors: Accessor<Record<string, string>>
  prDetailsOf: (pr: PrRef) => BranchPullRequest | undefined
  prompt: (key: PromptKey, vars?: PromptVars) => string
  refreshGitFor: (directories: string[]) => Promise<void>
  refreshPrDetails: (pr: PrRef, options?: { unlessFresh?: boolean }) => Promise<PullRequestDetails["pr"]>
  requests: Scheduler
  savedMemory: <V extends object>(store: {
    readonly value: { readonly list: readonly (V & { readonly key: string })[] }
    set(value: { list: (V & { key: string })[] }): void
  }) => { flush: () => void; get: (key: string) => V | undefined; set: (key: string, value: V) => void }
  savePrDetails: (next: PrPreview) => void
  scheduleBranchPrs: (force?: boolean) => void
  server: () => ServerRef | undefined
  sessionsById: Accessor<Map<string, SessionRow>>
  stateSnapshot: (directory: string) => FailureState | undefined
  stores: GuiStores
  switchBranch: (directory: string) => Promise<void>
  whenRouted: (sessionID: string, run: () => void) => void
}

export function createChangesWiring(deps: ChangesWiringDeps) {
  const {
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
  } = deps
  const [revealFile, setRevealFile] = createSignal<{ sessionID: string; path: string; seq: number; pr?: string }>()
  let revealSeq = 0
  const [workingTarget, setWorkingTarget] = createSignal<{
    sessionID: string
    seq: number
    mode: WorkMode
    draft?: () => boolean
  }>()
  let workingSeq = 0
  const prViews = savedMemory<PrTabView>(stores.prTabViews)
  const queueViews = savedMemory<QueueView>(stores.prQueueViews)
  const scrollEntries = savedMemory<ScrollSpot & { views?: readonly (ScrollSpot & { view: string })[] }>(
    stores.changesScroll,
  )
  const spotOf = ({ path, offset, top, line, lineOffset }: ScrollSpot): ScrollSpot => ({
    path,
    offset,
    top,
    line,
    lineOffset,
  })
  // Single commits and pull request previews are capped per session; the working copy modes, all commits and the
  // agent's last turn are a fixed few.
  const viewGroup = (view: string) => (view.includes(":") ? view.slice(0, view.indexOf(":")) : undefined)
  const changesScroll = {
    get: (key: string, view: string) => {
      const entry = scrollEntries.get(key)
      if (!entry) return undefined
      if (!entry.views) return spotOf(entry)
      const found = entry.views.find((item) => item.view === view)
      return found && spotOf(found)
    },
    set: (key: string, view: string, spot: ScrollSpot) => {
      const views = (scrollEntries.get(key)?.views ?? []).filter((item) => item.view !== view)
      views.push({ view, ...spotOf(spot) })
      const group = viewGroup(view)
      if (group) {
        const same = views.filter((item) => viewGroup(item.view) === group)
        for (const old of same.slice(0, Math.max(0, same.length - SCROLL_VIEWS_KEPT)))
          views.splice(views.indexOf(old), 1)
      }
      scrollEntries.set(key, { ...spotOf(spot), views })
    },
    prune: (key: string, keep: (view: string) => boolean) => {
      const entry = scrollEntries.get(key)
      if (!entry?.views || entry.views.every((item) => keep(item.view))) return
      scrollEntries.set(key, { ...spotOf(entry), views: entry.views.filter((item) => keep(item.view)) })
    },
  }

  // The Changes panel belongs to the routed session, so this routes to a session first: the given one, or for a
  // folder the current session when it belongs to that folder, else an unused or new session there.
  const expandedPanels = {
    get: (session: string) => stores.expandedSessions.value.list.includes(session),
    set: (session: string, expanded: boolean) => {
      const list = stores.expandedSessions.value.list
      const index = list.indexOf(session)
      if (expanded ? index === list.length - 1 && index !== -1 : index === -1) return
      stores.expandedSessions.update((draft) => {
        const at = draft.list.indexOf(session)
        if (at !== -1) draft.list.splice(at, 1)
        if (expanded) draft.list.push(session)
        if (draft.list.length > CHANGES_VIEWS_KEPT) draft.list.splice(0, draft.list.length - CHANGES_VIEWS_KEPT)
        return undefined
      })
    },
  }

  const PolishField = createPolishField({
    t: (key) => ctx.t(key),
    showButton: () => stores.polishButton.value.enabled,
    generate: async (text, kind, signal) => {
      const rpc = gitRpc()
      if (!rpc) throw new Error(ctx.t("polish.failed"))
      return rpc.polishText({ text, kind, instructions: prompt("text.polishPrompt") }, { signal })
    },
    notify: (error) =>
      ctx.toast.show(
        error === undefined
          ? { title: ctx.t("polish.unchanged") }
          : { variant: "error", title: ctx.t("polish.failed"), description: errorText(error) },
      ),
  })
  const gitChanges = createGitChanges({
    retryPush: deps.push,
    reviewChanges: (directory, draft) => void showChanges({ directory, working: true, draft }),
    hasOverlap: deps.hasOverlap,
    branchPr,
    changesScroll,
    commitBase,
    ctx,
    customPrompt,
    expandedPanels,
    failurePr,
    fixFailure,
    gitRpc,
    openInAction,
    PolishField,
    prDetailsErrors,
    prDetailsOf,
    prompt,
    refreshGitFor,
    refreshPrDetails,
    requests,
    revealFile,
    scheduleBranchPrs,
    server,
    stateSnapshot,
    stores,
    switchBranch,
    workingTarget,
  })
  const showChanges = async (
    target: ({ sessionID: string } | { directory: string }) & {
      path?: string
      /** Shows the working copy as it is now: no commit view or agent turn, and a fresh listing. */
      working?: boolean
      draft?: boolean
    },
  ) => {
    const current = ctx.sessions.current()
    const sessionID =
      "sessionID" in target
        ? target.sessionID
        : current?.directory === target.directory
          ? current.id
          : await newSession(target.directory, { keepCollapsed: true })
    if (!sessionID) return
    if (target.working) {
      const directory = "directory" in target ? target.directory : sessionsById().get(sessionID)?.directory
      const state = directory ? gitStates()[directory] : undefined
      const mode =
        state?.unstaged !== undefined && state.changes > 0 ? workingMode(state.changes, state.unstaged) : "unstaged"
      // Saved too, so a panel restoring the session's view on a session switch doesn't bring the old one back.
      stores.changesModes.update((draft) => {
        const index = draft.list.findIndex((item) => item.session === sessionID)
        if (index !== -1) draft.list.splice(index, 1)
        draft.list.push({ session: sessionID, mode, commit: "" })
        if (draft.list.length > CHANGES_VIEWS_KEPT) draft.list.splice(0, draft.list.length - CHANGES_VIEWS_KEPT)
        return undefined
      })
      let pending = target.draft
      setWorkingTarget({
        sessionID,
        seq: ++workingSeq,
        mode,
        draft: () => {
          if (!pending) return false
          pending = false
          return true
        },
      })
    }
    if (target.path) setRevealFile({ sessionID, path: target.path, seq: ++revealSeq })
    if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
    whenRouted(sessionID, () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(gitChanges.panelKey, session)
    })
  }
  // The session's Changes tab for a PR, under the casing it was opened with.
  const prChangesKey = (session: SessionRef, pr: PrRef) => {
    const storedId = ctx.layout.stored(session).find((id) => {
      const shown = prOfChangesTab(id)
      return !!shown && isPr(shown, pr)
    })
    return `${ctx.id}:${storedId ?? prChangesTabId(pr)}`
  }
  // Opens the session's Changes tab for a PR, beside the folder's own, revealing `path` in it.
  const showPrChanges = (sessionID: string, pr: PrPreview, path?: string) => {
    savePrDetails(pr)
    if (path) setRevealFile({ sessionID, path, seq: ++revealSeq, pr: prRefKey(pr) })
    if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
    whenRouted(sessionID, () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(prChangesKey(session, pr), session, { tab: "select" })
    })
  }
  return {
    expandedPanels,
    gitChanges,
    PolishField,
    prChangesKey,
    prViews,
    queueViews,
    scrollEntries,
    showChanges,
    showPrChanges,
  }
}
