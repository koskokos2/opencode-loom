import type { IconName } from "@opencode/plugin/gui"
import type { FailureReport, FailureState } from "../git-recovery"
import type { PolishField } from "../polish"
import type { PromptKey, PromptVars } from "../prompts"
import type { Scheduler } from "../requests"
import type { LoomClient } from "../rpc-client"
import type { ChangedFile } from "../rpc/git-types"
import type { BranchPullRequest } from "../rpc/github-types"
import type { CommitPlace, CommitView, ImageMode, TurnFile, WorkMode } from "./modes"
import type { LateResult } from "./page-state"
import type { KeptLines } from "./kept-lines"
import type { PrRef } from "./pr-ref"
import type { GapState } from "./rows"
import type { PrCommentPosition } from "../diff/pr-comment-position"
import type { ScrollSpot } from "./scroll-spot"

type Rpc = LoomClient

export type ChangesPanelDeps = {
  /** Hosts which only expose file and commit reads must omit all Git write controls. */
  inspectOnly?: boolean
  /** A new embed binding must authorize ranges and paths before diff reads. */
  embedded?: boolean
  indexActivity?: ReturnType<typeof import("./index-activity").createIndexActivity>
  PolishField: PolishField
  rpc: () => Rpc | undefined
  hasOverlap: (directory: string) => boolean
  checkShipping?: () => Promise<boolean>
  retryPush: (directory: string) => void
  reviewChanges: (directory: string, draft?: boolean) => void
  /** Schedules the panel's reads alongside the window's other automatic ones; without it they run at once. */
  scheduler?: Scheduler
  switchBranch: (directory: string) => void
  /** Rechecks the sidebar's git numbers for a folder. Stages, reverts and commits report themselves. */
  changed: (directory: string) => void
  icons: {
    commit: IconName
    contextLess: IconName
    contextMore: IconName
    contextAll: IconName
    filter: IconName
    split: IconName
    pr: IconName
  }
  /**
   * Where each session's diff column was scrolled, per session and folder (`key`) and per view: a working copy mode,
   * `commits`, `commit:<sha>`, `turn` or `pr:<repo>#<number>`. Saved across restarts.
   */
  scrollSpots: {
    get: (key: string, view: string) => ScrollSpot | undefined
    set: (key: string, view: string, spot: ScrollSpot) => void
    /** Drops the spots of the views `keep` rejects. */
    prune?: (key: string, keep: (view: string) => boolean) => void
  }
  /** Whether the file list is shown and its width; saved across restarts. Width 0 means the default. */
  fileList: {
    shown: () => boolean
    set: (shown: boolean) => void
    width: () => number
    setWidth: (width: number) => void
  }
  prefs: {
    layout: () => "unified" | "split"
    setLayout: (layout: "unified" | "split") => void
    wrap: () => boolean
    setWrap: (wrap: boolean) => void
    ignoreWhitespace: () => boolean
    setIgnoreWhitespace: (ignore: boolean) => void
    contextLines: () => number
    setContextLines: (lines: number) => void
    /** How modified images are compared. */
    imageMode: () => ImageMode
    setImageMode: (mode: ImageMode) => void
    /** Whether the commit box is expanded; the file list and the dock under the diffs each keep their own. */
    commitOpen: (place: CommitPlace) => boolean
    setCommitOpen: (place: CommitPlace, open: boolean) => void
  }
  /** An agent prompt: the user's version from settings, else the default. */
  prompt: (key: PromptKey, vars?: PromptVars) => string
  /** The user's commit-message guidance for Draft, or undefined to use the built-in one. */
  commitInstructions: () => string | undefined
  /**
   * Which changes each session's panel shows, saved across reloads. `commit` is "all" or a commit id; `turn` shows
   * the newest agent turn's files.
   */
  view?: {
    get: (sessionID: string) => { mode: WorkMode; commit?: CommitView; turn?: boolean } | undefined
    set: (sessionID: string, view: { mode: WorkMode; commit?: CommitView; turn?: boolean }) => void
  }
  /** The files the session's newest agent turn changed; undefined when the server can't tell. */
  lastTurn?: {
    load: (sessionID: string) => Promise<TurnFile[]>
    /** Calls `changed` whenever the session's agent may have changed files; returns the unsubscribe. */
    watch: (sessionID: string, changed: () => void) => () => void
  }
  /** Shows the conversation again if the session's side panel is at full width. */
  exitFullWidth?: (sessionID: string) => void
  /** Opens the folder, or a file in it, in the app chosen in settings; undefined when there is nothing to offer. */
  openIn?: (directory: string, file?: string) => { label: string; icon: IconName; run: () => void } | undefined
  /**
   * External request (e.g. clicking a PR thread filename) to reveal a file in this session's Changes panel, or in its
   * tab for the PR `pr` (`owner/repo#number`).
   */
  revealTarget?: () =>
    | { sessionID: string; path: string; seq: number; pr?: string; at?: Pick<ScrollSpot, "line" | "lineOffset"> }
    | undefined
  /**
   * Asks the session's panel to show the working copy as it is now, as the sidebar's change count promises, in `mode`
   * until the fresh listing says another mode lists every file.
   */
  workingTarget?: () => { sessionID: string; seq: number; mode: WorkMode; draft?: () => boolean } | undefined
  /** The branch the folder's commits compare with, such as its PR's base; undefined uses the default branch. */
  commitBase?: (directory: string) => string | undefined
  /** The open or draft PR for the folder's checked-out branch, with its head and base commits on GitHub. */
  pullRequest?: (directory: string) => BranchPullRequest | undefined
  /** The details of the PR a PR tab shows, as last read from GitHub; `refresh` reads them again. */
  prDetails?: {
    get: (pr: PrRef) => BranchPullRequest | undefined
    refresh: (pr: PrRef) => void
    /** Why the PR's details couldn't be read again, while older ones are shown. */
    error?: (pr: PrRef) => string | undefined
  }
  /** How the PR a tab shows compares with GitHub's latest and with the folder's own branch. */
  prStatus?: () => {
    behind: number
    /** Newer commits or another base branch that wait for the person, or that couldn't be loaded. */
    update?: { state: "commits" | "base" | "failed"; draft?: boolean; run: () => void }
  }
  /** Told while lines are selected or a comment is open, when the diff shouldn't move. */
  hold?: (state: { busy: boolean; draft: boolean; clear: () => void }) => void
  /** Keeps unsent comments while the panel is unmounted. A panel that stays mounted needs none. */
  comments?: { get: () => readonly KeptComment[]; set: (comments: readonly KeptComment[]) => void }
  /** What finished while the panel was unmounted. */
  late?: () => LateResult | undefined
  /** Puts a quote in the message box for a host that can refuse it, and says whether it was taken. */
  quote?: (quote: { text: string; comment: string; path: string } & Partial<PrCommentPosition>) => Promise<boolean>
  /** Shows a notice whose only button uses a drafted commit message, also once the panel was unmounted. */
  offerDraft?: (
    notice: { title: string; description: string; actions: { label: string; run: () => void }[] },
    message: string,
  ) => void
  /** Called after Commit & Push pushed. */
  pushed?: () => void
  /** The folder's git status as last read, recorded when an action starts in case it fails. */
  snapshot: (directory: string) => FailureState | undefined
  /** Offers a failed action to the agent in a fresh session in the folder. */
  fixFailure: (report: FailureReport) => void
  /** Reports a failure through the host instead of the panel's own toast and details dialog. */
  reportFailure?: (title: string, report: FailureReport, headline?: string) => void
}

/** An unsent comment on a file's lines, or a question about the whole file. */
export type KeptComment = {
  /** The session and the folder or PR it was written in. */
  place: string
  view: { mode: WorkMode; commit?: CommitView; turn?: boolean }
  path: string
  text: string
  to: "agent" | "pr"
  lines?: KeptLines
  /** Where the lines were when it was written, or last sent. */
  spot?: string
  gaps?: GapState
}

// One file per line with its staged and unstaged status, as git's letters.
export const fileList = (files: readonly ChangedFile[]) =>
  files
    .map((file) =>
      [
        file.oldPath ? `${file.oldPath} → ${file.path}` : file.path,
        file.staged ? `staged ${file.staged}` : "",
        file.unstaged ? `unstaged ${file.unstaged === "?" ? "untracked" : file.unstaged}` : "",
      ]
        .filter(Boolean)
        .join(", "),
    )
    .join("\n")

export const PANEL_SOURCE = "Loom's Git changes panel"
