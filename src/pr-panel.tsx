import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  For,
  getOwner,
  onCleanup,
  Show,
  untrack,
  type JSX,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { RpcClient } from "@opencode/client"
import type { Context, IconName } from "@opencode/plugin/gui"
import type { PolishField } from "./polish"
import { highlightLines, languageOf } from "./highlight"
import { isMacPlatform, KeyHint, submitKeys } from "./key-hint"
import type { FailureReport, FailureState } from "./git-recovery"
import type { PromptKey, PromptVars } from "./prompts"
import { reviewerMark, reviewerNotes, reviewerStatus, type CardLine } from "./reviewers"
import { taskMarks } from "./task-list"
import { decorateMarkdown, hunkLines, hunkRange, suggestionsOf, withTimeTags, type HunkLine } from "./github-markdown"
import type { Loom } from "./rpc"
import type { BranchPullRequest, ConversationCursors, EarlierThreadComments, OlderConversation, PrCheck, PrConversationComment, PrReviewer, PullRequestDetails, ReviewComment, ReviewThread } from "./rpc/github-types"
import type { GitResult } from "./rpc/git-types"
import type { Lane } from "./requests"
import { waitingForViewer } from "./review-threads"

type Rpc = RpcClient<typeof Loom>
type Details = NonNullable<PullRequestDetails["pr"]>
type ThreadGroup = "you" | "others" | "resolved"
const THREAD_GROUPS: readonly ThreadGroup[] = ["you", "others", "resolved"]
// GitHub's clock and this machine's can disagree by a little.
const STARTED_SKEW_MS = 60_000
const threadWaitsForViewer = (pr: Details, thread: ReviewThread) =>
  !!pr.viewer &&
  waitingForViewer(
    {
      resolved: thread.resolved,
      comments: thread.comments.map((comment) => ({
        byViewer: comment.author === pr.viewer,
        pending: comment.pending,
      })),
    },
    pr.viewerIsAuthor,
  )
type LoadError = { status: "missing" | "logged-out" | "error"; message?: string }
export type MergeMethod = "merge" | "squash" | "rebase"
export type UpdateMethod = "merge" | "rebase"
/** When the user last marked a PR's comments seen, and the comments they posted since. */
/** `known`: comments that never count as new, newer than `at` or not: ones you posted and ones you acted on. */
export type PrSeen = { at: number; known: readonly string[] }
const SEEN_KNOWN_KEPT = 200
const PR_TABS = ["threads", "conversation", "checks", "description"] as const
type PrTab = (typeof PR_TABS)[number]
/**
 * Where a PR sub-tab was scrolled: the thread or comment at the top (`anchor`) and how far into it, so the spot holds
 * when content above it changes. `top` is the fallback once that item is gone.
 */
export type PrSpot = { tab: string; anchor?: string; offset: number; top: number }
/** What a session's PR tab last showed: the PR (`owner/repo#number`), the sub-tab in front, and each sub-tab's spot. */
export type PrTabView = { pr: string; tab: string; spots: readonly PrSpot[] }
export type ConvoRead = { id: string; at: number }
/** A PR shown in Changes from GitHub, without checking it out. */
export type PrPreview = Pick<
  BranchPullRequest,
  "repo" | "number" | "branch" | "base" | "title" | "url" | "id" | "headSha" | "baseSha"
>

// Polls only while the panel is on screen, focused, and the PR is still open.
const POLL_MS = 30_000
const TICK_MS = 60_000
const HUNK_TAIL_LINES = 3
const WIDE_WIDTH = 720
// At or below this panel width, the review and merge buttons get their own line under the author line.
const STACKED_ACTIONS_WIDTH = 560
// At or below this panel width, the title keeps to three lines, reviewers shrink to counts and tabs to icons.
const NARROW_WIDTH = 420
// Above this panel width, the PR number, Refresh and Expand follow the title instead of the panel's right edge, which
// would leave them far from it.
const TOOLS_INLINE_WIDTH = 1500
// The branch line and the author line share a line only when the whole author line fits beside the branch line with
// the branch name cut to this width. JOIN_GAP is the divider's margin, padding and border between them.
const JOIN_BRANCH_MIN = 200
const JOIN_GAP = 25
const BOT_CLAMP_CHARS = 220
const BOT_CLAMP_LINES = 4
const QUIET_MENU_WIDTH = 300
const REVIEWERS_MENU_WIDTH = 280
// Merge states where GitHub has already checked everything else, so a behind branch would have shown as BEHIND had the
// repo required it to be up to date. BLOCKED and the rest can hide that requirement.
const MERGE_ALLOWED_STATES = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"])

const relative = (time: number, now: number) => {
  if (!Number.isFinite(time) || time <= 0) return ""
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

const formatDuration = (seconds?: number) => {
  if (seconds === undefined) return ""
  if (seconds < 60) return `${seconds}s`
  const mins = Math.floor(seconds / 60)
  const rem = seconds % 60
  return rem ? `${mins}m ${rem}s` : `${mins}m`
}

const isLongBotComment = (body: string) => body.length > BOT_CLAMP_CHARS || body.split("\n").length > BOT_CLAMP_LINES

// GitHub's own alert blocks and warning emoji mark a comment as a warning from anyone. For bots, warning words do too,
// but only on the first visible line: bots lead with their verdict, and the rest is often quoted tickets or logs.
const ALERT_BLOCK = /^\s*>\s*\[!(WARNING|CAUTION|IMPORTANT)\]/im
const WARNING_EMOJI = /⚠|🚨|❌|⛔|🔴/u
const BOT_WARNING_WORDS =
  /\b(fail(ed|ure|ing|s)?|vulnerab\w*|security|breaking|critical|high severity|leak(s|ed|ing)?|exposed|secret)\b/i
const warningKind = (body: string, isBot: boolean): "alert" | "keyword" | undefined =>
  ALERT_BLOCK.test(body) || WARNING_EMOJI.test(body)
    ? "alert"
    : isBot && BOT_WARNING_WORDS.test(botFirstLine(body))
      ? "keyword"
      : undefined

// A closed <details> renders as just its summary, so the preview must not lift a line from inside one.
const collapseClosedDetails = (text: string) => {
  let previous
  do {
    previous = text
    text = text.replace(/<details(?![^>]*\bopen\b)[^>]*>((?:(?!<details\b)[\s\S])*?)<\/details>/gi, (_, inner) => {
      const summary = /<summary[^>]*>([\s\S]*?)<\/summary>/i.exec(inner)?.[1].trim()
      return summary ? `\n${summary}\n` : "\n"
    })
  } while (text !== previous)
  return text
}

// The first meaningful line of a bot comment, with markup-only lines skipped and closed <details> reduced to summaries.
const botFirstLine = (body: string) =>
  collapseClosedDetails(body.replace(/<!--[\s\S]*?-->/g, ""))
    .split("\n")
    .find(
      (line) => line.trim() && !/^\s*<\/?(details|summary|div|p|br|img|picture|source|hr|table|tr|td)\b/i.test(line),
    )
    ?.trim() ?? ""

// The first meaningful line of a bot comment followed by every GitHub alert block in it.
const botPreview = (body: string) => {
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split("\n")
  const first = botFirstLine(body)
  const alerts: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*>\s*\[!(WARNING|CAUTION|IMPORTANT|NOTE|TIP)\]/i.test(lines[i])) continue
    const block = [lines[i]]
    while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) block.push(lines[++i])
    alerts.push(block.join("\n"))
  }
  return [first, ...alerts].filter(Boolean).join("\n\n")
}

// Roughly the text a reader sees: no comments, tags, images or link targets. Bots often end with markup that renders
// as little or nothing (hidden IDs, badge images, "Fix in…" buttons), which shouldn't count as more to show.
const visibleText = (markdown: string) =>
  markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[#>*_`|~-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
// Folding is only worth it when it hides a real amount of text.
const FOLD_MIN_HIDDEN_CHARS = 80

const stripHtmlComments = (markdown: string) => markdown.replace(/<!--[\s\S]*?-->/g, "")
const openAllDetails = (markdown: string) => markdown.replace(/<details\b(?![^>]*\bopen\b)/gi, "<details open")
// Source lines with readable text; wrapping, tables and code blocks make this approximate.
const textLineCount = (markdown: string) =>
  stripHtmlComments(markdown)
    .split("\n")
    .filter((line) => visibleText(line)).length

const TEST_COLOR = "#e37933"
const EXTENSION_BADGES: Record<string, { label: string; color: string }> = {
  ts: { label: "TS", color: "#519aba" },
  mts: { label: "TS", color: "#519aba" },
  cts: { label: "TS", color: "#519aba" },
  tsx: { label: "TS", color: "#519aba" },
  js: { label: "JS", color: "#cbcb41" },
  mjs: { label: "JS", color: "#cbcb41" },
  cjs: { label: "JS", color: "#cbcb41" },
  jsx: { label: "JS", color: "#519aba" },
  json: { label: "{}", color: "#cbcb41" },
  jsonc: { label: "{}", color: "#cbcb41" },
  md: { label: "M↓", color: "#519aba" },
  mdx: { label: "M↓", color: "#519aba" },
  html: { label: "<>", color: "#e37933" },
  css: { label: "#", color: "#519aba" },
  scss: { label: "#", color: "#f55385" },
  svg: { label: "SV", color: "#a074c4" },
  yml: { label: "Y", color: "#a074c4" },
  yaml: { label: "Y", color: "#a074c4" },
  toml: { label: "CF", color: "#6d8086" },
  sh: { label: "$", color: "#8dc149" },
  bash: { label: "$", color: "#8dc149" },
  sql: { label: "Q", color: "#f55385" },
  prisma: { label: "PR", color: "#519aba" },
  graphql: { label: "GQ", color: "#f55385" },
  py: { label: "PY", color: "#519aba" },
  go: { label: "GO", color: "#519aba" },
  rs: { label: "RS", color: "#e37933" },
  rb: { label: "RB", color: "#cc3e44" },
  java: { label: "JV", color: "#cc3e44" },
  kt: { label: "KT", color: "#e37933" },
  swift: { label: "SW", color: "#e37933" },
  php: { label: "PH", color: "#a074c4" },
  c: { label: "C", color: "#519aba" },
  h: { label: "H", color: "#a074c4" },
  cpp: { label: "C+", color: "#519aba" },
  cs: { label: "C#", color: "#8dc149" },
  vue: { label: "VU", color: "#8dc149" },
  svelte: { label: "SV", color: "#cc3e44" },
  tf: { label: "TF", color: "#a074c4" },
  proto: { label: "PB", color: "#519aba" },
  dockerfile: { label: "DK", color: "#519aba" },
  lock: { label: "LK", color: "#6d8086" },
}

const isTestPath = (path: string) => {
  const lower = path.toLowerCase()
  const name = lower.split("/").pop() ?? lower
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ||
    /_test\.(go|py|rs)$/.test(name) ||
    /^test_.*\.py$/.test(name) ||
    /_spec\.rb$/.test(name) ||
    /(?:test|spec)\.(java|kt|swift)$/.test(name) ||
    /(^|\/)__tests__\//.test(lower)
  )
}

const badgeOf = (path: string) => {
  const name = (path.split("/").pop() ?? path).toLowerCase()
  const test = isTestPath(path)
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return EXTENSION_BADGES.dockerfile
  if (name === "makefile") return { label: "MK", color: "#e37933" }
  if (name.startsWith(".env")) return EXTENSION_BADGES.env ?? { label: "EN", color: "#cbcb41" }
  const ext = name.includes(".") ? (name.split(".").pop() ?? "") : ""
  const base = EXTENSION_BADGES[ext] ?? { label: ext.slice(0, 2).toUpperCase() || "·", color: "#8b949e" }
  return test ? { label: base.label, color: TEST_COLOR } : base
}

const splitPath = (path: string) => {
  const index = path.lastIndexOf("/")
  return index === -1 ? { dir: "", name: path } : { dir: path.slice(0, index + 1), name: path.slice(index + 1) }
}

/** Extracts the trailing lines of a GitHub diffHunk with their line numbers for inline thread context. */
const parseHunkTail = (hunk: string): HunkLine[] => (hunk ? hunkLines(hunk).slice(-HUNK_TAIL_LINES) : [])

/**
 * The lines a suggestion in `thread` replaces, read from the diff hunk it was made on. `start` numbers them as at the
 * PR's head while the thread is current (`atHead`), otherwise as they were when the thread was made.
 */
const suggestionTarget = (thread: ReviewThread) => {
  if (thread.leftSide || !thread.originalLine) return undefined
  const lines = hunkRange(thread.diffHunk, thread.originalStartLine ?? thread.originalLine, thread.originalLine)
  if (!lines) return undefined
  const current = thread.outdated ? undefined : (thread.startLine ?? thread.line)
  const atHead = current !== undefined && thread.line - current + 1 === lines.length
  return { start: atHead ? current : (thread.originalStartLine ?? thread.originalLine), lines, atHead }
}

// Suggestion blocks spelled out for the model, which otherwise sees only the replacement text.
const suggestionText = (thread: ReviewThread, body: string) => {
  const target = suggestionTarget(thread)
  return suggestionsOf(body)
    .map((lines) => {
      const range = target ? `lines ${target.start}-${target.start + target.lines.length - 1}` : "the commented lines"
      const when = target && !target.atHead ? " as they were when the comment was made" : ""
      const diff = [...(target?.lines ?? []).map((line) => `-${line}`), ...lines.map((line) => `+${line}`)]
      return `This comment is a GitHub suggested change: it replaces ${range} of ${thread.path}${when} with the suggestion block's content. As a diff:\n\`\`\`diff\n${diff.join("\n")}\n\`\`\``
    })
    .join("\n\n")
}

// The commands an agent needs to reply to and resolve a thread through the `gh` CLI.
const handles = (pr: { repo: string; number: number }, thread: ReviewThread) =>
  [
    `Reply: gh api repos/${pr.repo}/pulls/${pr.number}/comments/${thread.replyTo}/replies -f body='<reply>'`,
    `Resolve: gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "${thread.id}"}) { thread { isResolved } } }'`,
  ].join("\n")

// The thread as the model reads it, inside a quote: where it is, then each comment with its author.
const threadText = (thread: ReviewThread) =>
  [
    `File: ${thread.path}${thread.line ? `:${thread.line}` : ""}${thread.outdated ? " (outdated: the code has changed since)" : ""}`,
    ...thread.comments.flatMap((comment, index) => [
      [`@${comment.author} (${comment.url}):\n${comment.body.trim()}`, suggestionText(thread, comment.body)]
        .filter(Boolean)
        .join("\n\n"),
      ...(index === 0 && thread.earlier
        ? [`(${thread.earlier.count} earlier replies left out here; read them on GitHub if they matter.)`]
        : []),
    ]),
  ].join("\n\n")

const authorHue = (login: string) => {
  let hash = 0
  for (const char of login) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 360
}

const initialsOf = (login: string) =>
  login
    .replace(/\[bot\]$/, "")
    .split(/[-_.\s&/]+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?"

/** The author's GitHub picture, or coloured initials when there is no picture or it fails to load. */
const Avatar = (props: { login: string; url?: string; large?: boolean }) => {
  const [failedUrl, setFailedUrl] = createSignal<string>()
  return (
    <span
      class="wpr-avatar"
      classList={{ "wpr-avatar-large": props.large }}
      style={{ "--wpr-avatar-hue": authorHue(props.login) }}
      aria-hidden="true"
    >
      <Show when={props.url && props.url !== failedUrl()} fallback={initialsOf(props.login)}>
        <img
          src={props.url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(props.url)}
        />
      </Show>
    </span>
  )
}

// Each session gets its own panel, so a session switch remounts it. The last loaded PR is kept here so coming back
// shows it right away while a fresh load runs.
type CachedPr = {
  data: Details
  older: PrConversationComment[]
  olderMore?: ConversationCursors
  olderLoaded: boolean
}
const PR_CACHE_MAX = 20
const prCache = new Map<string, CachedPr>()

const putLru = <V,>(map: Map<string, V>, key: string, value: V, max: number) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

/** A side-panel tab with one pull request: its status, checks, reviewers, review threads, and conversation. */
export type PrTarget = { repo: string; number: number }

export function createPrPanel(
  ctx: Context,
  deps: {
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
    gitStateOf: (
      directory: string,
    ) => { head?: string; ahead?: number; behind?: number; upstream?: string; tracking?: string } | undefined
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
      fold: IconName
      pr: IconName
      prClosed: IconName
      prMerged: IconName
      threads: IconName
    }
  },
) {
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
    const [collapsedThreads, setCollapsedThreads] = createStore<Record<string, boolean>>({})
    const [expandedBots, setExpandedBots] = createStore<Record<string, boolean>>({})
    const [openRead, setOpenRead] = createStore<Record<string, boolean>>({})
    const [flashId, setFlashId] = createSignal<string>()
    // Older conversation pages loaded on request; polls refresh only the newest page.
    const [older, setOlder] = createSignal<PrConversationComment[]>([])
    const [olderMore, setOlderMore] = createSignal<ConversationCursors>()
    const [olderLoaded, setOlderLoaded] = createSignal(false)
    const [loadingOlder, setLoadingOlder] = createSignal(false)
    // Earlier replies loaded into long threads, by thread. `base` is the thread's cursor when they loaded; once a new
    // reply moves it, they no longer join up with the latest page and are dropped.
    const [earlier, setEarlier] = createStore<
      Record<string, { base: string; comments: ReviewComment[]; cursor?: string; loading?: boolean }>
    >({})
    const [busyThreads, setBusyThreads] = createStore<Record<string, boolean>>({})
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
    const [quietUpdateOpen, setQuietUpdateOpen] = createSignal(false)
    const [quietMenuBox, setQuietMenuBox] = createSignal({ left: 0, width: QUIET_MENU_WIDTH })
    let quietUpdateButton: HTMLButtonElement | undefined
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
    const [activeFile, setActiveFile] = createSignal<string>()
    const [scrolling, setScrolling] = createSignal(false)
    const [fadeTop, setFadeTop] = createSignal(false)
    const [fadeBottom, setFadeBottom] = createSignal(false)

    let root: HTMLDivElement | undefined
    let scrollEl: HTMLDivElement | undefined
    let scrollTimer: ReturnType<typeof setTimeout> | undefined
    const threadSections = new Map<string, HTMLElement>()
    const isMac = isMacPlatform(ctx.desktop?.os)
    const SubmitKeys = () => <KeyHint keys={submitKeys(isMac)} mac={isMac} />

    const observeRoot = (el: HTMLDivElement) => {
      root = el
      const observer = new ResizeObserver(([entry]) => {
        setWide(entry.contentRect.width >= WIDE_WIDTH)
        setStackedActions(entry.contentRect.width <= STACKED_ACTIONS_WIDTH)
        setNarrow(entry.contentRect.width <= NARROW_WIDTH)
        setToolsInline(entry.contentRect.width > TOOLS_INLINE_WIDTH)
      })
      observer.observe(el)
      onCleanup(() => observer.disconnect())
    }

    // Measures both meta lines at their natural width, so they join only when the author line fits whole; a joined
    // line never wraps inside, so the header is never taller than with two lines. Re-measures when the header's width
    // or content changes (reviewers loading, a button appearing).
    const observeMeta = (stack: HTMLDivElement) => {
      let frame = 0
      const measure = () => {
        frame = 0
        const [branchRow, whoRow] = Array.from(stack.children) as HTMLElement[]
        if (!branchRow || !whoRow || stackedActions()) return setMetaJoined(false)
        stack.setAttribute("data-measure", "")
        const branchWidth = branchRow.scrollWidth
        const branch = branchRow.querySelector<HTMLElement>(".wpr-branch-inline")
        const give = branch ? Math.max(0, branch.scrollWidth - JOIN_BRANCH_MIN) : 0
        const whoWidth = whoRow.scrollWidth
        stack.removeAttribute("data-measure")
        const style = getComputedStyle(stack)
        const room = stack.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        setMetaJoined(whoWidth + JOIN_GAP + branchWidth - give <= room)
      }
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(measure)
      }
      const resize = new ResizeObserver(schedule)
      const mutation = new MutationObserver(schedule)
      resize.observe(stack)
      mutation.observe(stack, { childList: true, subtree: true, characterData: true })
      // A late font changes text widths without resizing a joined line, which doesn't wrap.
      void document.fonts?.ready.then(schedule)
      onCleanup(() => {
        resize.disconnect()
        mutation.disconnect()
        cancelAnimationFrame(frame)
      })
    }
    createEffect(() => {
      if (!narrow()) setReviewersOpen(false)
    })

    const updateScrollEdges = (el?: HTMLDivElement) => {
      const box = el ?? scrollEl
      if (!box) return
      setFadeTop(box.scrollTop > 4)
      setFadeBottom(box.scrollTop + box.clientHeight < box.scrollHeight - 4)
    }

    // Each sub-tab opens where it was left, or at the top. A remembered spot waits until its item is shown and the
    // content can reach it, and is dropped once the user scrolls or switches sub-tabs. Nothing is saved while it waits,
    // so the short, still-loading view can't overwrite it.
    let spots: PrSpot[] = []
    let pendingSpot: PrSpot | undefined
    const anchorsOf = (tab: string) =>
      tab === "threads" ? threadSections : tab === "conversation" ? convoItems : undefined
    const shown = (el: HTMLElement | undefined): el is HTMLElement => !!el?.isConnected && el.checkVisibility()
    const offsetIn = (box: HTMLElement, el: HTMLElement) =>
      el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    const spotIn = (box: HTMLElement, tab: PrTab): PrSpot => {
      const top = box.scrollTop
      let anchor: { id: string; at: number } | undefined
      for (const [id, el] of anchorsOf(tab) ?? []) {
        if (!shown(el)) continue
        const at = offsetIn(box, el)
        if (at <= top && (!anchor || at > anchor.at)) anchor = { id, at }
      }
      return anchor ? { tab, anchor: anchor.id, offset: top - anchor.at, top } : { tab, offset: 0, top }
    }
    const restoreSpot = () => {
      const box = scrollEl
      const spot = pendingSpot
      if (!spot || !box || box.clientHeight === 0) return
      if (spot.tab !== untrack(activeTab)) {
        pendingSpot = undefined
        return
      }
      const el = spot.anchor ? anchorsOf(spot.tab)?.get(spot.anchor) : undefined
      // While the PR loads its items aren't shown yet; once it has loaded, a missing item falls back to the offset.
      if (spot.anchor && !shown(el) && !untrack(pr)) return
      const target = shown(el) ? offsetIn(box, el) + spot.offset : spot.top
      const max = box.scrollHeight - box.clientHeight
      if (max >= target) pendingSpot = undefined
      box.scrollTop = Math.min(target, max)
    }
    // Finding the item at the top measures every thread or comment, so it runs at most once a frame while scrolling.
    let rememberFrame = 0
    const rememberSoon = () => {
      rememberFrame ||= requestAnimationFrame(() => {
        rememberFrame = 0
        rememberView()
      })
    }
    onCleanup(() => cancelAnimationFrame(rememberFrame))
    const rememberView = () => {
      const key = untrack(seenKey)
      const tab = untrack(activeTab)
      const box = scrollEl
      if (!key || pendingSpot?.tab === tab) return
      pendingSpot = undefined
      if (box && box.clientHeight > 0) spots = [...spots.filter((spot) => spot.tab !== tab), spotIn(box, tab)]
      deps.views.set(untrack(memoryKey), { pr: key, tab, spots })
    }
    createEffect(() => {
      void pr()
      void older()
      requestAnimationFrame(restoreSpot)
    })

    const observeScroll = (el: HTMLDivElement) => {
      scrollEl = el
      queueMicrotask(() => updateScrollEdges(el))
      const observer = new ResizeObserver(() => {
        restoreSpot()
        updateScrollEdges(el)
      })
      observer.observe(el)
      const stopRestore = () => (pendingSpot = undefined)
      for (const type of ["wheel", "pointerdown", "keydown", "touchstart"] as const)
        el.addEventListener(type, stopRestore, { passive: true })
      onCleanup(() => {
        observer.disconnect()
        for (const type of ["wheel", "pointerdown", "keydown", "touchstart"] as const)
          el.removeEventListener(type, stopRestore)
      })
    }

    const switchTab = (tab: PrTab) => {
      setActiveTab(tab)
    }

    const onScroll = (event: Event) => {
      const box = event.currentTarget as HTMLDivElement
      rememberSoon()
      updateScrollEdges(box)
      if (activeTab() === "threads") {
        let topFile = groupPaths()[0]
        for (const path of groupPaths()) {
          const section = fileSection(path)
          if (section && section.offsetTop <= box.scrollTop + 24) topFile = path
        }
        if (topFile && topFile !== activeFile()) setActiveFile(topFile)
      }
      setScrolling(true)
      if (scrollTimer) clearTimeout(scrollTimer)
      scrollTimer = setTimeout(() => setScrolling(false), 700)
    }

    onCleanup(() => {
      if (scrollTimer) clearTimeout(scrollTimer)
    })

    // What counts as seen in threads is saved per PR across reloads: comments up to the time you last pressed Mark
    // seen (or first opened the PR), comments you posted yourself, and comments of threads you acted on (reply,
    // resolve, Fix, Ask, Attach, collapse) or comments you expanded or opened on GitHub. Anything else is new, even if
    // it arrived while OpenCode was closed. Conversation comments have their own per-comment read state instead.
    let seen: PrSeen | undefined
    const [fresh, setFresh] = createSignal<ReadonlySet<string>>(new Set())
    const seenKey = () => {
      const value = target()
      return value ? `${value.repo}#${value.number}` : ""
    }
    const watched = (data: Details) =>
      data.threads.filter((thread) => !thread.resolved).flatMap((thread) => thread.comments)
    const freshOf = (data: Details) => {
      const state = seen
      return new Set(
        state
          ? watched(data)
              .filter((comment) => comment.created > state.at && !state.known.includes(comment.url))
              .map((comment) => comment.url)
          : [],
      )
    }
    const cacheOlder = (key: string) => {
      const cached = prCache.get(key)
      if (!cached) return
      cached.older = older()
      cached.olderMore = olderMore()
      cached.olderLoaded = olderLoaded()
    }
    let generation = 0
    // `auto` loads, on opening and polling, may share a read already running; any other load follows an action or a
    // click and waits for a read that starts after it.
    const load = async (options?: { absorbThread?: string; auto?: "open" | "poll" }) => {
      const rpc = deps.rpc()
      const currentTarget = target()
      if (!rpc || !currentTarget) return
      const current = ++generation
      setLoading(true)
      try {
        const next = deps.readPullRequest
          ? await deps.readPullRequest(currentTarget, {
              fresh: !options?.auto,
              lane: options?.auto === "poll" ? "background" : "interactive",
            })
          : ((await rpc.githubPullRequest(currentTarget)) as PullRequestDetails)
        if (current !== generation) return
        if (next.status === "ok" && next.pr) {
          const comments = watched(next.pr)
          // Re-read on every load, so a Mark seen in another panel on the same PR isn't overwritten later.
          if (deps.seenReady()) {
            seen = deps.seenOf(seenKey())
            if (!seen) {
              seen = { at: Math.max(Date.now(), ...comments.map((comment) => comment.created)), known: [] }
              deps.setSeen(seenKey(), seen)
            }
          }
          // Comments the user just posted locally shouldn't light up as "New".
          const posted = (
            options?.absorbThread
              ? (next.pr.threads.find((thread) => thread.id === options.absorbThread)?.comments ?? [])
              : []
          ).map((comment) => comment.url)
          if (posted.length > 0 && seen) {
            seen = { at: seen.at, known: [...new Set([...seen.known, ...posted])].slice(-SEEN_KNOWN_KEPT) }
            deps.setSeen(seenKey(), seen)
          }
          setFresh(freshOf(next.pr))
          const known = prCache.get(seenKey())
          putLru(
            prCache,
            seenKey(),
            {
              data: structuredClone(next.pr),
              older: known?.older ?? [],
              olderMore: known?.olderMore,
              olderLoaded: known?.olderLoaded ?? false,
            },
            PR_CACHE_MAX,
          )
          setPrStore("data", reconcile(next.pr, { key: "id" }))
          setLoadError(undefined)
          deps.onStatus?.(next.pr, next.pr.threads.filter((thread) => threadWaitsForViewer(next.pr!, thread)).length)
          queueMicrotask(() => updateScrollEdges())
        } else {
          setLoadError({
            status: next.status === "ok" ? "error" : next.status,
            message: next.message,
          })
        }
      } catch (cause) {
        if (current === generation) setLoadError({ status: "error", message: String(cause) })
      } finally {
        if (current === generation) setLoading(false)
      }
    }
    createEffect(() => {
      void target()?.number
      void target()?.repo
      const key = seenKey()
      const cached = untrack(() => prCache.get(key))
      const remembered = deps.views.get(memoryKey())
      const same = remembered?.pr === key
      spots = same ? [...remembered.spots] : []
      seen = cached && untrack(deps.seenReady) ? untrack(() => deps.seenOf(key)) : undefined
      setFresh(cached ? freshOf(cached.data) : new Set<string>())
      setOpenRead(reconcile({}))
      setFlashId(undefined)
      setOlder(cached?.older ?? [])
      setOlderMore(cached?.olderMore)
      setOlderLoaded(cached?.olderLoaded ?? false)
      setPrStore("data", cached ? structuredClone(cached.data) : undefined)
      setLoadError(undefined)
      setActiveTab((same && PR_TABS.find((tab) => tab === remembered.tab)) || "threads")
      setUpdateMenuOpen(false)
      setQuietUpdateOpen(false)
      setBlockersOpen(false)
      setShowPassedChecks(false)
      setShownGroups(undefined)
      setFilterEpoch((epoch) => epoch + 1)
      setCollapsedThreads(reconcile({}))
      setEarlier(reconcile({}))
      setExpandedBots(reconcile({}))
      setActiveFile(undefined)
      setReplyingId(undefined)
      setReplyBody("")
      setComposingConvo(false)
      setConvoBody("")
      setEditing(undefined)
      void load({ auto: "open" })
    })
    // After the reset above, so a new PR's spots are in place first.
    createEffect(() => {
      const key = seenKey()
      const tab = activeTab()
      untrack(() => {
        pendingSpot = spots.find((spot) => spot.tab === tab) ?? { tab, offset: 0, top: 0 }
        if (key) deps.views.set(memoryKey(), { pr: key, tab, spots })
        requestAnimationFrame(restoreSpot)
      })
    })

    const closedOrMerged = () => {
      const state = pr()?.state
      return state === "MERGED" || state === "CLOSED"
    }

    // Side panels stay mounted while another tab is in front, so visibility is checked on each tick.
    const onScreen = () => !!root && root.checkVisibility() && !document.hidden && document.hasFocus()
    const pollTimer = setInterval(() => {
      if (onScreen() && !closedOrMerged()) void load({ auto: "poll" })
    }, POLL_MS)
    const tickTimer = setInterval(() => {
      if (onScreen()) setNow(Date.now())
    }, TICK_MS)
    onCleanup(() => {
      clearInterval(pollTimer)
      clearInterval(tickTimer)
    })

    const markSeen = () => {
      const data = pr()
      const latest = data ? Math.max(0, ...watched(data).map((comment) => comment.created)) : 0
      seen = { at: Math.max(seen?.at ?? 0, latest, Date.now()), known: [] }
      deps.setSeen(seenKey(), seen)
      setFresh(new Set<string>())
    }
    const markCommentsSeen = (urls: readonly string[]) => {
      const current = seen
      const marked = urls.filter((url) => fresh().has(url))
      if (!current || marked.length === 0) return
      seen = { at: current.at, known: [...new Set([...current.known, ...marked])].slice(-SEEN_KNOWN_KEPT) }
      deps.setSeen(seenKey(), seen)
      const next = new Set(fresh())
      for (const url of marked) next.delete(url)
      setFresh(next)
    }
    const markThreadsSeen = (threads: readonly ReviewThread[]) =>
      markCommentsSeen(threads.flatMap((thread) => thread.comments.map((comment) => comment.url)))

    type ConvoComment = Details["conversation"][number]
    const conversation = createMemo(() => {
      const latest = pr()?.conversation ?? []
      if (older().length === 0) return latest
      const ids = new Set(latest.map((comment) => comment.id))
      return [...older().filter((comment) => !ids.has(comment.id)), ...latest].sort((a, b) => a.created - b.created)
    })
    const olderCursors = () => (olderLoaded() ? olderMore() : pr()?.conversationMore)
    const loadOlder = async () => {
      const rpc = deps.rpc()
      const currentTarget = target()
      const cursors = olderCursors()
      if (!rpc || !currentTarget || !cursors || loadingOlder()) return
      const key = seenKey()
      setLoadingOlder(true)
      try {
        const result = (await rpc.githubOlderConversation({
          repo: currentTarget.repo,
          number: currentTarget.number,
          cursors,
        })) as OlderConversation
        if (seenKey() !== key) return
        if (result.status !== "ok") {
          ctx.toast.show({ variant: "error", title: ctx.t("pr.actionFailed"), description: result.message ?? "" })
          return
        }
        setOlder((list) => [...(result.conversation ?? []), ...list])
        setOlderMore(result.more)
        setOlderLoaded(true)
        cacheOlder(key)
      } catch (cause) {
        ctx.toast.show({ variant: "error", title: ctx.t("pr.actionFailed"), description: String(cause) })
      } finally {
        setLoadingOlder(false)
      }
    }
    const isOwn = (comment: { author: string }) => !!pr()?.viewer && comment.author === pr()!.viewer
    // Your own comments always count as read; an edit after a comment was marked read makes it unread again.
    const readMap = createMemo(() => new Map(deps.convoReadOf(seenKey()).map((entry) => [entry.id, entry.at] as const)))
    const readState = (comment: ConvoComment): "read" | "unread" | "edited" => {
      if (isOwn(comment)) return "read"
      const at = readMap().get(comment.id)
      if (at === undefined) return "unread"
      if (!comment.edited || comment.edited <= at) return "read"
      // Bots rewrite status comments on every push; only an edit that now reads as a warning brings one back.
      return comment.isBot && !warningKind(comment.body, true) ? "read" : "edited"
    }
    const isUnread = (comment: ConvoComment) => readState(comment) !== "read"
    const unreadComments = createMemo(() => conversation().filter(isUnread))
    createEffect(() => {
      if (!pr() || !deps.convoReady()) return
      const key = seenKey()
      const count = unreadComments().length
      const latest = Math.max(0, ...pr()!.conversation.map((comment) => comment.created))
      // Untracked: reading the shared state here would re-run this whenever any panel writes it.
      untrack(() => {
        deps.setConvoUnread(key, count)
        deps.setConvoLatest(key, latest)
      })
    })
    const unreadWarning = createMemo(() =>
      unreadComments().some((comment) => !!warningKind(comment.body, comment.isBot)),
    )
    // Stamped no earlier than the comment's own times, so a clock behind GitHub's doesn't count it as edited later.
    const readStamp = (comment: ConvoComment) => Math.max(Date.now(), comment.created, comment.edited ?? 0)
    const setRead = (comment: ConvoComment, read: boolean) => {
      if (read) deps.changeConvoRead(seenKey(), { read: [{ id: comment.id, at: readStamp(comment) }] })
      else {
        setOpenRead(comment.id, false)
        deps.changeConvoRead(seenKey(), { unread: [comment.id] })
      }
    }
    const markAllRead = () => {
      const unread = unreadComments()
      if (unread.length === 0) return
      const key = seenKey()
      const before = readMap()
      deps.changeConvoRead(key, { read: unread.map((comment) => ({ id: comment.id, at: readStamp(comment) })) })
      // Undo restores each comment's earlier state: unread, or read as of before it was edited.
      const restore = unread.flatMap((comment) => {
        const at = before.get(comment.id)
        return at === undefined ? [] : [{ id: comment.id, at }]
      })
      ctx.toast.show({
        title: ctx.plural("pr.markedRead", unread.length),
        actions: [
          {
            label: ctx.t("pr.undo"),
            run: () =>
              deps.changeConvoRead(key, {
                unread: unread.filter((comment) => !before.has(comment.id)).map((comment) => comment.id),
                read: restore,
              }),
          },
        ],
      })
    }
    const convoItems = new Map<string, HTMLElement>()
    let flashTimer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => {
      if (flashTimer) clearTimeout(flashTimer)
    })
    const threadEls = new Map<string, HTMLElement>()
    // Steps through items in order, wrapping around; starts from the scroll position when none is current.
    // `anchorOf` locates an item for that, and `reveal` brings the chosen one into view.
    const jumpThrough = (
      ids: readonly string[],
      anchorOf: (id: string) => HTMLElement | undefined,
      reveal: (id: string) => void,
      direction: 1 | -1,
    ) => {
      if (ids.length === 0) return
      const current = ids.indexOf(flashId() ?? "")
      let index: number
      if (current !== -1) index = (current + direction + ids.length) % ids.length
      else {
        const top = scrollEl?.getBoundingClientRect().top ?? 0
        const below = ids.findIndex((id) => (anchorOf(id)?.getBoundingClientRect().top ?? 0) > top + 8)
        index = direction === 1 ? (below === -1 ? 0 : below) : below <= 0 ? ids.length - 1 : below - 1
      }
      const id = ids[index]!
      setFlashId(id)
      if (flashTimer) clearTimeout(flashTimer)
      flashTimer = setTimeout(() => setFlashId(undefined), 1600)
      reveal(id)
    }
    const scrollToItem = (el?: HTMLElement) => el?.scrollIntoView({ block: "start", behavior: "smooth" })
    const jumpUnread = (direction: 1 | -1) =>
      jumpThrough(
        unreadComments().map((comment) => comment.id),
        (id) => convoItems.get(id),
        (id) => scrollToItem(convoItems.get(id)),
        direction,
      )
    const jumpYourTurn = (direction: 1 | -1) => {
      const turns = groupedThreads().flatMap((group) => group.threads.filter(yourTurn))
      jumpThrough(
        turns.map((thread) => thread.id),
        (id) => threadSections.get(id),
        (id) => {
          if (collapsedThreads[id]) setCollapsedThreads(id, false)
          queueMicrotask(() => scrollToItem(threadSections.get(id)))
        },
        direction,
      )
    }
    const onPanelKeyDown = (event: KeyboardEvent) => {
      const tab = activeTab()
      if ((tab !== "conversation" && tab !== "threads") || event.metaKey || event.ctrlKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key !== "j" && key !== "k") return
      const target = event.target as HTMLElement | null
      if (target && (target.closest("input, textarea, select, [contenteditable]") || !root?.contains(target))) return
      event.preventDefault()
      if (tab === "conversation") jumpUnread(key === "j" ? 1 : -1)
      else jumpYourTurn(key === "j" ? 1 : -1)
    }
    document.addEventListener("keydown", onPanelKeyDown)
    onCleanup(() => document.removeEventListener("keydown", onPanelKeyDown))
    // A "current" item left over from the other tab would make J skip ahead.
    createEffect(() => {
      void activeTab()
      setFlashId(undefined)
    })
    // A one-line preview for folded read comments: the first line with text, without Markdown markers.
    const firstLine = (body: string) =>
      (
        body
          .replace(/<!--[\s\S]*?-->/g, "")
          .split("\n")
          .map((line) =>
            line
              .replace(/<[^>]*>/g, "")
              .replace(/^\s*(?:>+|#+|[-*+]|\d+\.)\s*/, "")
              .replace(/[*_`~]/g, "")
              .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
              .trim(),
          )
          .find((line) => line.length > 0 && !/^\[!\w+\]$/.test(line)) ?? ""
      ).slice(0, 200)

    const composer = () => ctx.screen.current()?.composer
    const canAsk = () => !!composer()?.delivery() && !!composer()?.quotable()
    // Attaching only fills the message box, so it doesn't need the session to accept a message right now.
    const canAttach = () => !!composer()?.quotable()

    // The composer queues prompts while the agent is busy, so a double-click would ask the agent to do the work twice.
    let lastSent: { key: string; at: number } | undefined
    const sendQuote = (
      currentPr: Details,
      text: string,
      comment: string,
      icon: IconName = "comment",
      subject?: string,
    ) => {
      const box = composer()
      if (!box) return
      const key = `${currentPr.repo}#${currentPr.number}\n${comment}\n${text}`
      const now = Date.now()
      if (lastSent && lastSent.key === key && now - lastSent.at < 1500) return
      lastSent = { key, at: now }
      // Leaves full width so the conversation is visible when the agent replies.
      deps.exitFullWidth?.(props.sessionID)
      const commentID = `${ctx.id}:pr-${currentPr.number}-${Date.now()}`
      box.attach({
        type: "quote",
        commentID,
        text,
        comment,
        source: {
          label: `#${currentPr.number}`,
          icon,
          subject: subject ?? `pull request ${currentPr.repo}#${currentPr.number}`,
        },
      })
      box.send(commentID)
    }

    // Quotes a thread or comment into the message box without a prompt or sending, so the user writes their own.
    const attachQuote = (currentPr: Details, text: string, target: string) => {
      const box = composer()
      if (!box) return
      deps.exitFullWidth?.(props.sessionID)
      box.attach({
        type: "quote",
        commentID: `${ctx.id}:pr-${currentPr.number}-${Date.now()}`,
        text,
        comment: "",
        source: {
          label: `#${currentPr.number}`,
          icon: "comment",
          subject: `pull request ${currentPr.repo}#${currentPr.number}`,
        },
      })
      box.focus()
      ctx.toast.show({ title: ctx.t("pr.attached", { target }) })
    }
    const prHeader = (currentPr: Details) =>
      `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})`
    const attachThread = (currentPr: Details, thread: ReviewThread) => {
      markThreadsSeen([thread])
      attachQuote(
        currentPr,
        `${prHeader(currentPr)}\n\n---\n\n${threadText(thread)}`,
        `${thread.path.split("/").pop()}${thread.line ? `:${thread.line}` : ""}`,
      )
    }
    const attachConversation = (currentPr: Details, comment: PrConversationComment) => {
      const label = comment.role ? ` (${comment.role})` : ""
      attachQuote(
        currentPr,
        `${prHeader(currentPr)}\n\n@${comment.author}${label} (${comment.url}):\n${comment.body.trim()}`,
        `@${comment.author}`,
      )
    }

    // A prompt that ends in a push, naming the branch as checked out: a fork's PR is checked out under its owner's
    // prefix, and that branch tracks the fork's branch under another name, which a plain `git push` refuses.
    const pushPrompt = (currentPr: Details, key: PromptKey, vars: PromptVars = {}) => {
      const current = deps.branchOf(props.directory)
      const branch = current && current === currentPr.localBranch ? current : currentPr.branch
      const text = deps.prompt(key, { ...vars, branch })
      const tracking = deps.gitStateOf(props.directory)?.tracking
      if (!tracking || current !== branch) return text
      const split = tracking.indexOf(":")
      const head = tracking.slice(split + 1)
      if (head === branch) return text
      return `${text}\n\n${ctx.t("pr.forkPushNote", { branch, head, repo: tracking.slice(0, split) })}`
    }

    const ask = (currentPr: Details, threads: readonly ReviewThread[], mode: "assess" | "fix" = "assess") => {
      if (threads.length === 0) return
      markThreadsSeen(threads)
      sendQuote(
        currentPr,
        [
          `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})`,
          ...threads.map((thread) =>
            mode === "fix" ? `${threadText(thread)}\n\n${handles(currentPr, thread)}` : threadText(thread),
          ),
        ].join("\n\n---\n\n"),
        mode === "fix" ? pushPrompt(currentPr, "pr.fixPrompt") : deps.prompt("pr.askPrompt"),
      )
    }

    const askConversation = (currentPr: Details, comment: PrConversationComment, mode: "assess" | "fix") => {
      const header = `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})`
      const label = comment.role ? ` (${comment.role})` : ""
      sendQuote(
        currentPr,
        `${header}\n\n@${comment.author}${label} (${comment.url}):\n${comment.body.trim()}`,
        mode === "fix" ? pushPrompt(currentPr, "pr.fixPrompt") : deps.prompt("pr.askPrompt"),
        mode === "fix" ? "edit" : "comment",
      )
    }

    const fixCi = (currentPr: Details, failing: readonly PrCheck[]) => {
      if (failing.length === 0) return
      const list = failing.map((check) => `- ${check.name}${check.url ? ` (${check.url})` : ""}`).join("\n")
      sendQuote(
        currentPr,
        `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})\n\nFailing CI checks:\n${list}`,
        pushPrompt(currentPr, "pr.fixCiPrompt", { count: failing.length }),
        "edit",
      )
    }

    const fixConflicts = (currentPr: Details) => {
      sendQuote(
        currentPr,
        `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})\n\nMergeable state: CONFLICTING`,
        pushPrompt(currentPr, "pr.updateBasePrompt", { base: currentPr.base }),
        "edit",
      )
    }

    const mergeBase = (currentPr: Details) => {
      sendQuote(
        currentPr,
        `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})\n\nMerge state: ${currentPr.mergeState || "UNKNOWN"}${currentPr.behindBy ? `, ${currentPr.behindBy} commits behind ${currentPr.base}` : ""}`,
        pushPrompt(currentPr, "pr.updateBasePrompt", { base: currentPr.base }),
        "edit",
      )
    }

    const copyBranch = async (branchName: string) => {
      try {
        await ctx.system.copy(branchName)
        setCopiedBranch(true)
        setTimeout(() => setCopiedBranch(false), 1500)
      } catch {}
    }

    const copyPathValue = async (key: string, value: string) => {
      try {
        await ctx.system.copy(value)
        setCopiedPath(key)
        setTimeout(() => {
          if (copiedPath() === key) setCopiedPath(undefined)
        }, 1500)
      } catch {}
    }

    // Records when a GitHub action started, and the folder's state then; the returned function reports its failure
    // with Fix in new session.
    const failure = (
      title: string,
      currentPr: Details,
      intent: Pick<FailureReport, "action" | "source" | "command" | "details">,
    ) => {
      const started = { directory: props.directory, at: Date.now(), state: deps.snapshot(props.directory) }
      return (output: string) =>
        ctx.toast.show({
          variant: "error",
          title,
          description: output,
          actions: [
            {
              label: ctx.t("git.fixInSession"),
              run: () =>
                deps.fixFailure({
                  ...started,
                  ...intent,
                  pr: {
                    repo: currentPr.repo,
                    number: currentPr.number,
                    title: currentPr.title,
                    url: currentPr.url,
                    branch: currentPr.branch,
                    base: currentPr.base,
                    headSha: currentPr.headSha,
                  },
                  output,
                }),
            },
          ],
        })
    }
    const prName = (currentPr: Details) => `pull request ${currentPr.repo}#${currentPr.number}`
    const threadPlace = (thread: ReviewThread) => `${thread.path}:${thread.line}${thread.outdated ? " (outdated)" : ""}`
    const threadStart = (thread: ReviewThread) => {
      const first = thread.comments[0]
      return first ? `@${first.author} (${first.url}):\n${first.body.trim()}` : ""
    }

    const toggleResolve = async (thread: ReviewThread) => {
      const rpc = deps.rpc()
      const currentPr = pr()
      if (!rpc || !currentPr || busyThreads[thread.id]) return
      markThreadsSeen([thread])
      setBusyThreads(thread.id, true)
      const verb = thread.resolved ? "unresolve" : "resolve"
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `${verb} the review thread at ${threadPlace(thread)} in ${prName(currentPr)}`,
        source: `Loom's pull request panel: ${thread.resolved ? "Unresolve" : "Resolve"}`,
        command: `gh api graphql (${verb}ReviewThread mutation, threadId ${thread.id})`,
        details: [{ label: "Thread's first comment", text: threadStart(thread) }],
      })
      try {
        const result = (await rpc.githubResolveThread({
          threadId: thread.id,
          resolved: !thread.resolved,
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        await load()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setBusyThreads(thread.id, false)
      }
    }

    const submitReply = async (currentPr: Details, thread: ReviewThread, resolveAfter = false) => {
      const rpc = deps.rpc()
      const body = replyBody().trim()
      if (!rpc || !body || !thread.replyTo || busyThreads[thread.id] || polishingReply()) return
      setBusyThreads(thread.id, true)
      setReplySending(resolveAfter ? "resolve" : "post")
      const thenResolve = resolveAfter && !thread.resolved
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `post the reply below on the review thread at ${threadPlace(thread)} in ${prName(currentPr)}${thenResolve ? ", then resolve the thread" : ""}`,
        source: `Loom's pull request panel: ${thenResolve ? "Reply and resolve" : "Reply"}`,
        command: `gh api repos/${currentPr.repo}/pulls/${currentPr.number}/comments/${thread.replyTo}/replies -f body=<reply>`,
        details: [
          { label: "Thread's first comment", text: threadStart(thread) },
          { label: "My reply", text: body },
        ],
      })
      try {
        const result = (await rpc.githubReplyThread({
          repo: currentPr.repo,
          number: currentPr.number,
          replyTo: thread.replyTo,
          body,
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        if (thenResolve) {
          const resolved = (await rpc.githubResolveThread({ threadId: thread.id, resolved: true })) as GitResult
          if (!resolved.ok) {
            failure(ctx.t("pr.actionFailed"), currentPr, {
              action: `resolve the review thread at ${threadPlace(thread)} in ${prName(currentPr)}`,
              source: "Loom's pull request panel: Reply and resolve",
              command: `gh api graphql (resolveReviewThread mutation, threadId ${thread.id})`,
              details: [
                { label: "Already done", text: "my reply below was posted; only resolving the thread failed" },
                { label: "My reply", text: body },
              ],
            })(resolved.output)
          }
        }
        // The reply box may have moved to another thread while this one was posting; that draft stays.
        if (replyingId() === thread.id) {
          setReplyingId(undefined)
          setReplyBody("")
        }
        await load({ absorbThread: thread.id })
      } catch (cause) {
        fail(String(cause))
      } finally {
        setBusyThreads(thread.id, false)
        setReplySending(undefined)
      }
    }

    type ThreadComment = ReviewThread["comments"][number]
    const commitSuggestion = async (
      currentPr: Details,
      thread: ReviewThread,
      comment: ThreadComment,
      target: { start: number; lines: string[] },
      replacement: string[],
    ) => {
      const rpc = deps.rpc()
      if (!rpc) return
      // GitHub credits the reviewer the same way when you commit a suggestion there.
      const coAuthor =
        comment.authorId && !comment.isBot && comment.author !== currentPr.viewer
          ? `\n\nCo-authored-by: ${comment.author} <${comment.authorId}+${comment.author}@users.noreply.github.com>`
          : ""
      const fail = (output: string) =>
        ctx.toast.show({
          variant: "error",
          title: ctx.t("pr.suggestionFailed"),
          description: output,
          actions: [{ label: ctx.t("pr.fixWithAgent"), run: () => ask(currentPr, [thread], "fix") }],
        })
      try {
        const result = (await rpc.githubCommitSuggestion({
          repo: currentPr.repo,
          branch: currentPr.branch,
          path: thread.path,
          startLine: target.start,
          endLine: target.start + target.lines.length - 1,
          original: target.lines,
          replacement,
          message: `Apply suggestion from @${comment.author}${coAuthor}`,
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        markThreadsSeen([thread])
        ctx.toast.show({ title: ctx.t("pr.suggestionCommitted") })
        await load()
      } catch (cause) {
        fail(String(cause))
      }
    }
    // Committing on GitHub needs the lines the suggestion replaces to still be where the thread is, push access, and
    // a branch in this repository; anything else goes through Fix, whose prompt spells the suggestion out as a diff.
    const suggestionContext = (currentPr: Details, thread: ReviewThread, comment: ThreadComment) => {
      if (!suggestionsOf(comment.body).length) return undefined
      const target = suggestionTarget(thread)
      const committable =
        target?.atHead && !currentPr.fork && currentPr.merge?.canMerge && !comment.pending && !closedOrMerged()
      return {
        path: thread.path,
        ...(target ? { target: { start: target.start, lines: target.lines } } : {}),
        ...(committable
          ? { commit: (replacement: string[]) => commitSuggestion(currentPr, thread, comment, target, replacement) }
          : {}),
      }
    }

    const toggleTask = async (comment: { id: string; body: string }, index: number, checked: boolean) => {
      const rpc = deps.rpc()
      if (!rpc) return false
      const fail = (output: string) =>
        ctx.toast.show({ variant: "error", title: ctx.t("pr.taskFailed"), description: output })
      try {
        const result = (await rpc.githubSetCommentTask({
          id: comment.id,
          index,
          checked,
          expected: comment.body,
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return false
        }
        await load()
        return true
      } catch (cause) {
        fail(String(cause))
        return false
      }
    }

    type EditableComment = {
      id: string
      author: string
      body: string
      url: string
      canEdit?: boolean
      canDelete?: boolean
    }
    // GitHub also lets maintainers edit and delete other people's comments; the panel offers it only on your own.
    const canEditComment = (comment: EditableComment) => !!comment.canEdit && isOwn(comment)
    const canDeleteComment = (comment: EditableComment) => !!comment.canDelete && isOwn(comment)
    // Polls refresh only the newest conversation page and each thread's latest replies, so a saved edit or deletion
    // is applied to older pages and earlier replies here.
    const patchLoaded = (id: string, body?: string) => {
      const replace = <T extends { id: string; body: string }>(list: readonly T[]) =>
        list.flatMap((comment) => (comment.id !== id ? [comment] : body === undefined ? [] : [{ ...comment, body }]))
      if (older().some((comment) => comment.id === id)) {
        setOlder(replace(older()))
        cacheOlder(seenKey())
      }
      for (const [threadId, loaded] of Object.entries(earlier)) {
        if (loaded?.comments.some((comment) => comment.id === id))
          setEarlier(threadId, "comments", replace(loaded.comments))
      }
    }
    const startEdit = async (comment: EditableComment) => {
      const open = editing()
      if (open && open.id !== comment.id && !savingEdit() && editBody().trimEnd() !== open.original.trimEnd()) {
        const discard = await ctx.dialogs.confirm({
          title: ctx.t("pr.discardEditTitle"),
          description: ctx.t("pr.discardEditDescription"),
          confirm: ctx.t("pr.discardEdit"),
          danger: true,
        })
        if (!discard || editing()?.id !== open.id) return
      }
      // Unfolded, so a folded comment stays open to show the result once editing ends.
      setOpenRead(comment.id, true)
      setEditing({ id: comment.id, original: comment.body })
      setEditBody(comment.body)
    }
    const saveEdit = async (currentPr: Details, comment: EditableComment) => {
      const rpc = deps.rpc()
      const edit = editing()
      // Leading spaces stay: they can start indented code.
      const body = editBody().trimEnd()
      if (!rpc || edit?.id !== comment.id || !body.trim() || savingEdit() || polishingEdit()) return
      if (body === edit.original.trimEnd()) {
        setEditing(undefined)
        return
      }
      setSavingEdit(true)
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `replace the text of my comment ${comment.url} in ${prName(currentPr)} with the new text below`,
        source: "Loom's pull request panel: Edit comment",
        command: `gh api graphql (comment update mutation, id ${comment.id})`,
        details: [
          { label: "Comment before", text: edit.original },
          { label: "New text", text: body },
        ],
      })
      try {
        const result = (await rpc.githubEditComment({ id: comment.id, body, expected: edit.original })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        if (editing()?.id === comment.id) setEditing(undefined)
        patchLoaded(comment.id, body)
        await load()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setSavingEdit(false)
      }
    }
    const removeComment = async (currentPr: Details, comment: EditableComment) => {
      const rpc = deps.rpc()
      if (!rpc || deletingId()) return
      const ok = await ctx.dialogs.confirm({
        title: ctx.t("pr.deleteCommentTitle"),
        description: ctx.t("pr.deleteCommentDescription"),
        confirm: ctx.t("pr.deleteComment"),
        danger: true,
      })
      if (!ok || deletingId()) return
      setDeletingId(comment.id)
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `delete my comment ${comment.url} in ${prName(currentPr)}`,
        source: "Loom's pull request panel: Delete comment",
        command: `gh api graphql (comment delete mutation, id ${comment.id})`,
        details: [{ label: "Comment", text: comment.body }],
      })
      try {
        const result = (await rpc.githubDeleteComment({ id: comment.id })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        if (editing()?.id === comment.id) setEditing(undefined)
        patchLoaded(comment.id)
        await load()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setDeletingId(undefined)
      }
    }
    const CommentTools = (props: { pr: Details; comment: EditableComment }) => (
      <Show
        when={editing()?.id !== props.comment.id && (canEditComment(props.comment) || canDeleteComment(props.comment))}
      >
        <span class="wpr-comment-tools">
          <Show when={canEditComment(props.comment)}>
            <ui.Tooltip value={ctx.t("pr.editComment")}>
              <ui.IconButton
                icon="pencil-line"
                size="small"
                variant="ghost-muted"
                label={ctx.t("pr.editComment")}
                onClick={() => void startEdit(props.comment)}
              />
            </ui.Tooltip>
          </Show>
          <Show when={canDeleteComment(props.comment)}>
            <ui.Tooltip value={ctx.t("pr.deleteComment")}>
              <ui.IconButton
                icon="trash"
                size="small"
                variant="ghost-muted"
                label={ctx.t("pr.deleteComment")}
                disabled={deletingId() === props.comment.id}
                onClick={() => void removeComment(props.pr, props.comment)}
              />
            </ui.Tooltip>
          </Show>
        </span>
      </Show>
    )
    const CommentEditor = (props: { pr: Details; comment: EditableComment }) => (
      <div class="wpr-reply-box wpr-edit-box">
        <deps.PolishField
          target={`edit:${props.comment.id}`}
          value={editBody()}
          disabled={savingEdit()}
          onBusyChange={setPolishingEdit}
        >
          <textarea
            ref={(el) =>
              queueMicrotask(() => {
                // Opens tall enough for the whole comment, up to the box's maximum height.
                el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
                el.focus()
                el.setSelectionRange(el.value.length, el.value.length)
              })
            }
            class="wpr-reply-input"
            value={editBody()}
            disabled={savingEdit()}
            onInput={(event) => setEditBody(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                setEditing(undefined)
              } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault()
                void saveEdit(props.pr, props.comment)
              }
            }}
          />
        </deps.PolishField>
        <div class="wpr-reply-foot">
          <span class="wpr-spacer" />
          <button type="button" class="wpr-reply-ghost" disabled={savingEdit()} onClick={() => setEditing(undefined)}>
            {ctx.t("pr.cancel")}
          </button>
          <button
            type="button"
            class="wpr-reply-btn wpr-reply-primary"
            disabled={savingEdit() || polishingEdit() || !editBody().trim()}
            aria-busy={savingEdit()}
            onClick={() => void saveEdit(props.pr, props.comment)}
          >
            {ctx.t("pr.saveComment")}
            <SubmitKeys />
          </button>
        </div>
      </div>
    )

    const submitPrComment = async (currentPr: Details) => {
      const rpc = deps.rpc()
      const body = convoBody().trim()
      if (!rpc || !body || postingConvo() || polishingConvo()) return
      setPostingConvo(true)
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `post the comment below on the conversation of ${prName(currentPr)}`,
        source: "Loom's pull request panel: Comment",
        command: `gh api repos/${currentPr.repo}/issues/${currentPr.number}/comments -f body=<comment>`,
        details: [{ label: "My comment", text: body }],
      })
      try {
        const result = (await rpc.githubCommentPullRequest({
          repo: currentPr.repo,
          number: currentPr.number,
          body,
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        setComposingConvo(false)
        setConvoBody("")
        await load()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setPostingConvo(false)
      }
    }

    // Shown only when GitHub would accept it: someone else's open, non-draft PR. A server from before these fields
    // existed leaves viewerIsAuthor unset, which keeps the button hidden.
    const canApprove = (currentPr: Details) =>
      currentPr.viewerIsAuthor === false && !currentPr.draft && currentPr.state === "OPEN"
    const approved = (currentPr: Details) => currentPr.viewerReview === "APPROVED"
    const approve = async (currentPr: Details) => {
      const rpc = deps.rpc()
      if (!rpc || approving()) return
      const ok = await ctx.dialogs.confirm({
        title: ctx.t("pr.approveTitle", { number: currentPr.number }),
        description: ctx.t("pr.approveDescription"),
        confirm: ctx.t("pr.approve"),
      })
      if (!ok) return
      setApproving(true)
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `approve ${prName(currentPr)}, with no review comment`,
        source: "Loom's pull request panel: Approve",
        command: `gh pr review ${currentPr.number} --approve --repo ${currentPr.repo}`,
        details: [{ label: "My review before", text: currentPr.viewerReview || "none" }],
      })
      try {
        const result = (await rpc.githubApprovePullRequest({
          repo: currentPr.repo,
          number: currentPr.number,
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        ctx.toast.show({ variant: "success", title: ctx.t("pr.approvedToast", { number: currentPr.number }) })
        await load()
        deps.onReviewed?.()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setApproving(false)
      }
    }

    // Undefined hides Merge (draft, closed, no permission); `reason` shows it disabled with that tooltip.
    const mergeState = (currentPr: Details): { reason?: string } | undefined => {
      const merge = currentPr.merge
      if (!merge?.canMerge || merge.methods.length === 0 || currentPr.draft || currentPr.state !== "OPEN")
        return undefined
      if (merge.queue) return { reason: ctx.t("pr.mergeQueue") }
      if (currentPr.mergeable === "CONFLICTING" || currentPr.mergeState === "DIRTY")
        return { reason: ctx.t("pr.mergeConflicts") }
      if (currentPr.mergeState === "BEHIND") return { reason: ctx.t("pr.mergeBehind") }
      if (currentPr.mergeState === "BLOCKED") return { reason: ctx.t("pr.mergeBlocked") }
      if (currentPr.mergeable !== "MERGEABLE" || !["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(currentPr.mergeState))
        return { reason: ctx.t("pr.mergeChecking") }
      if (!currentPr.headSha) return { reason: ctx.t("pr.mergeChecking") }
      return {}
    }
    const [merging, setMerging] = createSignal(false)
    const mergeLabel = (method: MergeMethod) =>
      ctx.t(method === "squash" ? "pr.squashMerge" : method === "rebase" ? "pr.rebaseMerge" : "pr.mergeCommit")
    // Renders a translated string with one interpolated value, such as a branch name, set in code style.
    const withCode = (key: string, name: string, value: string) => {
      const marker = "\u0000"
      const [before, after = ""] = ctx.t(key, { [name]: marker }).split(marker)
      return (
        <>
          {before}
          <code class="wpr-merge-code">{value}</code>
          {after}
        </>
      )
    }
    const mergeHint = (method: MergeMethod) =>
      ctx.t(
        method === "squash" ? "pr.squashMergeHint" : method === "rebase" ? "pr.rebaseMergeHint" : "pr.mergeCommitHint",
      )
    const mergePr = (currentPr: Details) => {
      const merge = currentPr.merge
      if (!merge) return
      const remembered = deps.mergeMethodOf(currentPr.repo)
      const fallback = merge.methods.find((method) => method === merge.defaultMethod) ?? merge.methods[0]
      const [method, setMethod] = createSignal<MergeMethod>(
        remembered && merge.methods.includes(remembered) ? remembered : fallback,
      )
      const [title, setTitle] = createSignal(`${currentPr.title} (#${currentPr.number})`)
      // When the repo deletes merged branches itself, Loom leaves it to GitHub instead of racing it.
      const [deleteBranch, setDeleteBranch] = createSignal(false)
      const [methodsOpen, setMethodsOpen] = createSignal(false)
      let mergeCaret: HTMLButtonElement | undefined
      ctx.dialogs.open((handle) => {
        const submit = async () => {
          const rpc = deps.rpc()
          if (!rpc || merging()) return
          setMerging(true)
          const deleting = deleteBranch() && !merge.deleteBranch && !currentPr.fork
          const fail = failure(ctx.t("pr.mergeFailed"), currentPr, {
            action: `merge ${prName(currentPr)} into ${currentPr.base} using ${method() === "squash" ? "squash and merge" : method() === "rebase" ? "rebase and merge" : "a merge commit"}, only if its head is still ${currentPr.headSha}${deleting ? `, then delete the ${currentPr.branch} branch on GitHub` : ""}`,
            source: "Loom's pull request panel: Merge",
            command: `gh api -X PUT repos/${currentPr.repo}/pulls/${currentPr.number}/merge -f merge_method=${method()} -f sha=${currentPr.headSha}${method() !== "rebase" && title().trim() ? " -f commit_title=<title below>" : ""} (merge-async when GitHub requires it)`,
            details: [
              ...(method() !== "rebase" && title().trim() ? [{ label: "Commit title", text: title().trim() }] : []),
              {
                label: "Merge state GitHub reported",
                text: `${currentPr.mergeState || "unknown"}, mergeable ${currentPr.mergeable || "unknown"}, checks ${currentPr.checks || "unknown"}, review ${currentPr.review || "none"}`,
              },
            ],
          })
          try {
            const result = (await rpc.githubMergePullRequest({
              repo: currentPr.repo,
              number: currentPr.number,
              sha: currentPr.headSha,
              method: method(),
              ...(method() !== "rebase" && title().trim() ? { title: title() } : {}),
              ...(deleting ? { deleteBranch: true, branch: currentPr.branch } : {}),
            })) as GitResult
            if (!result.ok) {
              fail(result.output)
              return
            }
            deps.setMergeMethod(currentPr.repo, method())
            handle.close()
            ctx.toast.show({
              variant: "success",
              title: ctx.t("pr.mergedToast", { number: currentPr.number }),
              ...(result.output ? { description: result.output } : {}),
            })
            await load()
          } catch (cause) {
            fail(String(cause))
          } finally {
            setMerging(false)
          }
        }
        return (
          <ui.Dialog
            title={ctx.t("pr.mergeTitle", { number: currentPr.number })}
            footer={
              <>
                <ui.Button variant="ghost" onClick={handle.close}>
                  {ctx.t("pr.cancel")}
                </ui.Button>
                {/* Closes when focus leaves the button group, so a click anywhere else dismisses the menu. */}
                <div
                  class="wpr-merge-split"
                  onFocusOut={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setMethodsOpen(false)
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" || !methodsOpen()) return
                    event.stopPropagation()
                    setMethodsOpen(false)
                  }}
                >
                  {/* Takes focus from the dialog's own autofocus, which would otherwise land on the commit title. */}
                  <button
                    ref={(el) => requestAnimationFrame(() => el.focus({ preventScroll: true }))}
                    type="button"
                    class="wpr-merge-main"
                    disabled={merging()}
                    aria-busy={merging()}
                    onClick={() => void submit()}
                  >
                    {merging() ? ctx.t("pr.merging") : mergeLabel(method())}
                  </button>
                  <Show when={merge.methods.length > 1}>
                    <button
                      ref={mergeCaret}
                      type="button"
                      class="wpr-merge-caret"
                      disabled={merging()}
                      aria-label={ctx.t("pr.mergeMethod")}
                      aria-haspopup="menu"
                      aria-expanded={methodsOpen()}
                      onClick={() => setMethodsOpen((open) => !open)}
                    >
                      <ui.Icon name="chevron-down" size="small" />
                    </button>
                    <Show when={methodsOpen()}>
                      <div class="wpr-menu wpr-merge-menu" role="menu" aria-label={ctx.t("pr.mergeMethod")}>
                        <For each={merge.methods}>
                          {(value) => (
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={method() === value}
                              class="wpr-merge-option"
                              onClick={(event) => {
                                setMethod(value)
                                setMethodsOpen(false)
                                if (event.detail === 0) mergeCaret?.focus({ preventScroll: true })
                              }}
                            >
                              <span class="wpr-merge-option-check">
                                <Show when={method() === value}>
                                  <ui.Icon name="check-small" size="small" />
                                </Show>
                              </span>
                              <span class="wpr-merge-option-text">
                                <span class="wpr-merge-option-label">{mergeLabel(value)}</span>
                                <span class="wpr-merge-option-hint">{mergeHint(value)}</span>
                              </span>
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                  </Show>
                </div>
              </>
            }
          >
            <div class="wpr-review-editor">
              <p class="wpr-review-note">{withCode("pr.mergeDescription", "base", currentPr.base)}</p>
              <Show when={method() !== "rebase"}>
                <label class="wpr-merge-field">
                  <span class="wpr-merge-field-label">{ctx.t("pr.mergeCommitTitle")}</span>
                  {/* A textarea so a long title wraps instead of hiding the PR number; Enter still submits. */}
                  <textarea
                    class="wpr-merge-title"
                    rows={1}
                    spellcheck={false}
                    value={title()}
                    onInput={(event) => setTitle(event.currentTarget.value.replace(/\s*\n\s*/g, " "))}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || event.isComposing) return
                      event.preventDefault()
                      void submit()
                    }}
                  />
                </label>
              </Show>
              <Show when={!currentPr.fork}>
                <Show
                  when={!merge.deleteBranch}
                  fallback={
                    <p class="wpr-merge-auto-delete">
                      <ui.Icon name="check-small" size="small" />
                      <span>{withCode("pr.mergeAutoDeleteBranch", "branch", currentPr.branch)}</span>
                    </p>
                  }
                >
                  <label class="wpr-merge-delete">
                    <input
                      type="checkbox"
                      checked={deleteBranch()}
                      onChange={(event) => setDeleteBranch(event.currentTarget.checked)}
                    />
                    <span>{withCode("pr.mergeDeleteBranch", "branch", currentPr.branch)}</span>
                  </label>
                </Show>
              </Show>
            </div>
          </ui.Dialog>
        )
      })
    }

    // GitHub needs a summary to request changes, so this asks for one before submitting.
    const requestChangesOn = (currentPr: Details) => {
      const [polishing, setPolishing] = createSignal(false)
      const [text, setText] = createSignal("")
      ctx.dialogs.open((handle) => {
        const submit = async () => {
          const rpc = deps.rpc()
          if (!rpc || !text().trim() || requestingChanges() || polishing()) return
          setRequestingChanges(true)
          const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
            action: `request changes on ${prName(currentPr)}, with the review summary below`,
            source: "Loom's pull request panel: Request changes",
            command: `gh pr review ${currentPr.number} --request-changes --body <summary> --repo ${currentPr.repo}`,
            details: [
              { label: "My review before", text: currentPr.viewerReview || "none" },
              { label: "Review summary", text: text() },
            ],
          })
          try {
            const result = (await rpc.githubRequestChanges({
              repo: currentPr.repo,
              number: currentPr.number,
              body: text(),
            })) as GitResult
            if (!result.ok) {
              fail(result.output)
              return
            }
            handle.close()
            ctx.toast.show({
              variant: "success",
              title: ctx.t("pr.requestedChangesToast", { number: currentPr.number }),
            })
            await load()
            deps.onReviewed?.()
          } catch (cause) {
            fail(String(cause))
          } finally {
            setRequestingChanges(false)
          }
        }
        return (
          <ui.Dialog
            title={ctx.t("pr.requestChangesTitle", { number: currentPr.number })}
            footer={
              <>
                <ui.Button variant="ghost" onClick={handle.close}>
                  {ctx.t("pr.cancel")}
                </ui.Button>
                <ui.Button
                  variant="submit"
                  disabled={!text().trim() || requestingChanges() || polishing()}
                  onClick={() => void submit()}
                >
                  {ctx.t(requestingChanges() ? "pr.requestingChanges" : "pr.requestChanges")}
                  <SubmitKeys />
                </ui.Button>
              </>
            }
          >
            <div class="wpr-review-editor">
              <p class="wpr-review-note">{ctx.t("pr.requestChangesDescription")}</p>
              <deps.PolishField
                target={`${currentPr.repo}#${currentPr.number}`}
                value={text()}
                disabled={requestingChanges()}
                onBusyChange={setPolishing}
              >
                <textarea
                  class="wpr-review-input"
                  rows={5}
                  autofocus
                  aria-label={ctx.t("pr.requestChanges")}
                  placeholder={ctx.t("pr.requestChangesPlaceholder")}
                  value={text()}
                  onInput={(event) => setText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault()
                      void submit()
                    }
                  }}
                />
              </deps.PolishField>
            </div>
          </ui.Dialog>
        )
      })
    }

    const markReady = async (currentPr: Details) => {
      const rpc = deps.rpc()
      if (!rpc || !currentPr.id || markingReady()) return
      const ok = await ctx.dialogs.confirm({
        title: ctx.t("pr.markReadyTitle", { number: currentPr.number }),
        description: ctx.t("pr.markReadyDescription"),
        confirm: ctx.t("pr.markReady"),
      })
      if (!ok) return
      setMarkingReady(true)
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `mark draft ${prName(currentPr)} ready for review`,
        source: "Loom's pull request panel: Ready for review",
        command: `gh api graphql (markPullRequestReadyForReview mutation, id ${currentPr.id})`,
      })
      try {
        const result = (await rpc.githubMarkReady({ prId: currentPr.id })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        await load()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setMarkingReady(false)
      }
    }

    // Hidden rather than disabled when GitHub wouldn't allow it, so merged PRs and read-only viewers see nothing.
    const stateAction = (currentPr: Details): "close" | "reopen" | undefined =>
      currentPr.state === "OPEN" && currentPr.canClose
        ? "close"
        : currentPr.state === "CLOSED" && currentPr.canReopen
          ? "reopen"
          : undefined

    const setPrState = async (currentPr: Details, state: "closed" | "open", comment = "") => {
      const rpc = deps.rpc()
      if (!rpc || changingState()) return false
      setChangingState(true)
      const closing = state === "closed"
      const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
        action: `${closing ? "close" : "reopen"} ${prName(currentPr)}${comment.trim() ? ", posting the comment below first" : ""}`,
        source: `Loom's pull request panel: ${closing ? "Close" : "Reopen"} pull request`,
        command: `gh pr ${closing ? "close" : "reopen"} ${currentPr.number} --repo ${currentPr.repo}${comment.trim() ? " --comment <comment>" : ""}`,
        details: comment.trim() ? [{ label: "Comment", text: comment.trim() }] : [],
      })
      try {
        const result = (await rpc.githubSetPullRequestState({
          repo: currentPr.repo,
          number: currentPr.number,
          state,
          ...(comment.trim() ? { comment } : {}),
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return false
        }
        ctx.toast.show({
          variant: "success",
          title: ctx.t(closing ? "pr.closedToast" : "pr.reopenedToast", { number: currentPr.number }),
        })
        await load()
        if (!closing) deps.onReopened?.()
        return true
      } catch (cause) {
        fail(String(cause))
        return false
      } finally {
        setChangingState(false)
      }
    }

    const reopenPr = (currentPr: Details) => setPrState(currentPr, "open")

    const closePr = (currentPr: Details) => {
      const [polishing, setPolishing] = createSignal(false)
      const [text, setText] = createSignal("")
      ctx.dialogs.open((handle) => {
        const submit = async () => {
          if (polishing()) return
          if (await setPrState(currentPr, "closed", text())) handle.close()
        }
        return (
          <ui.Dialog
            title={ctx.t("pr.closeTitle", { number: currentPr.number })}
            footer={
              <>
                <ui.Button variant="ghost" onClick={handle.close}>
                  {ctx.t("pr.cancel")}
                </ui.Button>
                <ui.Button variant="submit" disabled={changingState() || polishing()} onClick={() => void submit()}>
                  {ctx.t(changingState() ? "pr.closing" : "pr.close")}
                  <SubmitKeys />
                </ui.Button>
              </>
            }
          >
            <div class="wpr-review-editor">
              <p class="wpr-review-note">{ctx.t("pr.closeDescription")}</p>
              <deps.PolishField
                target={`${currentPr.repo}#${currentPr.number}`}
                value={text()}
                disabled={changingState()}
                onBusyChange={setPolishing}
              >
                <textarea
                  class="wpr-review-input"
                  rows={4}
                  autofocus
                  aria-label={ctx.t("pr.closeCommentPlaceholder")}
                  placeholder={ctx.t("pr.closeCommentPlaceholder")}
                  value={text()}
                  onInput={(event) => setText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault()
                      void submit()
                    }
                  }}
                />
              </deps.PolishField>
            </div>
          </ui.Dialog>
        )
      })
    }

    const updateBranch = async (currentPr: Details, method = updateMethod()) => {
      const rpc = deps.rpc()
      if (!rpc || !currentPr.id || !currentPr.headSha || updatingBranch()) return
      setUpdateMenuOpen(false)
      setQuietUpdateOpen(false)
      setUpdatingBranch(true)
      const fail = failure(ctx.t("pr.updateFailed"), currentPr, {
        action: `update ${prName(currentPr)}'s branch ${currentPr.branch} on GitHub with the latest ${currentPr.base}, by ${method === "rebase" ? "rebasing" : "merging"}, only if its head is still ${currentPr.headSha}`,
        source: "Loom's pull request panel: Update branch",
        command: `gh api graphql (updatePullRequestBranch mutation, id ${currentPr.id}, expectedHeadOid ${currentPr.headSha}, updateMethod ${method.toUpperCase()})`,
        details: [
          {
            label: "Merge state GitHub reported",
            text: `${currentPr.mergeState || "unknown"}${currentPr.behindBy !== undefined ? `, ${currentPr.behindBy} commits behind ${currentPr.base}` : ""}`,
          },
        ],
      })
      try {
        const result = (await rpc.githubUpdateBranch({
          prId: currentPr.id,
          sha: currentPr.headSha,
          method,
        })) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        ctx.toast.show({ variant: "success", title: ctx.t("pr.updatedToast", { base: currentPr.base }) })
        await load()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setUpdatingBranch(false)
      }
    }

    const rerun = async (currentPr: Details, what: "failed" | "all" | PrCheck) => {
      const rpc = deps.rpc()
      if (!rpc || rerunning() !== undefined) return
      const job = typeof what === "string" ? undefined : what.jobId
      const runs = what === "failed" ? rerunnableRuns(true) : what === "all" ? rerunnableRuns(false) : []
      if (job === undefined && !runs.length) return
      if (what === "all") {
        const ok = await ctx.dialogs.confirm({
          title: ctx.t("pr.rerunAllTitle"),
          description: ctx.plural("pr.rerunAllDescription", runs.length),
          confirm: ctx.t("pr.rerunAll"),
        })
        if (!ok) return
      }
      setRerunning(job ?? (what as "failed" | "all"))
      const command =
        job !== undefined
          ? `gh run rerun --job ${job} --repo ${currentPr.repo}`
          : runs
              .map((id) => `gh run rerun ${id}${what === "failed" ? " --failed" : ""} --repo ${currentPr.repo}`)
              .join("\n")
      const fail = failure(ctx.t("pr.rerunFailed"), currentPr, {
        action:
          job !== undefined
            ? `re-run the GitHub Actions job "${(what as PrCheck).name}" on ${prName(currentPr)}`
            : `re-run ${what === "failed" ? "the failed jobs of" : "every job in"} ${runs.length} GitHub Actions workflow runs on ${prName(currentPr)}`,
        source: `Loom's pull request panel: ${job !== undefined ? "Re-run job" : what === "failed" ? "Re-run failed" : "Re-run all"}`,
        command,
      })
      try {
        const result = (await rpc.githubRerunChecks(
          job !== undefined ? { repo: currentPr.repo, job } : { repo: currentPr.repo, runs, failed: what === "failed" },
        )) as GitResult
        if (!result.ok) {
          fail(result.output)
          return
        }
        ctx.toast.show({ variant: "success", title: ctx.t("pr.rerunStarted") })
        await load()
      } catch (cause) {
        fail(String(cause))
      } finally {
        setRerunning(undefined)
      }
    }

    const freshIn = (thread: ReviewThread) => thread.comments.filter((comment) => fresh().has(comment.url)).length
    const earlierOf = (thread: ReviewThread) => {
      const entry = earlier[thread.id]
      return thread.earlier && entry?.base === thread.earlier.cursor ? entry : undefined
    }
    const earlierLeft = (thread: ReviewThread) =>
      thread.earlier ? thread.earlier.count - (earlierOf(thread)?.comments.length ?? 0) : 0
    const canLoadEarlier = (thread: ReviewThread) => {
      const entry = earlierOf(thread)
      return earlierLeft(thread) > 0 && (!entry || !!entry.cursor || !!entry.loading)
    }
    const loadEarlier = async (thread: ReviewThread) => {
      const rpc = deps.rpc()
      const base = thread.earlier?.cursor
      const current = earlierOf(thread)
      const cursor = current ? current.cursor : base
      if (!rpc || !base || !cursor || current?.loading) return
      const key = seenKey()
      const loaded = current?.comments ?? []
      setEarlier(thread.id, { base, comments: loaded, cursor, loading: true })
      const fail = (description: string) => {
        ctx.toast.show({ variant: "error", title: ctx.t("pr.actionFailed"), description })
        if (seenKey() === key && earlier[thread.id]?.base === base) setEarlier(thread.id, "loading", false)
      }
      try {
        const result = (await rpc.githubEarlierThreadComments({
          threadId: thread.id,
          cursor,
        })) as EarlierThreadComments
        if (result.status !== "ok") return fail(result.message ?? "")
        if (seenKey() !== key || earlier[thread.id]?.base !== base) return
        setEarlier(thread.id, {
          base,
          comments: [...result.comments, ...loaded],
          cursor: result.cursor,
          loading: false,
        })
      } catch (cause) {
        fail(String(cause))
      }
    }
    const yourTurn = (thread: ReviewThread) => {
      const currentPr = pr()
      return !!currentPr && threadWaitsForViewer(currentPr, thread)
    }

    const errorMessage = (err: LoadError) => {
      if (err.status === "missing") return ctx.t("prs.missing")
      if (err.status === "logged-out") return ctx.t("prs.loggedOut")
      return ctx.t("pr.failed", { message: err.message?.split("\n")[0] ?? "" })
    }

    const emptyMessage = () => {
      if (!target()) return ctx.t("pr.none")
      const err = loadError()
      if (err) return errorMessage(err)
      return ctx.t("pr.loading")
    }

    const stateKind = (currentPr: Details) =>
      currentPr.state === "MERGED"
        ? "merged"
        : currentPr.state === "CLOSED"
          ? "closed"
          : currentPr.draft
            ? "draft"
            : "open"

    const stateLabel = (currentPr: Details) =>
      ctx.t(
        currentPr.state === "MERGED"
          ? "pr.merged"
          : currentPr.state === "CLOSED"
            ? "pr.closed"
            : currentPr.draft
              ? "prs.draft"
              : "pr.open",
      )

    const inlineStatus = (
      currentPr: Details,
    ): { tone: "ok" | "danger" | "warn" | "muted"; label: string } | undefined => {
      if (currentPr.state !== "OPEN") return undefined
      if (currentPr.review === "CHANGES_REQUESTED") return { tone: "danger", label: ctx.t("prs.changes") }
      if (currentPr.mergeState === "CLEAN" && currentPr.mergeable !== "CONFLICTING" && !currentPr.draft)
        return { tone: "ok", label: ctx.t("pr.readyToMerge") }
      if (currentPr.review === "APPROVED") return { tone: "ok", label: ctx.t("prs.approved") }
      if (currentPr.mergeState === "BEHIND") return { tone: "warn", label: ctx.t("pr.behindBase") }
      if (currentPr.review === "REVIEW_REQUIRED") return { tone: "muted", label: ctx.t("prs.reviewRequired") }
      return undefined
    }

    const unresolvedThreads = createMemo(() => (pr()?.threads ?? []).filter((thread) => !thread.resolved))
    const groupOf = (thread: ReviewThread): ThreadGroup =>
      thread.resolved ? "resolved" : yourTurn(thread) ? "you" : "others"
    // Your own PR opens on the threads waiting for you; someone else's on every open thread.
    const groupsShown = (): ReadonlySet<ThreadGroup> =>
      shownGroups() ?? new Set<ThreadGroup>(pr()?.viewerIsAuthor ? ["you"] : ["you", "others"])
    const groupCount = createMemo(() => {
      const count: Record<ThreadGroup, number> = { you: 0, others: 0, resolved: 0 }
      for (const thread of pr()?.threads ?? []) count[groupOf(thread)]++
      return count
    })
    const toggleGroup = (group: ThreadGroup) => {
      const next = new Set(groupsShown())
      if (next.has(group)) next.delete(group)
      else next.add(group)
      setShownGroups(next)
      setFilterEpoch((epoch) => epoch + 1)
    }
    // Replying or resolving moves a thread to another group, and a thread you start while the panel is open lands in
    // Waiting on others; either stays on screen until the filter changes, rather than vanishing as you act on it.
    // Keyed by the loaded PR rather than the target, which changes before the new PR's data arrives.
    type VisibleState = {
      key: string
      since: number
      epoch: number
      known: ReadonlySet<string>
      threads: ReviewThread[]
    }
    const visibleState = createMemo<VisibleState>((previous) => {
      const data = pr()
      const key = data ? `${data.repo}#${data.number}` : ""
      const epoch = filterEpoch()
      const groups = groupsShown()
      const all = data?.threads ?? []
      const viewer = data?.viewer
      const same = !!key && previous?.key === key
      const since = same ? previous.since : Date.now()
      const stay = new Set(same && previous.epoch === epoch ? previous.threads.map((thread) => thread.id) : [])
      const started = (thread: ReviewThread) => {
        const first = thread.comments[0]
        return (
          same &&
          !previous.known.has(thread.id) &&
          !!viewer &&
          first?.author === viewer &&
          first.created >= since - STARTED_SKEW_MS
        )
      }
      const threads = all.filter((thread) => groups.has(groupOf(thread)) || stay.has(thread.id) || started(thread))
      return { key, since, epoch, known: new Set(all.map((thread) => thread.id)), threads }
    })
    const visibleThreads = () => visibleState().threads
    const visibleOpenThreads = createMemo(() => visibleThreads().filter((thread) => !thread.resolved))
    const allOpenShown = () => visibleOpenThreads().length === unresolvedThreads().length
    // Every chip stays in place even at 0, so an unpressed group is still there to press once a thread joins it.
    const shownChips = () => THREAD_GROUPS
    // Chips drop their labels from the right, one at a time, until the bar fits on one line. Changes made while
    // measuring are dropped from the mutation queue so they don't trigger another pass.
    const observeThreadBar = (bar: HTMLDivElement) => {
      let frame = 0
      const fits = () => {
        const mids = Array.from(bar.querySelectorAll<HTMLElement>(":scope > *, .wpr-chip"))
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0)
          .map((box) => box.top + box.height / 2)
        return mids.length === 0 || Math.max(...mids) - Math.min(...mids) < 6
      }
      const measure = () => {
        frame = 0
        const total = untrack(shownChips).length
        let folded = 0
        setFoldedChips(0)
        while (folded < total && !fits()) setFoldedChips(++folded)
        mutation.takeRecords()
      }
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(measure)
      }
      const resize = new ResizeObserver(schedule)
      const mutation = new MutationObserver(schedule)
      resize.observe(bar)
      mutation.observe(bar, { childList: true, subtree: true, characterData: true })
      void document.fonts?.ready.then(schedule)
      onCleanup(() => {
        resize.disconnect()
        mutation.disconnect()
        cancelAnimationFrame(frame)
      })
    }
    const ThreadsEmpty = () => (
      <p class="wpr-muted wpr-empty-tab">
        <Show when={unresolvedThreads().length > 0 || groupsShown().has("resolved")} fallback={ctx.t("pr.allResolved")}>
          <Show
            when={groupsShown().has("you") && !groupsShown().has("others") && groupCount().others > 0}
            fallback={ctx.t("pr.noMatchingThreads")}
          >
            {ctx.t("pr.nothingForYou")}{" "}
            <button type="button" class="wpr-text-link" onClick={() => toggleGroup("others")}>
              {ctx.plural("pr.showWaitingOnOthers", groupCount().others)}
            </button>
          </Show>
        </Show>
      </p>
    )
    const yourTurnCount = createMemo(() => unresolvedThreads().filter(yourTurn).length)

    const freshThreadCount = createMemo(() => unresolvedThreads().reduce((sum, thread) => sum + freshIn(thread), 0))

    const groupedThreads = createMemo(() => {
      const groups: { path: string; threads: ReviewThread[] }[] = []
      const byPath = new Map<string, { path: string; threads: ReviewThread[] }>()
      for (const thread of visibleThreads()) {
        let entry = byPath.get(thread.path)
        if (!entry) {
          entry = { path: thread.path, threads: [] }
          byPath.set(thread.path, entry)
          groups.push(entry)
        }
        entry.threads.push(thread)
      }
      return groups
    })
    const groupPaths = createMemo(() => groupedThreads().map((group) => group.path))
    const railAvailable = () => wide() && activeTab() === "threads" && groupPaths().length > 1
    const groupByPath = createMemo(() => new Map(groupedThreads().map((group) => [group.path, group])))
    // Threads of one file stay next to each other. The PR store reconciles threads by id, so 30s polls keep these
    // objects and never remount thread sections or drop reply textarea focus.
    const orderedThreads = createMemo(() => groupedThreads().flatMap((group) => group.threads))
    const fileSection = (path: string) => {
      const first = groupByPath().get(path)?.threads[0]
      return first ? threadSections.get(first.id) : undefined
    }
    const resolvedActiveFile = () => {
      const current = activeFile()
      return current && groupByPath().has(current) ? current : groupPaths()[0]
    }

    const jumpToFile = (path: string) => {
      setActiveFile(path)
      const first = groupByPath().get(path)?.threads[0]
      if (first) setCollapsedThreads(first.id, false)
      queueMicrotask(() => {
        const section = fileSection(path)
        if (!section || !scrollEl) return
        scrollEl.scrollTo({ top: section.offsetTop, behavior: "smooth" })
      })
    }

    const failingChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "fail"))
    const cancelledChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "cancelled"))
    const pendingChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "pending"))
    const passingChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "pass"))
    const unsuccessfulCount = () => failingChecks().length + cancelledChecks().length
    const hasNonPassingChecks = () => unsuccessfulCount() > 0 || pendingChecks().length > 0
    const visibleChecks = createMemo(() => {
      const items = pr()?.checkItems ?? []
      if (!hasNonPassingChecks() || showPassedChecks()) return items
      return items.filter((check) => check.status !== "pass")
    })
    // GitHub Actions workflow runs behind the checks. GitHub only re-runs a workflow run once all its jobs finished.
    const workflowRuns = createMemo(() => {
      const runs = new Map<number, { running: boolean; unsuccessful: boolean }>()
      for (const check of pr()?.checkItems ?? []) {
        if (check.runId === undefined) continue
        const run = runs.get(check.runId) ?? { running: false, unsuccessful: false }
        if (check.status === "pending") run.running = true
        if (check.status === "fail" || check.status === "cancelled") run.unsuccessful = true
        runs.set(check.runId, run)
      }
      return runs
    })
    const rerunnableRuns = (failedOnly: boolean) =>
      [...workflowRuns()].filter(([, run]) => !run.running && (!failedOnly || run.unsuccessful)).map(([id]) => id)
    // Re-running needs write access to the repo, which merging needs too.
    const canRerun = () => !!pr()?.merge?.canMerge && !closedOrMerged()
    const canRerunJob = (check: PrCheck) =>
      canRerun() &&
      check.jobId !== undefined &&
      (check.status === "fail" || check.status === "cancelled") &&
      !workflowRuns().get(check.runId!)?.running

    // The folder's GitHub repo from its `origin`: null when it has none, absent until read.
    const [folderRepo, setFolderRepo] = createSignal<{ directory: string; repo: string | null }>()
    createEffect(() => {
      const rpc = deps.rpc()
      const directory = props.directory
      if (!rpc || untrack(folderRepo)?.directory === directory) return
      void (rpc.githubFolderRepos({ directories: [directory] }) as Promise<{ repos: Record<string, string> }>)
        .then((result) => {
          if (props.directory === directory) setFolderRepo({ directory, repo: result.repos[directory] ?? null })
        })
        .catch(() => undefined)
    })
    // The folder can't check out this PR's branch, so commit comparisons don't apply; also true until the folder's repo
    // is known, so a checkout isn't offered only to fail.
    const otherRepo = () => {
      const known = folderRepo()
      const repo = pr()?.repo
      if (known?.directory !== props.directory) return true
      return !!known.repo && !!repo && known.repo.toLowerCase() !== repo.toLowerCase()
    }

    const wrongBranch = () => {
      const current = deps.branchOf(props.directory)
      const value = pr()
      if (!current || !value?.branch) return undefined
      return current === value.branch || current === value.localBranch ? undefined : current
    }

    const snapshotOf = (value: Details): PrPreview => ({
      repo: value.repo,
      number: value.number,
      branch: value.branch,
      base: value.base,
      title: value.title,
      url: value.url,
      ...(value.id ? { id: value.id } : {}),
      ...(value.headSha ? { headSha: value.headSha } : {}),
      ...(value.baseSha ? { baseSha: value.baseSha } : {}),
    })
    createEffect(() => {
      const value = pr()
      if (value) untrack(() => deps.refreshDetails?.(snapshotOf(value)))
    })

    // A branch whose remote is a URL (as `gh pr checkout` sets up for forks) has no upstream, so git status reports no
    // ahead/behind; those are counted against the PR's head commit instead.
    const compareKey = () => {
      const value = pr()
      const state = deps.gitStateOf(props.directory)
      if (!value?.headSha || !state?.head || state.upstream || state.head === value.headSha || otherRepo())
        return undefined
      return `${props.directory}\n${state.head}\n${value.headSha}`
    }
    const [headDistance, setHeadDistance] = createSignal<{ key: string; ahead?: number; behind?: number }>()
    createEffect(() => {
      const key = compareKey()
      const rpc = deps.rpc()
      const sha = pr()?.headSha
      if (!key || !rpc || !sha || untrack(headDistance)?.key === key) return
      void rpc
        .gitCompare({ directory: props.directory, sha })
        .then((result) => {
          if (compareKey() === key) setHeadDistance({ key, ...(result as { ahead?: number; behind?: number }) })
        })
        .catch(() => undefined)
    })

    // The folder is on the PR's branch but not at its latest commit on GitHub, and isn't merely ahead with unpushed
    // work: there are commits to pull. The count comes from the last fetch; before one, it's known only that some exist.
    const unpulled = () => {
      const value = pr()
      const state = deps.gitStateOf(props.directory)
      if (!value?.headSha || !state?.head || otherRepo() || wrongBranch() || closedOrMerged()) return undefined
      if (state.head === value.headSha) return undefined
      let counts: { ahead?: number; behind?: number } = state
      if (!state.upstream) {
        const compared = headDistance()
        if (compared?.key !== compareKey()) return undefined
        counts = compared ?? {}
      }
      if ((counts.ahead ?? 0) > 0 && !counts.behind) return undefined
      return { count: counts.behind ?? 0 }
    }

    const behindBase = () => pr()?.mergeState === "BEHIND" && !closedOrMerged() && pr()?.mergeable !== "CONFLICTING"

    // Behind its base without that blocking the merge: busy bases make this the usual state, so it gets a quiet header
    // control instead of a blocker row.
    const behindQuietly = () =>
      !behindBase() && (pr()?.behindBy ?? 0) > 0 && !closedOrMerged() && pr()?.mergeable !== "CONFLICTING"
    const behindLabel = (currentPr: Details) =>
      ctx.plural(
        MERGE_ALLOWED_STATES.has(currentPr.mergeState ?? "") ? "pr.behindNotRequired" : "pr.behindCount",
        currentPr.behindBy ?? 0,
        { base: currentPr.base },
      )

    const blockerSummary = createMemo(() => {
      const currentPr = pr()
      if (!currentPr) return [] as { label: string; severe: boolean }[]
      const items: { label: string; severe: boolean }[] = []
      if (loadError()) items.push({ label: ctx.t("pr.blocker.error"), severe: true })
      if (wrongBranch()) items.push({ label: ctx.t("pr.blocker.branch"), severe: false })
      if (unpulled()) items.push({ label: ctx.t("pr.blocker.unpulled"), severe: false })
      if (behindBase()) items.push({ label: ctx.t("pr.blocker.behind"), severe: false })
      if (currentPr.mergeable === "CONFLICTING" && !closedOrMerged())
        items.push({ label: ctx.t("pr.blocker.conflicts"), severe: true })
      if (failingChecks().length > 0 && !closedOrMerged())
        items.push({ label: ctx.plural("pr.blocker.checks", failingChecks().length), severe: true })
      if (currentPr.draft && !closedOrMerged()) items.push({ label: ctx.t("pr.blocker.draft"), severe: false })
      return items
    })
    const showThreadBar = () => (pr()?.threads.length ?? 0) > 0

    createEffect(() => {
      void activeTab()
      void blockersOpen()
      void showPassedChecks()
      void shownGroups()
      void composingConvo()
      void visibleThreads().length
      void conversation().length
      queueMicrotask(() => updateScrollEdges())
    })

    const Hunk = (hunkProps: { path: string; diffHunk: string }) => {
      const parsed = createMemo(() => parseHunkTail(hunkProps.diffHunk))
      const html = createMemo(() =>
        highlightLines(
          parsed().map((line) => line.text),
          languageOf(hunkProps.path),
        ),
      )
      return (
        <Show when={parsed().length > 0}>
          <div class="wpr-hunk">
            <For each={parsed()}>
              {(line, index) => (
                <div class="wpr-hunk-line" data-kind={line.kind}>
                  <span class="wpr-hunk-num">{line.num ?? ""}</span>
                  <span class="wpr-hunk-sign" aria-hidden="true">
                    {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                  </span>
                  <span class="wpr-hunk-code" innerHTML={html()[index()] || " "} />
                </div>
              )}
            </For>
          </div>
        </Show>
      )
    }

    type SuggestionContext = {
      path: string
      /** The lines the suggestion replaces; absent when the diff hunk doesn't show them. */
      target?: { start: number; lines: string[] }
      /** Commits the suggestion on GitHub; absent when that can't be done safely. */
      commit?: (replacement: string[]) => Promise<void>
    }

    // A suggestion block drawn as the change it makes, like GitHub's "Suggested change": the lines it replaces, then
    // its own.
    const SuggestionDiff = (diffProps: { lines: string[]; context: SuggestionContext }) => {
      const rows = createMemo<HunkLine[]>(() => {
        const target = diffProps.context.target
        return [
          ...(target?.lines ?? []).map((text, index) => ({ kind: "del" as const, num: target!.start + index, text })),
          ...diffProps.lines.map((text, index) => ({
            kind: "add" as const,
            ...(target ? { num: target.start + index } : {}),
            text,
          })),
        ]
      })
      const html = createMemo(() =>
        highlightLines(
          rows().map((line) => line.text),
          languageOf(diffProps.context.path),
        ),
      )
      const [committing, setCommitting] = createSignal(false)
      return (
        <div class="wpr-suggestion" data-no-refs>
          <div class="wpr-suggestion-head">
            <span>{ctx.t("pr.suggestedChange")}</span>
            <Show when={diffProps.context.commit}>
              {(commit) => (
                <ui.Button
                  size="small"
                  variant="ghost"
                  icon="check"
                  disabled={committing()}
                  onClick={async () => {
                    setCommitting(true)
                    try {
                      await commit()(diffProps.lines)
                    } finally {
                      setCommitting(false)
                    }
                  }}
                >
                  {committing() ? ctx.t("pr.committingSuggestion") : ctx.t("pr.commitSuggestion")}
                </ui.Button>
              )}
            </Show>
          </div>
          <Show
            when={rows().length > 0}
            fallback={<p class="wpr-muted wpr-suggestion-empty">{ctx.t("pr.suggestionDeletes")}</p>}
          >
            <div class="wpr-hunk">
              <For each={rows()}>
                {(line, index) => (
                  <div class="wpr-hunk-line" data-kind={line.kind}>
                    <span class="wpr-hunk-num">{line.num ?? ""}</span>
                    <span class="wpr-hunk-sign" aria-hidden="true">
                      {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                    </span>
                    <span class="wpr-hunk-code" innerHTML={html()[index()] || " "} />
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      )
    }

    // The host's Markdown with GitHub's touches: alerts, linked references, relative times, linked images that follow
    // their link, suggestion blocks as diffs (given `suggestion`), and checklist boxes that save (given `onTask`).
    const RichMarkdown = (mdProps: {
      text: string
      /** The full Markdown `text` was made from; checklist boxes are editable only when it's given. */
      source?: string
      /** Checks or clears a checklist item by its order in `source`. */
      onTask?: (index: number, checked: boolean) => Promise<boolean>
      suggestion?: SuggestionContext
    }) => {
      // The host renders checklist boxes disabled. They're enabled only when the boxes shown match the task items one
      // to one, so a box's position picks the right line to edit.
      let wrap: HTMLDivElement | undefined
      const [taskBusy, setTaskBusy] = createSignal(false)
      const taskCount = createMemo(() =>
        mdProps.onTask && mdProps.source !== undefined ? taskMarks(mdProps.source).length : 0,
      )
      const boxes = () => [...(wrap?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? [])]
      const syncBoxes = () => {
        const list = boxes()
        const editable = list.length > 0 && list.length === taskCount()
        for (const box of list) {
          box.disabled = !editable || taskBusy()
          box.toggleAttribute("data-task", editable)
        }
      }
      createEffect(syncBoxes)
      const onTaskChange = async (event: Event) => {
        const box = event.target
        if (!(box instanceof HTMLInputElement) || !box.hasAttribute("data-task") || !mdProps.onTask) return
        const index = boxes().indexOf(box)
        if (index < 0) return
        setTaskBusy(true)
        const ok = await mdProps.onTask(index, box.checked)
        if (!ok) box.checked = !box.checked
        setTaskBusy(false)
      }

      // Suggestion blocks render as the host's code blocks; each is swapped for a diff in the same place, so one inside
      // a closed <details> stays hidden with it. A block the host re-renders is replaced, and its diff goes with it.
      const owner = getOwner()
      const diffs = new Map<HTMLElement, () => void>()
      const syncSuggestions = () =>
        untrack(() => {
          for (const [block, dispose] of diffs) {
            if (block.isConnected && mdProps.suggestion) continue
            dispose()
            diffs.delete(block)
          }
          const context = mdProps.suggestion
          if (!context || !wrap) return
          const codes = [...wrap.querySelectorAll<HTMLElement>("code.language-suggestion")]
          const parsed = suggestionsOf(mdProps.source ?? mdProps.text)
          codes.forEach((code, index) => {
            const block = code.closest<HTMLElement>('[data-component="markdown-code"]') ?? code.closest("pre") ?? code
            if (diffs.has(block)) return
            const lines =
              parsed.length === codes.length ? parsed[index] : (code.textContent ?? "").replace(/\n$/, "").split("\n")
            const slot = document.createElement("div")
            block.before(slot)
            block.style.display = "none"
            const dispose = createRoot((dispose) => {
              slot.append((<SuggestionDiff lines={lines} context={mdProps.suggestion ?? context} />) as unknown as Node)
              return dispose
            }, owner)
            diffs.set(block, () => {
              dispose()
              slot.remove()
              block.style.display = ""
            })
          })
        })
      createEffect(() => {
        void mdProps.suggestion
        syncSuggestions()
      })
      onCleanup(() => {
        for (const dispose of diffs.values()) dispose()
        diffs.clear()
      })

      let decorated: ReturnType<typeof decorateMarkdown> | undefined
      onCleanup(() => decorated?.dispose())
      createEffect(() => {
        void now()
        decorated?.tick()
      })

      return (
        <div
          class="wpr-md-wrap"
          ref={(el) => {
            wrap = el
            decorated = decorateMarkdown(el, {
              repo: () => pr()?.repo,
              open: (url) => ctx.system.openExternal(url),
              afterRender: () => {
                syncBoxes()
                syncSuggestions()
              },
            })
          }}
          onChange={onTaskChange}
        >
          <ui.Markdown text={withTimeTags(mdProps.text)} class="wpr-markdown" />
        </div>
      )
    }

    // Long bot comments fold to their first line plus any alert blocks, so a warning at the bottom of a report still
    // shows. Outside review threads, a warning found only by keywords is never folded, since its lines can't be picked
    // out; in a thread every comment is about a problem, so words like "fails" mark nothing special. Whether to fold
    // depends only on text outside closed <details>: a bot that already collapsed its report needs no second toggle.
    // Expanding opens every <details>, so one click shows the whole comment. The folded preview's checklist stays
    // read-only.
    const CommentBody = (bodyProps: {
      id: string
      body: string
      isBot: boolean
      onExpand?: () => void
      onTask?: (index: number, checked: boolean) => Promise<boolean>
      suggestion?: SuggestionContext
    }) => {
      const preview = () => botPreview(bodyProps.body)
      const shown = () => collapseClosedDetails(stripHtmlComments(bodyProps.body))
      const expandedBody = () => openAllDetails(bodyProps.body)
      const clampable = () =>
        bodyProps.isBot &&
        isLongBotComment(shown()) &&
        visibleText(shown()).length - visibleText(preview()).length >= FOLD_MIN_HIDDEN_CHARS
      const clamped = () => clampable() && !expandedBots[bodyProps.id]
      const hiddenLines = () => Math.max(0, textLineCount(expandedBody()) - textLineCount(preview()))
      const moreLabel = () => (hiddenLines() > 0 ? ctx.plural("pr.showMoreLines", hiddenLines()) : ctx.t("pr.showMore"))
      return (
        <>
          <RichMarkdown
            text={clamped() ? preview() : clampable() ? expandedBody() : bodyProps.body}
            source={clamped() ? undefined : bodyProps.body}
            onTask={bodyProps.onTask}
            suggestion={clamped() ? undefined : bodyProps.suggestion}
          />
          <Show when={clampable()}>
            <button
              type="button"
              class="wpr-more-link"
              onClick={() => {
                if (!expandedBots[bodyProps.id]) bodyProps.onExpand?.()
                setExpandedBots(bodyProps.id, !expandedBots[bodyProps.id])
              }}
            >
              {expandedBots[bodyProps.id] ? ctx.t("pr.showLess") : moreLabel()}
            </button>
          </Show>
        </>
      )
    }

    const reviewerIcon = (state: PrReviewer["state"]) => (
      <svg
        class="wpr-rev-icon"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width={state === "approved" || state === "changes" ? 2 : 1.5}
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        {state === "approved" ? (
          <path d="M3 8.5l3.2 3.2L13 4.5" />
        ) : state === "changes" ? (
          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
        ) : state === "dismissed" ? (
          <circle cx="8" cy="8" r="5.5" />
        ) : state === "commented" ? (
          <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
        ) : (
          <>
            <circle cx="8" cy="8" r="6" />
            <path d="M8 4.8V8l2.2 1.4" />
          </>
        )}
      </svg>
    )
    const reviewerGlyph = (kind: ReturnType<typeof reviewerMark>, reviewer?: PrReviewer) => (
      <span
        class="wpr-rev-glyph"
        data-state={kind}
        data-uncounted={reviewer?.uncounted ? "" : undefined}
        aria-hidden="true"
      >
        {kind === "code-owner" ? <ui.Icon name="lock" size="small" class="wpr-rev-icon" /> : reviewerIcon(kind)}
      </span>
    )
    const reviewerAge = (state: string, at: number | undefined) => {
      const age = at ? relative(at, now()) : ""
      if (!age) return state
      return age === "now" ? ctx.t("pr.reviewer.justNow", { state }) : ctx.t("pr.reviewer.when", { state, age })
    }
    const reviewerText = (line: CardLine) =>
      line.count !== undefined ? ctx.plural(line.key, line.count) : reviewerAge(ctx.t(line.key, line.vars), line.at)
    // The narrow reviewer summary counts and lists whoever holds the PR up first.
    const SUMMARY_ORDER: ReturnType<typeof reviewerMark>[] = [
      "changes",
      "code-owner",
      "pending",
      "commented",
      "dismissed",
      "approved",
    ]
    const reviewerSummary = (reviewers: PrReviewer[]) =>
      SUMMARY_ORDER.map((kind) => ({ kind, count: reviewers.filter((r) => reviewerMark(r) === kind).length })).filter(
        (part) => part.count > 0,
      )
    const SUMMARY_LABEL: Record<ReturnType<typeof reviewerMark>, string> = {
      changes: "pr.reviewer.changes",
      "code-owner": "pr.reviewer.codeOwner",
      pending: "pr.reviewer.pending",
      commented: "pr.reviewer.commented",
      dismissed: "pr.reviewer.dismissed",
      approved: "pr.reviewer.approved",
    }
    const summaryLabel = (reviewers: PrReviewer[]) =>
      reviewerSummary(reviewers)
        .map((part) => `${part.count} ${ctx.t(SUMMARY_LABEL[part.kind]).toLowerCase()}`)
        .join(", ")
    const reviewersByUrgency = (reviewers: PrReviewer[]) =>
      [...reviewers].sort((a, b) => SUMMARY_ORDER.indexOf(reviewerMark(a)) - SUMMARY_ORDER.indexOf(reviewerMark(b)))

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
                <div class="wpr-title-row">
                  <span
                    class="wpr-state-icon"
                    data-kind={stateKind(currentPr())}
                    title={stateLabel(currentPr())}
                    aria-label={stateLabel(currentPr())}
                  >
                    <ui.Icon
                      name={
                        currentPr().state === "MERGED"
                          ? deps.icons.prMerged
                          : currentPr().state === "CLOSED"
                            ? deps.icons.prClosed
                            : deps.icons.pr
                      }
                      size="small"
                    />
                  </span>
                  <h2 class="wpr-title">
                    <ui.Tooltip value={ctx.t("pr.openOnGitHub")}>
                      <a
                        href={currentPr().url}
                        onClick={(event) => {
                          event.preventDefault()
                          ctx.system.openExternal(currentPr().url)
                        }}
                      >
                        {currentPr().title}
                      </a>
                    </ui.Tooltip>
                    <span class="wpr-copy-btn wpr-title-copy" data-copied={copiedPath() === "pr-link" ? "" : undefined}>
                      <ui.Tooltip value={ctx.t(copiedPath() === "pr-link" ? "pr.copiedLink" : "pr.copyLink")}>
                        <ui.IconButton
                          icon={copiedPath() === "pr-link" ? "check" : "copy"}
                          size="small"
                          variant="ghost-muted"
                          label={ctx.t("pr.copyLink")}
                          onClick={() => void copyPathValue("pr-link", currentPr().url)}
                        />
                      </ui.Tooltip>
                    </span>
                  </h2>
                  <div class="wpr-title-tools">
                    <span class="wpr-title-num" title={`${currentPr().repo} #${currentPr().number}`}>
                      <span class="wpr-title-repo">{currentPr().repo.split("/").pop()}</span>
                      <span>#{currentPr().number}</span>
                    </span>
                    <Show when={stateAction(currentPr())}>
                      {(action) => (
                        <ui.Tooltip value={ctx.t(action() === "close" ? "pr.close" : "pr.reopen")}>
                          <ui.IconButton
                            icon={action() === "close" ? deps.icons.prClosed : deps.icons.pr}
                            size="small"
                            variant="ghost-muted"
                            busy={changingState()}
                            label={ctx.t(action() === "close" ? "pr.close" : "pr.reopen")}
                            onClick={() => (action() === "close" ? closePr(currentPr()) : void reopenPr(currentPr()))}
                          />
                        </ui.Tooltip>
                      )}
                    </Show>
                    <ui.Tooltip value={ctx.t("prs.refresh")}>
                      <ui.IconButton
                        icon="refresh"
                        size="small"
                        variant="ghost-muted"
                        busy={loading()}
                        label={ctx.t("prs.refresh")}
                        onClick={() => void load()}
                      />
                    </ui.Tooltip>
                  </div>
                </div>

                <div class="wpr-meta-stack" ref={observeMeta} data-joined={metaJoined() ? "" : undefined}>
                  <div class="wpr-meta-row">
                    <ui.Tooltip value={ctx.t(copiedBranch() ? "pr.copiedBranch" : "pr.copyBranch")}>
                      <button
                        type="button"
                        class="wpr-branch-inline"
                        data-copied={copiedBranch() ? "" : undefined}
                        onClick={() => void copyBranch(currentPr().branch)}
                      >
                        {currentPr().branch} → {currentPr().base}
                      </button>
                    </ui.Tooltip>
                    <ui.Tooltip value={ctx.t("pr.openDiff")}>
                      <button
                        type="button"
                        class="wpr-meta-stats"
                        aria-label={ctx.t("pr.openDiff")}
                        onClick={() => deps.openChanges(props.sessionID, snapshotOf(currentPr()))}
                      >
                        <span class="wpr-added">+{currentPr().additions}</span>{" "}
                        <span class="wpr-deleted">−{currentPr().deletions}</span>
                      </button>
                    </ui.Tooltip>
                    <Show when={behindQuietly()}>
                      <div
                        class="wpr-behind"
                        onFocusOut={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                            setQuietUpdateOpen(false)
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== "Escape" || !quietUpdateOpen()) return
                          event.stopPropagation()
                          setQuietUpdateOpen(false)
                          quietUpdateButton?.focus({ preventScroll: true })
                        }}
                      >
                        <ui.Tooltip value={behindLabel(currentPr())}>
                          <button
                            ref={quietUpdateButton}
                            type="button"
                            class="wpr-behind-button"
                            disabled={updatingBranch()}
                            aria-busy={updatingBranch()}
                            aria-haspopup="menu"
                            aria-expanded={quietUpdateOpen()}
                            onClick={(event) => {
                              // The control's position depends on the branch name's length, so the menu shifts left
                              // as far as it must to stay inside the header.
                              const head = event.currentTarget.closest(".wpr-head")?.getBoundingClientRect()
                              const button = event.currentTarget.getBoundingClientRect()
                              if (head) {
                                const width = Math.min(QUIET_MENU_WIDTH, head.width - 16)
                                const overflow = button.left + width - (head.right - 8)
                                const left = -Math.max(0, Math.min(overflow, button.left - head.left - 8))
                                setQuietMenuBox({ left, width })
                              }
                              setQuietUpdateOpen((open) => !open)
                            }}
                          >
                            <ui.Icon name="refresh" size="small" />
                            {ctx.t("pr.behindUpdate")}
                          </button>
                        </ui.Tooltip>
                        <Show when={quietUpdateOpen()}>
                          <div
                            class="wpr-menu wpr-behind-menu"
                            style={{ left: `${quietMenuBox().left}px`, width: `${quietMenuBox().width}px` }}
                            role="menu"
                            aria-label={ctx.t("pr.behindUpdate")}
                          >
                            <div class="wpr-behind-menu-head">{behindLabel(currentPr())}</div>
                            <Show when={currentPr().canUpdateBranch && currentPr().id && currentPr().headSha}>
                              <For each={["merge", "rebase"] as const}>
                                {(value) => (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    class="wpr-merge-option"
                                    onClick={() => {
                                      deps.setUpdateMethod(currentPr().repo, value)
                                      void updateBranch(currentPr(), value)
                                    }}
                                  >
                                    <span class="wpr-merge-option-check">
                                      <Show when={updateMethod() === value}>
                                        <ui.Icon name="check-small" size="small" />
                                      </Show>
                                    </span>
                                    <span class="wpr-merge-option-text">
                                      <span class="wpr-merge-option-label">
                                        {ctx.t(value === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge")}
                                      </span>
                                      <span class="wpr-merge-option-hint">
                                        {ctx.t(
                                          value === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint",
                                          { base: currentPr().base },
                                        )}
                                      </span>
                                    </span>
                                  </button>
                                )}
                              </For>
                              <div class="wpr-menu-sep" />
                            </Show>
                            <button
                              type="button"
                              role="menuitem"
                              class="wpr-merge-option"
                              disabled={!canAsk()}
                              onClick={() => {
                                setQuietUpdateOpen(false)
                                mergeBase(currentPr())
                              }}
                            >
                              <span class="wpr-merge-option-check" />
                              <span class="wpr-merge-option-text">
                                <span class="wpr-merge-option-label">
                                  {ctx.t("pr.askMergeBaseMenu", { base: currentPr().base })}
                                </span>
                                <span class="wpr-merge-option-hint">{ctx.t("pr.askMergeBaseHint")}</span>
                              </span>
                            </button>
                          </div>
                        </Show>
                      </div>
                    </Show>
                  </div>
                  <div class="wpr-meta-row wpr-meta-who-row" data-stacked-actions={stackedActions() ? "" : undefined}>
                    <span class="wpr-meta-who">
                      {(() => {
                        const profile = () => currentPr().authorProfile ?? {}
                        const opened = () => {
                          const age = relative(currentPr().created, now())
                          if (!age) return ""
                          return age === "now" ? ctx.t("pr.author.openedJustNow") : ctx.t("pr.author.opened", { age })
                        }
                        const card = (
                          <span class="wpr-rev-card">
                            <span class="wpr-rev-card-who">
                              <Avatar login={currentPr().author} url={profile().avatarUrl} large />
                              <span class="wpr-rev-card-names">
                                <span class="wpr-rev-card-name">{profile().name || currentPr().author}</span>
                                <Show when={profile().name}>
                                  <span class="wpr-rev-card-handle">@{currentPr().author}</span>
                                </Show>
                              </span>
                            </span>
                            <Show when={opened()}>
                              <span class="wpr-rev-card-state">{opened()}</span>
                            </Show>
                            <Show when={profile().url}>
                              <span class="wpr-rev-card-hint">{ctx.t("pr.reviewer.open")}</span>
                            </Show>
                          </span>
                        )
                        return (
                          <ui.Tooltip value={card} placement="bottom">
                            <Show
                              when={profile().url}
                              fallback={<span class="wpr-meta-author">@{currentPr().author}</span>}
                            >
                              {(url) => (
                                <button
                                  type="button"
                                  class="wpr-meta-author wpr-rev-link"
                                  aria-label={[profile().name || currentPr().author, opened()]
                                    .filter(Boolean)
                                    .join(", ")}
                                  onClick={() => ctx.system.openExternal(url())}
                                >
                                  <span>@{currentPr().author}</span>
                                </button>
                              )}
                            </Show>
                          </ui.Tooltip>
                        )
                      })()}
                      <span class="wpr-meta-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>{relative(currentPr().updated, now())}</span>
                      <Show when={inlineStatus(currentPr())}>
                        {(status) => (
                          <>
                            <span class="wpr-meta-sep" aria-hidden="true">
                              ·
                            </span>
                            <span class="wpr-inline-status" data-tone={status().tone}>
                              {status().label}
                            </span>
                          </>
                        )}
                      </Show>
                      <Show when={canApprove(currentPr()) || mergeState(currentPr())}>
                        <span class="wpr-review-actions">
                          {/* Once approved, the viewer's ✓ in the reviewer list says so and the button goes away. */}
                          <Show when={canApprove(currentPr()) && !approved(currentPr())}>
                            <button
                              type="button"
                              class="wpr-approve"
                              disabled={approving()}
                              aria-busy={approving()}
                              onClick={() => void approve(currentPr())}
                            >
                              <span aria-hidden="true">✓</span>
                              {ctx.t(approving() ? "pr.approving" : "pr.approve")}
                            </button>
                          </Show>
                          <Show when={canApprove(currentPr())}>
                            <button
                              type="button"
                              class="wpr-request-changes"
                              disabled={requestingChanges()}
                              aria-busy={requestingChanges()}
                              onClick={() => requestChangesOn(currentPr())}
                            >
                              {ctx.t(requestingChanges() ? "pr.requestingChanges" : "pr.requestChanges")}
                            </button>
                          </Show>
                          <Show when={mergeState(currentPr())}>
                            {(state) => (
                              <ui.Tooltip value={state().reason ?? ctx.t("pr.mergeHint", { base: currentPr().base })}>
                                {/* A disabled button gets no pointer events, so the wrapper keeps the tooltip. */}
                                <span class="wpr-merge-wrap">
                                  <button
                                    type="button"
                                    class="wpr-merge"
                                    disabled={!!state().reason || merging()}
                                    aria-busy={merging()}
                                    onClick={() => mergePr(currentPr())}
                                  >
                                    {ctx.t(merging() ? "pr.merging" : "pr.merge")}
                                  </button>
                                </span>
                              </ui.Tooltip>
                            )}
                          </Show>
                        </span>
                      </Show>
                    </span>
                    <Show when={currentPr().reviewers.length > 0 && !narrow()}>
                      <span class="wpr-revs-inline">
                        <For each={currentPr().reviewers}>
                          {(reviewer) => {
                            const status = () => reviewerText(reviewerStatus(reviewer))
                            const extraLines = () => reviewerNotes(reviewer).map(reviewerText)
                            const mark = (kind: ReturnType<typeof reviewerMark>) => reviewerGlyph(kind, reviewer)
                            const card = (
                              <span class="wpr-rev-card">
                                <span class="wpr-rev-card-who">
                                  <Avatar login={reviewer.login} url={reviewer.avatarUrl} large />
                                  <span class="wpr-rev-card-names">
                                    <span class="wpr-rev-card-name">{reviewer.name || reviewer.login}</span>
                                    <Show when={reviewer.team ? reviewer.slug : reviewer.name && `@${reviewer.login}`}>
                                      {(handle) => <span class="wpr-rev-card-handle">{handle()}</span>}
                                    </Show>
                                  </span>
                                </span>
                                <Show when={reviewer.state !== "dismissed"}>
                                  <span class="wpr-rev-card-state">
                                    {mark(
                                      reviewer.codeOwner && reviewer.state === "pending"
                                        ? "code-owner"
                                        : reviewer.state,
                                    )}
                                    {status()}
                                  </span>
                                </Show>
                                <For each={extraLines()}>
                                  {(line) => <span class="wpr-rev-card-state">{line}</span>}
                                </For>
                                <Show when={reviewer.dismissed}>
                                  {(dismissed) => (
                                    <span class="wpr-rev-card-state">
                                      <span class="wpr-rev-glyph" data-state="dismissed" aria-hidden="true">
                                        {reviewerIcon(dismissed().previous ?? "dismissed")}
                                      </span>
                                      {reviewerAge(
                                        ctx.t(
                                          dismissed().previous === "approved"
                                            ? "pr.reviewer.dismissedApproval"
                                            : dismissed().previous === "changes"
                                              ? "pr.reviewer.dismissedChanges"
                                              : "pr.reviewer.dismissed",
                                        ),
                                        dismissed().at,
                                      )}
                                    </span>
                                  )}
                                </Show>
                                <Show when={reviewer.codeOwnerFor}>
                                  {(teams) => (
                                    <span class="wpr-rev-card-state">
                                      {ctx.t("pr.reviewer.codeOwnerFor", { teams: teams().join(", ") })}
                                    </span>
                                  )}
                                </Show>
                                <Show when={reviewer.url}>
                                  <span class="wpr-rev-card-hint">{ctx.t("pr.reviewer.open")}</span>
                                </Show>
                              </span>
                            )
                            const content = (
                              <>
                                {mark(reviewerMark(reviewer))}
                                <span>{reviewer.login}</span>
                              </>
                            )
                            return (
                              <ui.Tooltip value={card} placement="bottom">
                                <Show when={reviewer.url} fallback={<span class="wpr-rev-inline">{content}</span>}>
                                  {(url) => (
                                    <button
                                      type="button"
                                      class="wpr-rev-inline wpr-rev-link"
                                      aria-label={`${reviewer.name || reviewer.login}, ${status()}`}
                                      onClick={() => ctx.system.openExternal(url())}
                                    >
                                      {content}
                                    </button>
                                  )}
                                </Show>
                              </ui.Tooltip>
                            )
                          }}
                        </For>
                      </span>
                    </Show>
                    <Show when={currentPr().reviewers.length > 0 && narrow()}>
                      <div
                        class="wpr-revs-summary"
                        onFocusOut={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setReviewersOpen(false)
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== "Escape" || !reviewersOpen()) return
                          event.stopPropagation()
                          setReviewersOpen(false)
                          reviewersButton?.focus({ preventScroll: true })
                        }}
                      >
                        <button
                          ref={reviewersButton}
                          type="button"
                          class="wpr-revs-summary-button"
                          aria-haspopup="menu"
                          aria-expanded={reviewersOpen()}
                          title={summaryLabel(currentPr().reviewers)}
                          aria-label={`${ctx.t("pr.reviewers")}: ${summaryLabel(currentPr().reviewers)}`}
                          onClick={(event) => {
                            // The summary sits wherever the author line wraps it, so the menu shifts left as far as it
                            // must to stay inside the header.
                            const head = event.currentTarget.closest(".wpr-head")?.getBoundingClientRect()
                            const button = event.currentTarget.getBoundingClientRect()
                            if (head) {
                              const width = Math.min(REVIEWERS_MENU_WIDTH, head.width - 16)
                              const overflow = button.left + width - (head.right - 8)
                              const left = -Math.max(0, Math.min(overflow, button.left - head.left - 8))
                              setReviewersMenuBox({ left, width })
                            }
                            setReviewersOpen((open) => !open)
                          }}
                        >
                          <For each={reviewerSummary(currentPr().reviewers)}>
                            {(part) => (
                              <span class="wpr-revs-count">
                                {reviewerGlyph(part.kind)}
                                {part.count}
                              </span>
                            )}
                          </For>
                        </button>
                        <Show when={reviewersOpen()}>
                          <div
                            class="wpr-menu wpr-revs-menu"
                            style={{ left: `${reviewersMenuBox().left}px`, width: `${reviewersMenuBox().width}px` }}
                            role="menu"
                            aria-label={ctx.t("pr.reviewers")}
                          >
                            <For each={reviewersByUrgency(currentPr().reviewers)}>
                              {(reviewer) => (
                                <button
                                  type="button"
                                  role="menuitem"
                                  class="wpr-revs-menu-row"
                                  disabled={!reviewer.url}
                                  onClick={() => {
                                    setReviewersOpen(false)
                                    if (reviewer.url) ctx.system.openExternal(reviewer.url)
                                  }}
                                >
                                  {reviewerGlyph(reviewerMark(reviewer), reviewer)}
                                  <span class="wpr-revs-menu-name">{reviewer.login}</span>
                                  <span class="wpr-revs-menu-state">{reviewerText(reviewerStatus(reviewer))}</span>
                                </button>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>
                    </Show>
                  </div>
                </div>
              </header>

              <Show when={blockerSummary().length > 0}>
                <div class="wpr-blockers">
                  <Show when={blockerSummary().length > 1}>
                    <button
                      type="button"
                      class="wpr-blocker-summary"
                      aria-expanded={blockersOpen()}
                      onClick={() => setBlockersOpen((open) => !open)}
                    >
                      <span
                        class="wpr-dot"
                        data-state={blockerSummary().some((item) => item.severe) ? "changes" : "pending"}
                      />
                      <span class="wpr-blocker-summary-text">
                        <strong>{ctx.t("pr.blockersSummary", { count: blockerSummary().length })}</strong>
                        <span class="wpr-meta-sep" aria-hidden="true">
                          {" "}
                          ·{" "}
                        </span>
                        <span>
                          {blockerSummary()
                            .map((item) => item.label)
                            .join(", ")}
                        </span>
                      </span>
                      <ui.Icon name={blockersOpen() ? "chevron-down" : "chevron-right"} size="small" />
                    </button>
                  </Show>
                  <Show when={blockerSummary().length === 1 || blockersOpen()}>
                    <Show when={loadError()}>
                      {(err) => (
                        <div class="wpr-blocker-row">
                          <span class="wpr-dot" data-state="changes" />
                          <span class="wpr-blocker-text">{errorMessage(err())}</span>
                          <ui.Button
                            size="small"
                            variant="ghost"
                            icon="refresh"
                            disabled={loading()}
                            onClick={() => void load()}
                          >
                            {ctx.t("pr.retry")}
                          </ui.Button>
                        </div>
                      )}
                    </Show>
                    <Show when={wrongBranch()}>
                      {(current) => (
                        <div class="wpr-blocker-row">
                          <span class="wpr-dot" data-state="pending" />
                          <span class="wpr-blocker-text">
                            {ctx.t("pr.otherBranchShort", { current: current(), branch: currentPr().branch })}
                          </span>
                          <Show when={!otherRepo()}>
                            <ui.Button
                              size="small"
                              variant="ghost"
                              onClick={() =>
                                deps.checkoutBranch(props.directory, currentPr().localBranch || currentPr().branch)
                              }
                            >
                              {ctx.t("pr.checkout")}
                            </ui.Button>
                          </Show>
                        </div>
                      )}
                    </Show>
                    <Show when={unpulled()}>
                      {(state) => (
                        <div class="wpr-blocker-row">
                          <span class="wpr-dot" data-state="pending" />
                          <span class="wpr-blocker-text">
                            {state().count > 0 ? ctx.plural("pr.unpulled", state().count) : ctx.t("pr.unpulledUnknown")}
                          </span>
                          <ui.Button size="small" variant="ghost" onClick={() => deps.pull(props.directory)}>
                            {ctx.t("git.pull")}
                          </ui.Button>
                        </div>
                      )}
                    </Show>
                    <Show when={behindBase()}>
                      <div class="wpr-blocker-row">
                        <span class="wpr-dot" data-state="pending" />
                        <span class="wpr-blocker-text">{ctx.t("pr.behindNotice", { base: currentPr().base })}</span>
                        <Show when={currentPr().canUpdateBranch && currentPr().id && currentPr().headSha}>
                          <div
                            class="wpr-update-split"
                            onFocusOut={(event) => {
                              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                                setUpdateMenuOpen(false)
                            }}
                            onKeyDown={(event) => {
                              if (event.key !== "Escape" || !updateMenuOpen()) return
                              event.stopPropagation()
                              setUpdateMenuOpen(false)
                            }}
                          >
                            <ui.Tooltip
                              value={ctx.t(
                                updateMethod() === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint",
                                { base: currentPr().base },
                              )}
                            >
                              <ui.Button
                                size="small"
                                variant="ghost"
                                icon="refresh"
                                class="wpr-update-main"
                                busy={updatingBranch()}
                                disabled={updatingBranch()}
                                onClick={() => void updateBranch(currentPr())}
                              >
                                {ctx.t(updateMethod() === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge")}
                              </ui.Button>
                            </ui.Tooltip>
                            <button
                              ref={updateCaret}
                              type="button"
                              class="wpr-update-caret"
                              disabled={updatingBranch()}
                              aria-label={ctx.t("pr.updateMethod")}
                              aria-haspopup="menu"
                              aria-expanded={updateMenuOpen()}
                              onClick={() => setUpdateMenuOpen((open) => !open)}
                            >
                              <ui.Icon name="chevron-down" size="small" />
                            </button>
                            <Show when={updateMenuOpen()}>
                              <div class="wpr-menu wpr-update-menu" role="menu" aria-label={ctx.t("pr.updateMethod")}>
                                <For each={["merge", "rebase"] as const}>
                                  {(value) => (
                                    <button
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={updateMethod() === value}
                                      class="wpr-merge-option"
                                      onClick={(event) => {
                                        deps.setUpdateMethod(currentPr().repo, value)
                                        setUpdateMenuOpen(false)
                                        if (event.detail === 0) updateCaret?.focus({ preventScroll: true })
                                      }}
                                    >
                                      <span class="wpr-merge-option-check">
                                        <Show when={updateMethod() === value}>
                                          <ui.Icon name="check-small" size="small" />
                                        </Show>
                                      </span>
                                      <span class="wpr-merge-option-text">
                                        <span class="wpr-merge-option-label">
                                          {ctx.t(value === "rebase" ? "pr.updateWithRebase" : "pr.updateWithMerge")}
                                        </span>
                                        <span class="wpr-merge-option-hint">
                                          {ctx.t(
                                            value === "rebase" ? "pr.updateWithRebaseHint" : "pr.updateWithMergeHint",
                                            { base: currentPr().base },
                                          )}
                                        </span>
                                      </span>
                                    </button>
                                  )}
                                </For>
                              </div>
                            </Show>
                          </div>
                        </Show>
                        <ui.Tooltip value={ctx.t("pr.askMergeBaseHint")}>
                          <ui.Button
                            size="small"
                            variant="ghost"
                            icon="edit"
                            disabled={!canAsk()}
                            onClick={() => mergeBase(currentPr())}
                          >
                            {ctx.t("pr.askMergeBase")}
                          </ui.Button>
                        </ui.Tooltip>
                      </div>
                    </Show>
                    <Show when={currentPr().mergeable === "CONFLICTING" && !closedOrMerged()}>
                      <div class="wpr-blocker-row">
                        <span class="wpr-dot" data-state="changes" />
                        <span class="wpr-blocker-text">{ctx.t("pr.conflictNotice", { base: currentPr().base })}</span>
                        <ui.Button
                          size="small"
                          variant="ghost"
                          icon="edit"
                          disabled={!canAsk()}
                          onClick={() => fixConflicts(currentPr())}
                        >
                          {ctx.t("pr.fixConflicts")}
                        </ui.Button>
                      </div>
                    </Show>
                    <Show when={unsuccessfulCount() > 0 && !closedOrMerged()}>
                      <div class="wpr-blocker-row">
                        <span class="wpr-dot" data-state="changes" />
                        <button type="button" class="wpr-blocker-link" onClick={() => switchTab("checks")}>
                          {failingChecks().length > 0
                            ? ctx.plural("pr.checksFailing", failingChecks().length, {
                                passed: passingChecks().length,
                                total: currentPr().checkItems.length,
                              })
                            : ctx.plural("pr.checksCancelled", cancelledChecks().length, {
                                passed: passingChecks().length,
                                total: currentPr().checkItems.length,
                              })}
                        </button>
                        <Show when={failingChecks().length > 0}>
                          <ui.Tooltip value={ctx.t("pr.fixCiHint")}>
                            <ui.Button
                              size="small"
                              variant="ghost"
                              icon="edit"
                              disabled={!canAsk()}
                              onClick={() => fixCi(currentPr(), failingChecks())}
                            >
                              {ctx.t("pr.fixCi")}
                            </ui.Button>
                          </ui.Tooltip>
                        </Show>
                      </div>
                    </Show>
                    <Show when={currentPr().draft && !closedOrMerged()}>
                      <div class="wpr-blocker-row">
                        <span class="wpr-dot" data-state="draft" />
                        <span class="wpr-blocker-text">{ctx.t("pr.draftNotice")}</span>
                        <ui.Button
                          size="small"
                          variant="ghost"
                          disabled={markingReady()}
                          onClick={() => void markReady(currentPr())}
                        >
                          {ctx.t("pr.markReady")}
                        </ui.Button>
                      </div>
                    </Show>
                  </Show>
                </div>
              </Show>

              <nav class="wpr-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab() === "threads"}
                  class="wpr-tab"
                  data-active={activeTab() === "threads" ? "" : undefined}
                  title={narrow() ? ctx.t("pr.tab.threads") : undefined}
                  onClick={() => switchTab("threads")}
                >
                  <Show when={freshThreadCount() > 0 || yourTurnCount() > 0}>
                    <span
                      class="wpr-dot"
                      data-state="new"
                      title={
                        yourTurnCount() > 0
                          ? ctx.plural("prs.waitingForYou", yourTurnCount())
                          : ctx.t("pr.newThreadComments")
                      }
                    />
                  </Show>
                  <ui.Icon name={deps.icons.threads} size="small" class="wpr-tab-icon" />
                  <span class="wpr-tab-label">{ctx.t("pr.tab.threads")}</span>
                  <span class="wpr-tab-count">{unresolvedThreads().length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab() === "conversation"}
                  class="wpr-tab"
                  data-active={activeTab() === "conversation" ? "" : undefined}
                  title={
                    [
                      narrow() ? ctx.t("pr.tab.conversation") : "",
                      unreadComments().length > 0
                        ? ctx.t("pr.readProgress", {
                            read: conversation().length - unreadComments().length,
                            total: conversation().length,
                          })
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ") || undefined
                  }
                  onClick={() => switchTab("conversation")}
                >
                  <Show when={unreadComments().length > 0}>
                    <Show when={unreadWarning()} fallback={<span class="wpr-dot" data-state="new" />}>
                      <span class="wpr-dot" data-state="changes" title={ctx.t("pr.unreadWarning")} />
                    </Show>
                  </Show>
                  <ui.Icon name="comment" size="small" class="wpr-tab-icon" />
                  <span class="wpr-tab-label">{ctx.t("pr.tab.conversation")}</span>
                  <Show when={conversation().length > 0}>
                    <span class="wpr-tab-count">
                      <Show when={unreadComments().length > 0} fallback={conversation().length}>
                        {conversation().length - unreadComments().length}/{conversation().length}
                      </Show>
                    </span>
                  </Show>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab() === "checks"}
                  class="wpr-tab"
                  data-active={activeTab() === "checks" ? "" : undefined}
                  title={narrow() ? ctx.t("pr.tab.checks") : undefined}
                  onClick={() => switchTab("checks")}
                >
                  <Show when={hasNonPassingChecks()}>
                    <Show
                      when={unsuccessfulCount() > 0}
                      fallback={<span class="wts-spinner wpr-tab-spinner" title={ctx.t("prs.checksRunning")} />}
                    >
                      <span class="wpr-dot" data-state="changes" />
                    </Show>
                  </Show>
                  <ui.Icon name="circle-check" size="small" class="wpr-tab-icon" />
                  <span class="wpr-tab-label">{ctx.t("pr.tab.checks")}</span>
                  <Show when={currentPr().checkItems.length > 0}>
                    <span class="wpr-tab-count">
                      {passingChecks().length}/{currentPr().checkItems.length}
                    </span>
                  </Show>
                </button>
                <Show when={currentPr().description?.trim()}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab() === "description"}
                    class="wpr-tab"
                    data-active={activeTab() === "description" ? "" : undefined}
                    title={narrow() ? ctx.t("pr.description") : undefined}
                    onClick={() => switchTab("description")}
                  >
                    <ui.Icon name="file-document" size="small" class="wpr-tab-icon" />
                    <span class="wpr-tab-label">{ctx.t("pr.description")}</span>
                  </button>
                </Show>
              </nav>

              <Show when={activeTab() === "threads" && (showThreadBar() || fresh().size > 0 || railAvailable())}>
                <div class="wpr-thread-bar" ref={observeThreadBar}>
                  <Show when={shownChips().length > 0}>
                    <span class="wpr-thread-chips" role="group" aria-label={ctx.t("pr.filter.label")}>
                      <For each={shownChips()}>
                        {(group, index) => (
                          <ui.Tooltip
                            value={
                              index() < shownChips().length - foldedChips()
                                ? ctx.t(`pr.filter.${group}Hint`)
                                : `${ctx.t(`pr.filter.${group}`)}: ${ctx.t(`pr.filter.${group}Hint`)}`
                            }
                          >
                            <button
                              type="button"
                              class="wpr-chip"
                              data-group={group}
                              data-empty={groupCount()[group] === 0 ? "" : undefined}
                              aria-pressed={groupsShown().has(group)}
                              aria-label={`${ctx.t(`pr.filter.${group}`)}, ${groupCount()[group]}`}
                              onClick={() => toggleGroup(group)}
                            >
                              <span class="wpr-chip-mark" aria-hidden="true">
                                {group === "resolved" ? "✓" : ""}
                              </span>
                              <Show when={index() < shownChips().length - foldedChips()}>
                                <span class="wpr-chip-label">{ctx.t(`pr.filter.${group}`)}</span>
                              </Show>
                              <span class="wpr-chip-count">{groupCount()[group]}</span>
                            </button>
                          </ui.Tooltip>
                        )}
                      </For>
                    </span>
                  </Show>
                  <Show when={visibleOpenThreads().length > 1}>
                    <Show when={!closedOrMerged()}>
                      <ui.Tooltip value={ctx.t(allOpenShown() ? "pr.fixAllHint" : "pr.fixShownHint")}>
                        <ui.Button
                          size="small"
                          variant="ghost"
                          icon="edit"
                          disabled={!canAsk()}
                          onClick={() => ask(currentPr(), visibleOpenThreads(), "fix")}
                        >
                          {allOpenShown()
                            ? ctx.t("pr.fixAll")
                            : ctx.t("pr.fixShown", { count: visibleOpenThreads().length })}
                        </ui.Button>
                      </ui.Tooltip>
                    </Show>
                    <ui.Tooltip value={ctx.t(allOpenShown() ? "pr.askAllHint" : "pr.askShownHint")}>
                      <ui.Button
                        size="small"
                        variant="ghost"
                        icon="comment"
                        disabled={!canAsk()}
                        onClick={() => ask(currentPr(), visibleOpenThreads())}
                      >
                        {allOpenShown()
                          ? ctx.t("pr.askAll")
                          : ctx.t("pr.askShown", { count: visibleOpenThreads().length })}
                      </ui.Button>
                    </ui.Tooltip>
                  </Show>
                  <Show when={fresh().size > 0}>
                    <ui.Button size="small" variant="ghost" icon="check" onClick={markSeen}>
                      {ctx.t("pr.markSeen")}
                    </ui.Button>
                  </Show>
                  <Show when={railAvailable()}>
                    <span class="wpr-rail-toggle">
                      <ui.Tooltip value={ctx.t(deps.filesRail.shown() ? "pr.hideFilesRail" : "pr.showFilesRail")}>
                        <ui.IconButton
                          icon={deps.filesRail.shown() ? "file-tree-active" : "file-tree"}
                          size="small"
                          variant="ghost-muted"
                          pressed={deps.filesRail.shown()}
                          label={ctx.t(deps.filesRail.shown() ? "pr.hideFilesRail" : "pr.showFilesRail")}
                          onClick={() => deps.filesRail.set(!deps.filesRail.shown())}
                        />
                      </ui.Tooltip>
                    </span>
                  </Show>
                </div>
              </Show>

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
                  <Show when={activeTab() === "conversation"}>
                    <section class="wpr-convo-section">
                      <div class="wpr-tab-head">
                        <Show when={unreadComments().length > 0}>
                          <ui.Button size="small" variant="ghost" icon="check" onClick={markAllRead}>
                            {ctx.t("pr.markAllRead")}
                          </ui.Button>
                        </Show>
                        <Show when={!closedOrMerged()}>
                          <ui.Button
                            size="small"
                            variant="ghost"
                            icon="plus"
                            disabled={postingConvo()}
                            onClick={() => {
                              setComposingConvo((open) => !open)
                              setConvoBody("")
                            }}
                          >
                            {ctx.t("pr.addComment")}
                          </ui.Button>
                        </Show>
                      </div>
                      <Show when={composingConvo()}>
                        <div class="wpr-reply-box wpr-convo-compose">
                          <deps.PolishField
                            target={`${currentPr().repo}#${currentPr().number}`}
                            value={convoBody()}
                            onBusyChange={setPolishingConvo}
                            disabled={postingConvo()}
                          >
                            <textarea
                              ref={(el) => queueMicrotask(() => el.focus())}
                              class="wpr-reply-input"
                              placeholder={ctx.t("pr.commentPlaceholder")}
                              value={convoBody()}
                              disabled={postingConvo()}
                              onInput={(event) => setConvoBody(event.currentTarget.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                  event.preventDefault()
                                  setComposingConvo(false)
                                } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                                  event.preventDefault()
                                  void submitPrComment(currentPr())
                                }
                              }}
                            />
                          </deps.PolishField>
                          <div class="wpr-reply-foot">
                            <span class="wpr-spacer" />
                            <button
                              type="button"
                              class="wpr-reply-ghost"
                              disabled={postingConvo()}
                              onClick={() => setComposingConvo(false)}
                            >
                              {ctx.t("pr.cancel")}
                            </button>
                            <button
                              type="button"
                              class="wpr-reply-btn wpr-reply-primary"
                              disabled={postingConvo() || polishingConvo() || !convoBody().trim()}
                              aria-busy={postingConvo()}
                              onClick={() => void submitPrComment(currentPr())}
                            >
                              {ctx.t("pr.postComment")}
                              <SubmitKeys />
                            </button>
                          </div>
                        </div>
                      </Show>
                      <Show when={olderCursors()}>
                        <button
                          type="button"
                          class="wpr-convo-older"
                          disabled={loadingOlder()}
                          aria-busy={loadingOlder()}
                          onClick={() => void loadOlder()}
                        >
                          {ctx.t("pr.loadOlder")}
                        </button>
                      </Show>
                      <Show
                        when={conversation().length > 0}
                        fallback={<p class="wpr-muted wpr-empty-tab">{ctx.t("pr.noConversation")}</p>}
                      >
                        <For each={conversation()}>
                          {(comment) => {
                            const state = () => readState(comment)
                            const isEditing = () => editing()?.id === comment.id
                            const folded = () => state() === "read" && !openRead[comment.id] && !isEditing()
                            const warning = () => !!warningKind(comment.body, comment.isBot)
                            const foldedRow = (ref?: (el: HTMLElement) => void) => (
                              <button
                                type="button"
                                ref={ref}
                                class="wpr-convo-row"
                                title={ctx.t("pr.expandComment")}
                                onClick={() => setOpenRead(comment.id, true)}
                              >
                                <Avatar login={comment.author} url={comment.avatarUrl} />
                                <span class="wpr-author">{comment.author}</span>
                                <Show when={comment.isBot}>
                                  <span class="wpr-role-tag" data-kind="bot">
                                    {ctx.t("pr.bot")}
                                  </span>
                                </Show>
                                <Show when={comment.role}>{(role) => <span class="wpr-role-tag">{role()}</span>}</Show>
                                <Show when={warning()}>
                                  <span class="wpr-tag" data-kind="warning">
                                    {ctx.t("pr.warning")}
                                  </span>
                                </Show>
                                <span class="wpr-convo-row-text">{firstLine(comment.body)}</span>
                                <span class="wpr-convo-row-age">{relative(comment.created, now())}</span>
                              </button>
                            )
                            return (
                              <Show
                                when={!folded()}
                                fallback={
                                  <Show
                                    when={canEditComment(comment)}
                                    fallback={foldedRow((el) => convoItems.set(comment.id, el))}
                                  >
                                    {/* A sibling of the row, since a button can't hold another button. */}
                                    <div ref={(el) => convoItems.set(comment.id, el)} class="wpr-convo-fold">
                                      {foldedRow()}
                                      <ui.Tooltip value={ctx.t("pr.editComment")}>
                                        <ui.IconButton
                                          icon="pencil-line"
                                          size="small"
                                          variant="ghost-muted"
                                          label={ctx.t("pr.editComment")}
                                          onClick={() => void startEdit(comment)}
                                        />
                                      </ui.Tooltip>
                                    </div>
                                  </Show>
                                }
                              >
                                <article
                                  ref={(el) => convoItems.set(comment.id, el)}
                                  class="wpr-convo-item"
                                  classList={{
                                    "wpr-convo-unread": state() !== "read",
                                    "wpr-convo-warning": warning(),
                                    "wpr-flash": flashId() === comment.id,
                                  }}
                                >
                                  <div class="wpr-comment-head">
                                    <Avatar login={comment.author} url={comment.avatarUrl} />
                                    <span class="wpr-author">{comment.author}</span>
                                    <Show when={comment.author === currentPr().author}>
                                      <span class="wpr-role-tag">{ctx.t("pr.author")}</span>
                                    </Show>
                                    <Show when={comment.isBot}>
                                      <span class="wpr-role-tag" data-kind="bot">
                                        {ctx.t("pr.bot")}
                                      </span>
                                    </Show>
                                    <Show when={comment.role}>
                                      {(role) => <span class="wpr-role-tag">{role()}</span>}
                                    </Show>
                                    <a
                                      href={comment.url}
                                      class="wpr-link-muted"
                                      title={ctx.t("pr.openCommentOnGitHub")}
                                      onClick={(event) => {
                                        event.preventDefault()
                                        ctx.system.openExternal(comment.url)
                                      }}
                                    >
                                      {relative(comment.created, now())} ↗
                                    </a>
                                    <Show when={warningKind(comment.body, comment.isBot)}>
                                      <span class="wpr-tag" data-kind="warning">
                                        {ctx.t("pr.warning")}
                                      </span>
                                    </Show>
                                    <Show when={state() === "edited"}>
                                      <ui.Tooltip
                                        value={
                                          relative(comment.edited ?? 0, now()) === "now"
                                            ? ctx.t("pr.editedJustNow")
                                            : ctx.t("pr.editedHint", { age: relative(comment.edited ?? 0, now()) })
                                        }
                                      >
                                        <span class="wpr-tag" data-kind="new">
                                          {ctx.t("pr.edited")}
                                        </span>
                                      </ui.Tooltip>
                                    </Show>
                                    <CommentTools pr={currentPr()} comment={comment} />
                                    <Show when={state() === "read" && !isEditing()}>
                                      <span class="wpr-convo-read">
                                        <ui.Tooltip value={ctx.t("pr.collapseComment")}>
                                          <ui.IconButton
                                            icon={deps.icons.fold}
                                            size="small"
                                            variant="ghost-muted"
                                            label={ctx.t("pr.collapseComment")}
                                            onClick={() => setOpenRead(comment.id, false)}
                                          />
                                        </ui.Tooltip>
                                      </span>
                                    </Show>
                                  </div>
                                  <Show
                                    when={!isEditing()}
                                    fallback={<CommentEditor pr={currentPr()} comment={comment} />}
                                  >
                                    <CommentBody
                                      id={`c:${comment.id}`}
                                      body={comment.body}
                                      isBot={comment.isBot}
                                      onTask={
                                        comment.canEdit
                                          ? async (index, checked) => {
                                              // Ticking a box edits the comment; one already read stays read.
                                              const wasRead = readState(comment) === "read"
                                              const ok = await toggleTask(comment, index, checked)
                                              const updated = conversation().find((item) => item.id === comment.id)
                                              if (ok && wasRead && updated) setRead(updated, true)
                                              return ok
                                            }
                                          : undefined
                                      }
                                    />
                                    <div class="wpr-convo-foot">
                                      <Show
                                        when={state() === "read"}
                                        fallback={
                                          <ui.Button
                                            size="small"
                                            variant="ghost"
                                            icon="check"
                                            onClick={() => setRead(comment, true)}
                                          >
                                            {ctx.t("pr.markRead")}
                                          </ui.Button>
                                        }
                                      >
                                        <Show when={!isOwn(comment)}>
                                          <ui.Button
                                            size="small"
                                            variant="ghost"
                                            onClick={() => setRead(comment, false)}
                                          >
                                            {ctx.t("pr.markUnread")}
                                          </ui.Button>
                                        </Show>
                                      </Show>
                                      <Show when={!closedOrMerged() && !comment.isBot}>
                                        <ui.Tooltip value={ctx.t("pr.fixConvoHint")}>
                                          <ui.Button
                                            size="small"
                                            variant="ghost"
                                            icon="edit"
                                            disabled={!canAsk()}
                                            onClick={() => askConversation(currentPr(), comment, "fix")}
                                          >
                                            {ctx.t("pr.fixOne")}
                                          </ui.Button>
                                        </ui.Tooltip>
                                      </Show>
                                      <ui.Tooltip value={ctx.t("pr.askConvoHint")}>
                                        <ui.Button
                                          size="small"
                                          variant="ghost"
                                          icon="comment"
                                          disabled={!canAsk()}
                                          onClick={() => askConversation(currentPr(), comment, "assess")}
                                        >
                                          {ctx.t("pr.askOne")}
                                        </ui.Button>
                                      </ui.Tooltip>
                                      <ui.Tooltip value={ctx.t("pr.attachConvoHint")}>
                                        <ui.Button
                                          size="small"
                                          variant="ghost"
                                          icon="outline-quote"
                                          disabled={!canAttach()}
                                          onClick={() => attachConversation(currentPr(), comment)}
                                        >
                                          {ctx.t("pr.attach")}
                                        </ui.Button>
                                      </ui.Tooltip>
                                    </div>
                                  </Show>
                                </article>
                              </Show>
                            )
                          }}
                        </For>
                      </Show>
                    </section>
                  </Show>
                  <Show when={activeTab() === "threads"}>
                    <Show when={groupedThreads().length > 0} fallback={<ThreadsEmpty />}>
                      <For each={orderedThreads()}>
                        {(thread) => {
                          const id = thread.id
                          const path = thread.path
                          const badge = badgeOf(path)
                          const parts = splitPath(path)
                          const collapsed = () => !!collapsedThreads[id]
                          const toggleCollapsed = () => {
                            if (!collapsed()) markThreadsSeen([thread])
                            setCollapsedThreads(id, !collapsed())
                          }
                          const isNewThread = () =>
                            !thread.resolved && !thread.earlier && freshIn(thread) === thread.comments.length
                          // An outdated thread's line is where GitHub maps it in the latest code, not the line it was
                          // written on, so only current threads copy as path:line.
                          const copyTarget = () => (thread.line && !thread.outdated ? `${path}:${thread.line}` : path)

                          const renderComment = (comment: ReviewComment, bodyId: string) => (
                            <div
                              class="wpr-comment"
                              classList={{ "wpr-comment-new": !thread.resolved && fresh().has(comment.url) }}
                            >
                              <div class="wpr-comment-head">
                                <Avatar login={comment.author} url={comment.avatarUrl} />
                                <span class="wpr-author">{comment.author}</span>
                                <Show when={comment.author === currentPr().author}>
                                  <span class="wpr-role-tag">{ctx.t("pr.author")}</span>
                                </Show>
                                <Show when={comment.isBot}>
                                  <span class="wpr-role-tag" data-kind="bot">
                                    {ctx.t("pr.bot")}
                                  </span>
                                </Show>
                                <a
                                  href={comment.url}
                                  class="wpr-link-muted"
                                  title={ctx.t("pr.openCommentOnGitHub")}
                                  onClick={(event) => {
                                    event.preventDefault()
                                    markCommentsSeen([comment.url])
                                    ctx.system.openExternal(comment.url)
                                  }}
                                >
                                  {relative(comment.created, now())} ↗
                                </a>
                                <Show when={!thread.resolved && fresh().has(comment.url)}>
                                  <span class="wpr-tag" data-kind="new">
                                    {ctx.t("pr.new")}
                                  </span>
                                </Show>
                                <CommentTools pr={currentPr()} comment={comment} />
                              </div>
                              <Show
                                when={editing()?.id !== comment.id}
                                fallback={<CommentEditor pr={currentPr()} comment={comment} />}
                              >
                                <CommentBody
                                  id={bodyId}
                                  body={comment.body}
                                  isBot={comment.isBot}
                                  onExpand={() => markCommentsSeen([comment.url])}
                                  onTask={
                                    comment.canEdit
                                      ? (index, checked) => toggleTask(comment, index, checked)
                                      : undefined
                                  }
                                  suggestion={suggestionContext(currentPr(), thread, comment)}
                                />
                              </Show>
                            </div>
                          )
                          const renderThreadContent = () => {
                            const busy = () => !!busyThreads[thread.id]
                            return (
                              <div
                                ref={(el) => threadEls.set(thread.id, el)}
                                class="wpr-subthread"
                                classList={{ "wpr-flash": flashId() === thread.id }}
                              >
                                <Hunk path={thread.path} diffHunk={thread.diffHunk} />
                                <For each={thread.comments}>
                                  {(comment, index) => (
                                    <>
                                      {renderComment(comment, `t:${thread.id}:${index()}`)}
                                      <Show when={index() === 0 && thread.earlier}>
                                        <Show when={canLoadEarlier(thread)}>
                                          <button
                                            type="button"
                                            class="wpr-convo-older wpr-thread-earlier"
                                            disabled={!!earlierOf(thread)?.loading}
                                            aria-busy={!!earlierOf(thread)?.loading}
                                            onClick={() => void loadEarlier(thread)}
                                          >
                                            {ctx.plural("pr.loadEarlierReplies", earlierLeft(thread))}
                                          </button>
                                        </Show>
                                        <For each={earlierOf(thread)?.comments ?? []}>
                                          {(earlierComment) =>
                                            renderComment(earlierComment, `t:${thread.id}:e:${earlierComment.id}`)
                                          }
                                        </For>
                                      </Show>
                                    </>
                                  )}
                                </For>

                                <Show when={replyingId() === thread.id}>
                                  <div class="wpr-reply-box">
                                    <deps.PolishField
                                      target={thread.id}
                                      value={replyBody()}
                                      disabled={busy()}
                                      onBusyChange={setPolishingReply}
                                    >
                                      <textarea
                                        ref={(el) => queueMicrotask(() => el.focus())}
                                        class="wpr-reply-input"
                                        placeholder={ctx.t("pr.replyPlaceholder")}
                                        value={replyBody()}
                                        disabled={busy()}
                                        onInput={(event) => setReplyBody(event.currentTarget.value)}
                                        onKeyDown={(event) => {
                                          if (event.key === "Escape") {
                                            event.preventDefault()
                                            setReplyingId(undefined)
                                          } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                                            event.preventDefault()
                                            void submitReply(currentPr(), thread, false)
                                          }
                                        }}
                                      />
                                    </deps.PolishField>
                                    <div class="wpr-reply-foot">
                                      <span class="wpr-spacer" />
                                      <button
                                        type="button"
                                        class="wpr-reply-ghost"
                                        disabled={busy()}
                                        onClick={() => setReplyingId(undefined)}
                                      >
                                        {ctx.t("pr.cancel")}
                                      </button>
                                      <Show when={!thread.resolved}>
                                        <button
                                          type="button"
                                          class="wpr-reply-btn"
                                          disabled={busy() || polishingReply() || !replyBody().trim()}
                                          aria-busy={replySending() === "resolve" && busy()}
                                          onClick={() => void submitReply(currentPr(), thread, true)}
                                        >
                                          {ctx.t("pr.replyAndResolve")}
                                        </button>
                                      </Show>
                                      <button
                                        type="button"
                                        class="wpr-reply-btn wpr-reply-primary"
                                        disabled={busy() || polishingReply() || !replyBody().trim()}
                                        aria-busy={replySending() === "post" && busy()}
                                        onClick={() => void submitReply(currentPr(), thread, false)}
                                      >
                                        {ctx.t("pr.postReply")}
                                        <SubmitKeys />
                                      </button>
                                    </div>
                                  </div>
                                </Show>

                                <div class="wpr-thread-foot">
                                  <Show when={!thread.resolved}>
                                    <Show when={thread.replyTo > 0}>
                                      <ui.Button
                                        size="small"
                                        variant="ghost"
                                        icon="bubble-5"
                                        disabled={busy()}
                                        onClick={() => {
                                          if (replyingId() === thread.id) {
                                            setReplyingId(undefined)
                                          } else {
                                            markThreadsSeen([thread])
                                            setReplyingId(thread.id)
                                            setReplyBody("")
                                          }
                                        }}
                                      >
                                        {ctx.t("pr.replyShort")}
                                      </ui.Button>
                                    </Show>
                                    <ui.Button
                                      size="small"
                                      variant="ghost"
                                      icon="check"
                                      disabled={busy()}
                                      onClick={() => void toggleResolve(thread)}
                                    >
                                      {ctx.t("pr.resolveShort")}
                                    </ui.Button>
                                    {/* Your own reply first, then the agent actions, all in one group under the thread. */}
                                    <span class="wpr-foot-sep" aria-hidden="true" />
                                  </Show>
                                  <Show when={thread.resolved}>
                                    <ui.Button
                                      size="small"
                                      variant="ghost"
                                      icon="arrow-undo-down"
                                      disabled={busy()}
                                      onClick={() => void toggleResolve(thread)}
                                    >
                                      {ctx.t("pr.unresolveShort")}
                                    </ui.Button>
                                    <span class="wpr-foot-sep" aria-hidden="true" />
                                  </Show>
                                  <Show when={!closedOrMerged() && !thread.resolved}>
                                    <ui.Tooltip value={ctx.t("pr.fixOneHint")}>
                                      <ui.Button
                                        size="small"
                                        variant="ghost"
                                        icon="edit"
                                        disabled={!canAsk()}
                                        onClick={() => ask(currentPr(), [thread], "fix")}
                                      >
                                        {ctx.t("pr.fixOne")}
                                      </ui.Button>
                                    </ui.Tooltip>
                                  </Show>
                                  <ui.Tooltip value={ctx.t("pr.askOneHint")}>
                                    <ui.Button
                                      size="small"
                                      variant="ghost"
                                      icon="comment"
                                      disabled={!canAsk()}
                                      onClick={() => ask(currentPr(), [thread])}
                                    >
                                      {ctx.t("pr.askOne")}
                                    </ui.Button>
                                  </ui.Tooltip>
                                  <ui.Tooltip value={ctx.t("pr.attachHint")}>
                                    <ui.Button
                                      size="small"
                                      variant="ghost"
                                      icon="outline-quote"
                                      disabled={!canAttach()}
                                      onClick={() => attachThread(currentPr(), thread)}
                                    >
                                      {ctx.t("pr.attach")}
                                    </ui.Button>
                                  </ui.Tooltip>
                                </div>
                              </div>
                            )
                          }

                          return (
                            <section
                              class="wpr-thread"
                              classList={{
                                "wpr-thread-new": isNewThread(),
                                "wpr-thread-resolved": thread.resolved,
                                "wpr-thread-collapsed": collapsed(),
                              }}
                              ref={(el) => {
                                threadSections.set(id, el)
                                onCleanup(() => {
                                  if (threadSections.get(id) === el) threadSections.delete(id)
                                })
                              }}
                            >
                              <div
                                class="wpr-thread-head"
                                onClick={() => {
                                  setActiveFile(path)
                                  toggleCollapsed()
                                }}
                              >
                                <button
                                  type="button"
                                  class="wpr-thread-collapse"
                                  aria-label={ctx.t(collapsed() ? "changes.expand" : "changes.collapse")}
                                  aria-expanded={!collapsed()}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    toggleCollapsed()
                                  }}
                                >
                                  <ui.Icon name={collapsed() ? "chevron-right" : "chevron-down"} size="small" />
                                </button>
                                <span class="wpr-file-badge" style={{ color: badge.color }}>
                                  {badge.label}
                                </span>
                                <button
                                  type="button"
                                  class="wpr-path-link wpr-mono wpr-path-rtl"
                                  title={ctx.t("pr.openInChanges", { path })}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    deps.openChanges(props.sessionID, snapshotOf(currentPr()), path)
                                  }}
                                >
                                  <bdi>
                                    <span class="wpr-path-dir">{parts.dir}</span>
                                    <span class="wpr-path-file">{parts.name}</span>
                                  </bdi>
                                </button>
                                <span
                                  class="wpr-copy-btn wpr-thread-copy"
                                  data-copied={copiedPath() === id ? "" : undefined}
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <ui.Tooltip
                                    value={ctx.t(copiedPath() === id ? "changes.copied" : "changes.copyPath")}
                                  >
                                    <ui.IconButton
                                      icon={copiedPath() === id ? "check" : "copy"}
                                      size="small"
                                      variant="ghost-muted"
                                      label={ctx.t("changes.copyPath")}
                                      onClick={() => void copyPathValue(id, copyTarget())}
                                    />
                                  </ui.Tooltip>
                                </span>
                                <Show when={deps.openIn?.(props.directory, path)}>
                                  {(action) => (
                                    <span class="wpr-thread-open" onClick={(event) => event.stopPropagation()}>
                                      <ui.Tooltip value={action().label}>
                                        <ui.IconButton
                                          icon={action().icon}
                                          size="small"
                                          variant="ghost-muted"
                                          label={action().label}
                                          onClick={() => action().run()}
                                        />
                                      </ui.Tooltip>
                                    </span>
                                  )}
                                </Show>
                                <Show when={isNewThread()}>
                                  <span class="wpr-tag" data-kind="new">
                                    {ctx.t("pr.newThread")}
                                  </span>
                                </Show>
                                <Show when={yourTurn(thread)}>
                                  <span class="wpr-tag" data-kind="new" title={ctx.t("pr.yourTurnHint")}>
                                    {ctx.t("pr.yourTurn")}
                                  </span>
                                </Show>
                                <Show when={thread.outdated}>
                                  <span class="wpr-tag" data-kind="outdated">
                                    {ctx.t("pr.outdated")}
                                  </span>
                                </Show>
                                <Show when={thread.resolved}>
                                  <span class="wpr-tag" data-kind="open">
                                    {ctx.t("pr.resolved")}
                                  </span>
                                </Show>
                                <Show when={collapsed() && thread.comments[0]}>
                                  <span class="wpr-collapsed-meta">
                                    @{thread.comments[0]!.author} ·{" "}
                                    {ctx.plural(
                                      "pr.commentsCount",
                                      thread.comments.length + (thread.earlier?.count ?? 0),
                                    )}
                                  </span>
                                </Show>
                              </div>

                              <Show when={!collapsed()}>{renderThreadContent()}</Show>
                            </section>
                          )
                        }}
                      </For>
                    </Show>
                  </Show>

                  <Show when={activeTab() === "checks"}>
                    <Show
                      when={currentPr().checkItems.length > 0}
                      fallback={<p class="wpr-muted wpr-empty-tab">{ctx.t("pr.noChecks")}</p>}
                    >
                      <Show
                        when={
                          !closedOrMerged() &&
                          (failingChecks().length > 0 || (canRerun() && rerunnableRuns(false).length > 0))
                        }
                      >
                        <div class="wpr-tab-head">
                          <Show when={failingChecks().length > 0}>
                            <ui.Tooltip value={ctx.t("pr.fixCiHint")}>
                              <ui.Button
                                size="small"
                                variant="ghost"
                                icon="edit"
                                disabled={!canAsk()}
                                onClick={() => fixCi(currentPr(), failingChecks())}
                              >
                                {ctx.t("pr.fixCi")}
                              </ui.Button>
                            </ui.Tooltip>
                          </Show>
                          <Show when={canRerun() && rerunnableRuns(true).length > 0}>
                            <ui.Tooltip value={ctx.t("pr.rerunFailedHint")}>
                              <ui.Button
                                size="small"
                                variant="ghost"
                                icon="refresh"
                                busy={rerunning() === "failed"}
                                disabled={rerunning() !== undefined}
                                onClick={() => void rerun(currentPr(), "failed")}
                              >
                                {ctx.t("pr.rerunFailedChecks")}
                              </ui.Button>
                            </ui.Tooltip>
                          </Show>
                          <Show when={canRerun() && rerunnableRuns(false).length > 0}>
                            <ui.Tooltip value={ctx.t("pr.rerunAllHint")}>
                              <ui.Button
                                size="small"
                                variant="ghost"
                                icon="refresh"
                                busy={rerunning() === "all"}
                                disabled={rerunning() !== undefined}
                                onClick={() => void rerun(currentPr(), "all")}
                              >
                                {ctx.t("pr.rerunAll")}
                              </ui.Button>
                            </ui.Tooltip>
                          </Show>
                        </div>
                      </Show>
                      <div class="wpr-checks-list">
                        <For each={visibleChecks()}>
                          {(check) => (
                            <div class="wpr-check-row">
                              <span class="wpr-check-status" data-status={check.status}>
                                <Show
                                  when={check.status !== "pending"}
                                  fallback={<span class="wts-spinner" title={ctx.t("prs.checksRunning")} />}
                                >
                                  <ui.Icon
                                    name={
                                      check.status === "fail"
                                        ? "circle-x"
                                        : check.status === "cancelled"
                                          ? "circle-ban-sign"
                                          : "circle-check"
                                    }
                                    size="small"
                                  />
                                </Show>
                              </span>
                              <span class="wpr-check-name" title={check.name}>
                                {check.name}
                              </span>
                              <Show when={check.duration !== undefined}>
                                <span class="wpr-check-dur">{formatDuration(check.duration)}</span>
                              </Show>
                              <Show when={canRerunJob(check)}>
                                <ui.Tooltip value={ctx.t("pr.rerunJob")}>
                                  <ui.IconButton
                                    icon="refresh"
                                    size="small"
                                    variant="ghost-muted"
                                    busy={rerunning() === check.jobId}
                                    disabled={rerunning() !== undefined}
                                    label={ctx.t("pr.rerunJob")}
                                    onClick={() => void rerun(currentPr(), check)}
                                  />
                                </ui.Tooltip>
                              </Show>
                              <Show when={check.url}>
                                {(url) => (
                                  <a
                                    href={url()}
                                    class="wpr-link-muted"
                                    onClick={(event) => {
                                      event.preventDefault()
                                      ctx.system.openExternal(url())
                                    }}
                                  >
                                    {ctx.t("pr.logs")} ↗
                                  </a>
                                )}
                              </Show>
                            </div>
                          )}
                        </For>
                        <Show when={hasNonPassingChecks() && passingChecks().length > 0}>
                          <button
                            type="button"
                            class="wpr-passed-toggle"
                            onClick={() => setShowPassedChecks((on) => !on)}
                          >
                            <ui.Icon name={showPassedChecks() ? "chevron-down" : "chevron-right"} size="small" />
                            <span>
                              {ctx.plural(
                                showPassedChecks() ? "pr.hidePassedChecks" : "pr.showPassedChecks",
                                passingChecks().length,
                              )}
                            </span>
                          </button>
                        </Show>
                      </div>
                    </Show>
                  </Show>

                  <Show when={activeTab() === "description"}>
                    <Show
                      when={currentPr().description?.trim()}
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
