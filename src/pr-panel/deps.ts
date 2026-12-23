import type { IconName } from "@opencode/plugin/gui"
import type { FailureReport, FailureState } from "../git-recovery"
import type { PolishField } from "../polish"
import type { PromptKey, PromptVars } from "../prompts"
import type { Lane } from "../requests"
import type { PullRequestDetails } from "../rpc/github-types"
import type {
  ConvoRead,
  Details,
  MergeMethod,
  PrPreview,
  PrSeen,
  PrTabView,
  PrTarget,
  Rpc,
  UpdateMethod,
} from "./types"

export type PrPanelDeps = {
  PolishField: PolishField
  rpc: () => Rpc | undefined
  /**
   * Reads a PR from GitHub, sharing a read already running for it; `fresh` waits for one that starts after the call.
   * Without it, the panel calls `githubPullRequest` itself.
   */
  readPullRequest?: (
    target: { repo: string; number: number },
    options?: { fresh?: boolean; lane?: Lane },
  ) => Promise<PullRequestDetails>
  /** Shows the conversation again if the session's side panel is at full width. */
  exitFullWidth?: (sessionID: string) => void
  /** The pull request shown for each session, kept across reloads. */
  targetOf: (sessionID: string) => PrTarget | undefined
  /** What each PR tab last showed, keyed by session and tab; saved across restarts. */
  views: {
    get: (key: string) => PrTabView | undefined
    set: (key: string, view: PrTabView) => void
  }
  /** The PR of the folder's checked-out branch, shown by a session's PR tab that has no PR of its own. */
  branchPrOf?: (directory: string) => PrTarget | undefined
  /** The folder's checked-out branch, if known. */
  branchOf: (directory: string) => string | undefined
  checkoutBranch: (directory: string, branch: string) => void
  /** The folder's checked-out commit and its distance from the upstream branch, as of the last status check. */
  gitStateOf: (directory: string) =>
    | {
        head?: string
        ahead?: number
        behind?: number
        upstream?: string
        tracking?: string
        pushes?: string
        base?: string
      }
    | undefined
  pull: (directory: string) => void
  /** Keeps branch marks and open PR lists current between their own refreshes. */
  onStatus?: (pr: Details, waiting: number) => void
  /** Called after the user approves or requests changes, since that can take the PR off lists of pending reviews. */
  onReviewed?: () => void
  /** Called after the user reopens a PR; closing it had dropped it from the sidebar and PR lists. */
  onReopened?: () => void
  /** Whether the "Files with comments" list shows, remembered across PRs and reloads. */
  filesRail: { shown: () => boolean; set: (shown: boolean) => void }
  /** The merge method last used in a repo, remembered across reloads. */
  mergeMethodOf: (repo: string) => MergeMethod | undefined
  setMergeMethod: (repo: string, method: MergeMethod) => void
  updateMethodOf: (repo: string) => UpdateMethod | undefined
  setUpdateMethod: (repo: string, method: UpdateMethod) => void
  /** Saved "seen" state per PR, keyed `owner/repo#number`. */
  /** Saved state has loaded from disk; until then, nothing seen may be written. */
  seenReady: () => boolean
  seenOf: (key: string) => PrSeen | undefined
  setSeen: (key: string, seen: PrSeen) => void
  /** Conversation comments marked read per PR, keyed `owner/repo#number`, with when each was marked. */
  convoReadOf: (key: string) => readonly ConvoRead[]
  /** Marks comments read (with when) or unread, leaving the PR's other comments as they are. */
  changeConvoRead: (key: string, change: { read?: readonly ConvoRead[]; unread?: readonly string[] }) => void
  /** Saved read state has loaded from disk; until then, every comment would look unread. */
  convoReady: () => boolean
  /** Records a PR's unread conversation count for views outside the panel. */
  setConvoUnread: (key: string, count: number) => void
  /** Records when a PR's newest loaded conversation comment was posted (0 for none), for views outside the panel. */
  setConvoLatest: (key: string, at: number) => void
  /** Opens the session's Changes tab for the PR, revealing `path` in it. */
  openChanges: (sessionID: string, pr: PrPreview, path?: string) => void
  /** Records the PR's details as just loaded, for its Changes tab. */
  refreshDetails?: (pr: PrPreview) => void
  /** Opens a file of the folder in the app chosen in settings; undefined when there is nothing to offer. */
  openIn?: (directory: string, file: string) => { label: string; icon: IconName; run: () => void } | undefined
  /** An agent prompt: the user's version from settings, else the default. */
  prompt: (key: PromptKey, vars?: PromptVars) => string
  /** The folder's git status as last read, recorded when an action starts in case it fails. */
  snapshot: (directory: string) => FailureState | undefined
  /** Offers a failed action to the agent in a fresh session in the folder. */
  fixFailure: (report: FailureReport) => void
  icons: {
    pr: IconName
    prClosed: IconName
    prMerged: IconName
    threads: IconName
  }
}
