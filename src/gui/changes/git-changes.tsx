import type { PluginIconName, ServerRef } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createChangesPanel } from "../../changes-panel"
import { type WorkMode } from "../../changes-panel/modes"
import { type PrRef, prRefKey } from "../../changes-panel/pr-ref"
import { type ScrollSpot } from "../../changes-panel/scroll-spot"
import type { FailurePr, FailureReport, FailureState } from "../../git-recovery"
import type { PolishField } from "../../polish"
import type { PromptKey, PromptVars } from "../../prompts"
import type { Lane, SchedulerStats } from "../../requests"
import type { BranchPullRequest, PullRequestDetails } from "../../rpc/github-types"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import { CHANGES_VIEWS_KEPT, DEFAULT_DIFF_CONTEXT_LINES } from "../stores"

// Context lines around the agent turn's hunks. The server sends every file's patch at once, so whole-file context
// (as the git views load per file) could make one response very large.
const TURN_CONTEXT = 20

export type GitChangesDeps = {
  branchPr: (directory: string) => BranchPullRequest | undefined
  changesScroll: {
    get: (key: string, view: string) => ScrollSpot | undefined
    set: (key: string, view: string, spot: ScrollSpot) => void
    prune: (key: string, keep: (view: string) => boolean) => void
  }
  commitBase: (directory: string) => string | undefined
  ctx: GuiContext
  customPrompt: (key: PromptKey) => string | undefined
  expandedPanels: { get: (session: string) => boolean; set: (session: string, expanded: boolean) => void }
  failurePr: (directory: string) => FailurePr | undefined
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  gitRpc: () => LoomClient | undefined
  openInAction: (
    directory: string,
    file?: string,
  ) => { label: string; icon: PluginIconName | "folder" | "terminal"; run: () => undefined } | undefined
  PolishField: PolishField
  prDetailsErrors: Accessor<Record<string, string>>
  prDetailsOf: (pr: PrRef) => BranchPullRequest | undefined
  prompt: (key: PromptKey, vars?: PromptVars) => string
  refreshGitFor: (directories: string[]) => Promise<void>
  refreshPrDetails: (pr: PrRef, options?: { unlessFresh?: boolean }) => Promise<PullRequestDetails["pr"]>
  requests: {
    schedule: <T>(lane: Lane, task: () => Promise<T>, options?: { signal?: AbortSignal; label?: string }) => Promise<T>
    wrap<T extends object>(target: T, lane: Lane): T
    stats: () => SchedulerStats
    dispose(): void
  }
  revealFile: Accessor<{ sessionID: string; path: string; seq: number; pr?: string } | undefined>
  scheduleBranchPrs: (force?: boolean) => void
  server: () => ServerRef | undefined
  stateSnapshot: (directory: string) => FailureState | undefined
  stores: GuiStores
  switchBranch: (directory: string) => Promise<void>
  workingTarget: Accessor<{ sessionID: string; seq: number; mode: WorkMode } | undefined>
}

export function createGitChanges(deps: GitChangesDeps) {
  const {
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
  } = deps
  const gitChanges = createChangesPanel(ctx, {
    PolishField,
    rpc: gitRpc,
    scheduler: requests,
    exitFullWidth: (session) => expandedPanels.set(session, false),
    scrollSpots: changesScroll,
    prompt,
    commitInstructions: () => customPrompt("changes.commitDraftPrompt"),
    switchBranch: (directory) => void switchBranch(directory),
    changed: (directory) => void refreshGitFor([directory]),
    // A push moves the PR's head on GitHub; re-reading it soon keeps PR line comments available.
    pushed: () => scheduleBranchPrs(true),
    snapshot: stateSnapshot,
    fixFailure: (report) => void fixFailure({ ...report, pr: report.pr ?? failurePr(report.directory) }),
    pullRequest: (directory) => {
      const pr = branchPr(directory)
      return pr && pr.state !== "merged" ? pr : undefined
    },
    prDetails: {
      get: prDetailsOf,
      refresh: (pr) => void refreshPrDetails(pr),
      error: (pr) => prDetailsErrors()[prRefKey(pr).toLowerCase()],
    },
    icons: {
      commit: ctx.icons.commit,
      contextLess: ctx.icons.contextLess,
      contextMore: ctx.icons.contextMore,
      contextAll: ctx.icons.contextAll,
      filter: ctx.icons.filter,
      split: ctx.icons.split,
      pr: ctx.icons.pr,
    },
    fileList: {
      shown: () => stores.changesView.value.files,
      set: (files) => stores.changesView.set({ files }),
      width: () => stores.changesTree.value.width,
      setWidth: (width) => stores.changesTree.set({ width }),
    },
    prefs: {
      layout: () => stores.changesPrefs.value.layout,
      setLayout: (layout) =>
        stores.changesPrefs.update((draft) => {
          draft.layout = layout
          return undefined
        }),
      wrap: () => stores.changesPrefs.value.wrap,
      setWrap: (wrap) =>
        stores.changesPrefs.update((draft) => {
          draft.wrap = wrap
          return undefined
        }),
      ignoreWhitespace: () => stores.changesPrefs.value.ignoreWhitespace,
      setIgnoreWhitespace: (ignoreWhitespace) =>
        stores.changesPrefs.update((draft) => {
          draft.ignoreWhitespace = ignoreWhitespace
          return undefined
        }),
      contextLines: () => stores.changesContext.value?.lines ?? DEFAULT_DIFF_CONTEXT_LINES,
      setContextLines: (lines) => stores.changesContext.set({ lines }),
      imageMode: () => stores.changesImage.value.mode,
      setImageMode: (mode) => stores.changesImage.set({ mode }),
      commitOpen: (place) =>
        place === "dock" ? (stores.changesCommit.value.docked ?? true) : stores.changesCommit.value.open,
      setCommitOpen: (place, open) =>
        stores.changesCommit.set({
          ...stores.changesCommit.value,
          ...(place === "dock" ? { docked: open } : { open }),
        }),
    },
    view: {
      get: (session) => {
        const saved = stores.changesModes.value.list.find((item) => item.session === session)
        return saved ? { mode: saved.mode, commit: saved.commit || undefined, turn: saved.turn } : undefined
      },
      set: (session, view) => {
        const list = stores.changesModes.value.list
        const last = list[list.length - 1]
        const commit = view.commit ?? ""
        const turn = view.turn || undefined
        if (last?.session === session && last.mode === view.mode && last.commit === commit && last.turn === turn) return
        stores.changesModes.update((draft) => {
          const index = draft.list.findIndex((item) => item.session === session)
          if (index !== -1) draft.list.splice(index, 1)
          draft.list.push({ session, mode: view.mode, commit, ...(turn ? { turn } : {}) })
          if (draft.list.length > CHANGES_VIEWS_KEPT) draft.list.splice(0, draft.list.length - CHANGES_VIEWS_KEPT)
          return undefined
        })
      },
    },
    lastTurn: {
      load: async (sessionID) => {
        const ref = server()
        if (!ref) throw new Error(ctx.t("changes.turnUnavailable"))
        const diffs = await ref.client.session.diff({ sessionID, context: TURN_CONTEXT })
        // An entry marked `more` stands for a listing cut short, not a file.
        return diffs.flatMap((diff) =>
          diff.more
            ? []
            : [
                {
                  path: diff.file,
                  status:
                    diff.status === "added"
                      ? ("A" as const)
                      : diff.status === "deleted"
                        ? ("D" as const)
                        : ("M" as const),
                  added: diff.additions,
                  deleted: diff.deletions,
                  patch: diff.patch,
                },
              ],
        )
      },
      watch: (sessionID, changed) => {
        const data = server()?.data
        if (!data) return () => {}
        const ofSession = (event: { data: { sessionID: string } }) => event.data.sessionID === sessionID && changed()
        const stops = [
          data.on("session.step.ended", ofSession),
          data.on("session.idle", ofSession),
          data.on("session.revert.committed", ofSession),
        ]
        return () => stops.forEach((stop) => stop())
      },
    },
    openIn: openInAction,
    revealTarget: revealFile,
    workingTarget,
    commitBase,
  })
  return gitChanges
}
