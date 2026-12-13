import { Schema } from "effect"
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
  useContext,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { Portal } from "solid-js/web"
import {
  Command,
  ComposerPill,
  createKeyed,
  MenuItem,
  Panel,
  Plugin,
  Slot,
  Store,
  SettingsPage,
  Style,
  TitlebarItem,
  type PanelTab,
  type Persisted,
  type SessionRef,
} from "@opencode/plugin/gui"
import type { OpenCodeClient } from "@opencode/client"
import { type AliasChoice, createAliases } from "./aliases"
import {
  createChangesPanel,
  prChangesTabId,
  prOfChangesTab,
  prRefKey,
  workingMode,
  type PrRef,
  type ScrollSpot,
  type WorkMode,
} from "./changes-panel"
import {
  failureReportText,
  plainGitOutput,
  PUSH_COMMAND,
  type FailurePr,
  type FailureReport,
  type FailureState,
} from "./git-recovery"
import { createPolishField } from "./polish"
import { createScheduler, createShared, type Lane } from "./requests"
import { isMacPlatform } from "./key-hint"
import { DEFAULT_COMMIT_INSTRUCTIONS, EDITABLE_PROMPTS, fillPrompt, type PromptKey, type PromptVars } from "./prompts"
import { createPrPanel, type PrPreview, type PrTabView } from "./pr-panel"
import { asBranchPr, matchesQueue, prKey, prQueue, type PrSource, type QueueItem } from "./pr-queue"
import { LeftSidebarTree } from "./left-sidebar"
import {
  addGroup,
  addToGroup,
  defaultGroupName,
  type FolderGroup,
  GROUP_COLORS,
  type GroupColor,
  groupOf,
  groupSuggestions,
  nextGroupColor,
  withKnownColors,
  pruneGroups,
  removeGroup,
  updateGroup,
  withoutMembers,
} from "./folder-groups"
import { GROUP_ICON_CATEGORIES, groupIconSvg, searchGroupIcons } from "./group-icons"
import { GROUP_ICONS } from "./icons/group/catalog"
import { Loom } from "./rpc"
import { type SessionTextMatch, type SessionTextPreview, type SessionTextResult, type SessionTextSearch } from "./rpc/session-types"
import { type SprintPullRequest, type SprintPullRequests, type SprintTicket, type LinearTeamInfo, type LinearAuth, type LinearSignIn } from "./rpc/linear-types"
import { type AgentPr, type BranchPullRequest, type BranchPullRequests, type PullRequest, type PullRequestDetails, type PullRequests, type PullRequestStatuses, type ReviewCheckout, type ReviewPrItem, type ReviewPrSearch } from "./rpc/github-types"
import { type Changes, type GitBranch, type GitCheck, type GitInfo, type GitResult, GIT_STATE_BATCH_SIZE, GIT_STATUS_PRIORITY, type GitState, type GitWatcher, type RepoHealth } from "./rpc/git-types"
import changelog from "../CHANGELOG.md?raw"
import { changelogForDialog, latestChangelogDate, longDate } from "./changelog"
import changes from "./icons/changes.svg?raw"
import collapseH from "./icons/collapse-h.svg?raw"
import collapseV from "./icons/collapse-v.svg?raw"
import commit from "./icons/commit.svg?raw"
import contextAll from "./icons/context-all.svg?raw"
import contextLess from "./icons/context-less.svg?raw"
import contextMore from "./icons/context-more.svg?raw"
import expandH from "./icons/expand-h.svg?raw"
import filter from "./icons/filter.svg?raw"
import folderOpen from "./icons/folder-open.svg?raw"
import keyboard from "./icons/keyboard.svg?raw"
import openIn from "./icons/open-in.svg?raw"
import pr from "./icons/pr.svg?raw"
import prClosed from "./icons/pr-closed.svg?raw"
import prMerged from "./icons/pr-merged.svg?raw"
import sortNewest from "./icons/sort-newest.svg?raw"
import sortOldest from "./icons/sort-oldest.svg?raw"
import sortPriority from "./icons/sort-priority.svg?raw"
import split from "./icons/split.svg?raw"
import textSearch from "./icons/text-search.svg?raw"
import threads from "./icons/threads.svg?raw"
import changesCss from "./changes.css?inline"
import expandCss from "./expand.css?inline"
import css from "./tree.css?inline"

const SERVER = "sidecar"
const PAGE_SIZE = 100
const MAX_SESSIONS = 400
// OpenCode loads every open session's tab at startup; past about 50 the app is noticeably slower to start and switch.
// It also keeps side tabs and other per-session state for 50 sessions, open tabs first, so staying under 50 leaves
// room for the sessions closed most recently.
const OPEN_SESSION_LIMIT = 45
// A pinned session used within this many days stays loaded ahead of the rest; after that it ranks like any other.
const PINNED_PRIORITY_DAYS = 5
const SNAPSHOT_SESSIONS = 200
// Commit and pull request preview views keep this many spots each per session, the most recently scrolled.
const SCROLL_VIEWS_KEPT = 5
const scrollSpotFields = {
  path: Schema.optional(Schema.String),
  offset: Schema.Number,
  top: Schema.Number,
  line: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals(["context", "add", "del"]),
      old: Schema.optional(Schema.Number),
      new: Schema.optional(Schema.Number),
      hash: Schema.Number,
    }),
  ),
  lineOffset: Schema.optional(Schema.Number),
}
const SNAPSHOT_DELAY_MS = 5_000
const REFRESH_DEBOUNCE_MS = 300
const WHOLE_CONVERSATION = "whole-conversation"
const GIT_DEBOUNCE_MS = 1_000
const GIT_TICK_MS = 1_000
const GIT_REFRESH_MS = 10_000
const GIT_ACTIVE_REFRESH_MS = 20_000
const GIT_FULL_REFRESH_MS = 60_000
const GIT_RECENT_ACTIVITY_MS = 24 * 60 * 60_000
const GIT_RECENT_FOLDER_LIMIT = 10
const GIT_WATCHER_SETUP = "git config --local core.fsmonitor true"
const GIT_UNTRACKED_CACHE_SETUP = "git config --local core.untrackedCache true"
const GIT_FOLDER_PRIORITY = {
  current: GIT_STATUS_PRIORITY.current,
  running: GIT_STATUS_PRIORITY.active,
  recent: GIT_STATUS_PRIORITY.active,
  idle: GIT_STATUS_PRIORITY.idle,
} as const
type GitFolderActivity = keyof typeof GIT_FOLDER_PRIORITY
const DEFAULT_DIFF_CONTEXT_LINES = 3
const MESSAGE_SEARCH_DEBOUNCE_MS = 250
// Below this many sessions with every word in the chosen project, history search offers all projects.
const MESSAGE_WIDEN_BELOW = 3
const MESSAGE_CACHE_SIZE = 20
const MESSAGE_SEARCH_SETTING = `"experimental": { "sqlite_fts": true }`
const DIALOG_TABS = ["all", "active", "new", "prs", "messages"] as const
type DialogTab = (typeof DIALOG_TABS)[number]
// The PRs tab's lists, in the order Left and Right move through them.
type PrView = "mine" | "requested" | "sprint"

// Events that add, remove or move sessions in the list.
const SESSION_LIST_EVENTS = [
  "session.created",
  "session.deleted",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "session.forked",
] as const
// One collator for every sort; localeCompare with options builds a new one per comparison.
const FOLDER_NAMES = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
// Folder-list entries and collapsed-tree keys for folder groups start with this, which no worktree key can.
const GROUP_KEY_PREFIX = "group\n"
const PROJECT_EVENTS = ["project.updated", "worktree.updated"] as const
// Events that change one listed session in place.
const SESSION_ROW_EVENTS = [
  "session.renamed",
  "session.execution.started",
  "session.idle",
  "session.viewed",
  "session.execution.succeeded",
] as const

type SessionRow = {
  id: string
  title: string
  projectID: string
  directory: string
  /** Last activity: when the latest run started or ended, else when the session was created. */
  updated: number
  idle: number | undefined
  viewed: number | undefined
  /** When the current or last run started. */
  busy: number | undefined
  /** Never prompted: no title yet and no run, as left by a new session that was opened and not used. */
  empty: boolean
  /** The model the session last ran with, if any. */
  model: { providerID: string; modelID: string } | undefined
}

type WorktreeGroup = {
  directory: string
  updated: number
  sessions: SessionRow[]
}

type ProjectRow = {
  id: string
  name: string
  canonical: string
  active: number
  directories: string[]
}

type ProjectGroup = {
  id: string
  name: string
  canonical: string | undefined
  updated: number
  worktrees: WorktreeGroup[]
}

const MARQUEE_PX_PER_SECOND = 45
const MARQUEE_FIRST_DELAY_MS = 400
const MARQUEE_START_PAUSE_MS = 2_000
const MARQUEE_END_PAUSE_MS = 2_000

// At rest, overflowing text keeps its start and end with an ellipsis in the middle. While the row is hovered, the full
// text slides to its end, waits, slides back, waits at the start and repeats; the first slide starts sooner.
// Set from the plugin's settings; when off, a cut-off name shows its full text as a tooltip instead of scrolling.
const [marqueeEnabled, setMarqueeEnabled] = createSignal(true)
const FOLDER_SIZES = [13, 13.5, 14, 14.5, 15, 15.5, 16, 16.5, 17, 17.5, 18] as const
const [folderFontSize, setFolderFontSize] = createSignal(14)
const TOOLTIP_DELAY_MS = 500

type OpenApp = { id: string; label: string; openWith?: string; reveal?: true; terminal?: true }
// Where the alias step was opened from: the left sidebar's +, or within the pop-up.
type AliasSource = "sidebar" | "popup"

const HOLD_MS = 450
// Holding the primary button runs `onHold`; when it returns true, `swallow` tells the button's click handler to skip
// the click that ends the hold. Keyboard clicks (detail 0) are never swallowed, since a hold whose release missed the
// button leaves the flag set until the next press.
const createHold = (onHold: () => boolean) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let held = false
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
  }
  onCleanup(cancel)
  return {
    handlers: {
      onPointerDown: (event: PointerEvent) => {
        held = false
        cancel()
        if (event.button !== 0) return
        timer = setTimeout(() => {
          timer = undefined
          held = onHold()
        }, HOLD_MS)
      },
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
    },
    swallow: (event: MouseEvent) => {
      const was = held && event.detail > 0
      held = false
      return was
    },
  }
}

const openAppsFor = (os: "macos" | "windows" | "linux"): OpenApp[] => {
  if (os === "macos") {
    return [
      { id: "cursor", label: "Cursor", openWith: "Cursor" },
      { id: "vscode", label: "VS Code", openWith: "Visual Studio Code" },
      { id: "webstorm", label: "WebStorm", openWith: "WebStorm" },
      { id: "zed", label: "Zed", openWith: "Zed" },
      { id: "sublime-text", label: "Sublime Text", openWith: "Sublime Text" },
      { id: "textmate", label: "TextMate", openWith: "TextMate" },
      { id: "antigravity", label: "Antigravity", openWith: "Antigravity" },
      { id: "xcode", label: "Xcode", openWith: "Xcode" },
      { id: "android-studio", label: "Android Studio", openWith: "Android Studio" },
      { id: "terminal", label: "Terminal", openWith: "Terminal", terminal: true },
      { id: "iterm2", label: "iTerm", openWith: "iTerm", terminal: true },
      { id: "ghostty", label: "Ghostty", openWith: "Ghostty", terminal: true },
      { id: "warp", label: "Warp", openWith: "Warp", terminal: true },
      { id: "finder", label: "Finder", reveal: true },
    ]
  }
  if (os === "windows") {
    return [
      { id: "cursor", label: "Cursor", openWith: "cursor" },
      { id: "vscode", label: "VS Code", openWith: "code" },
      { id: "webstorm", label: "WebStorm", openWith: "webstorm64.exe" },
      { id: "zed", label: "Zed", openWith: "zed" },
      { id: "sublime-text", label: "Sublime Text", openWith: "Sublime Text" },
      { id: "windows-terminal", label: "Windows Terminal", openWith: "wt", terminal: true },
      { id: "powershell", label: "PowerShell", openWith: "powershell", terminal: true },
      { id: "finder", label: "File Explorer", reveal: true },
    ]
  }
  return [
    { id: "cursor", label: "Cursor", openWith: "cursor" },
    { id: "vscode", label: "VS Code", openWith: "code" },
    { id: "webstorm", label: "WebStorm", openWith: "webstorm" },
    { id: "zed", label: "Zed", openWith: "zed" },
    { id: "sublime-text", label: "Sublime Text", openWith: "Sublime Text" },
    { id: "finder", label: "File Manager", reveal: true },
  ]
}

let measureCtx: CanvasRenderingContext2D | null | undefined

const textWidth = (text: string, font: string, letterSpacing: number) => {
  if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d")
  if (!measureCtx) return 0
  measureCtx.font = font
  const width = measureCtx.measureText(text).width
  return letterSpacing && text.length > 1 ? width + letterSpacing * (text.length - 1) : width
}

const fontOf = (style: CSSStyleDeclaration) =>
  style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`

// Character-accurate middle ellipsis so letters are never sliced in half and spaces never hug the ellipsis.
const middleEllipsis = (text: string, maxWidth: number, font: string, letterSpacing: number) => {
  if (!text || maxWidth <= 0) return text
  if (textWidth(text, font, letterSpacing) <= maxWidth) return text
  const format = (chars: number) => {
    const left = Math.ceil(chars / 2)
    const right = Math.floor(chars / 2)
    const head = text.slice(0, left).trimEnd()
    const tail = right > 0 ? text.slice(text.length - right).trimStart() : ""
    return `${head}…${tail}`
  }
  let lo = 1
  let hi = text.length - 1
  let best = "…"
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const candidate = format(mid)
    if (textWidth(candidate, font, letterSpacing) <= maxWidth) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

// `fit` narrows a shortened name's box to the shortened text, so whatever follows it on the line sits right after it.
function ScrollingText(props: { text: string; class?: string; ellipsis?: "middle" | "end"; fit?: boolean }) {
  let outer!: HTMLSpanElement
  let inner!: HTMLSpanElement
  let animation: Animation | undefined
  // The window doesn't show native title tooltips, so a cut-off name that doesn't scroll draws its own.
  let tipTimer: ReturnType<typeof setTimeout> | undefined
  const [tip, setTip] = createSignal<{ x: number; y: number }>()
  const [display, setDisplay] = createSignal(props.text)
  const scrolls = () => marqueeEnabled() && !matchMedia("(prefers-reduced-motion: reduce)").matches
  const update = () => {
    if (props.ellipsis === "end") {
      setDisplay(props.text)
      return
    }
    if (!outer) return
    if (props.fit) outer.style.maxWidth = ""
    const style = getComputedStyle(outer)
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    const room = outer.getBoundingClientRect().width - padding
    // A shrink-wrapped branch can fit exactly. Compare the rendered full name before computing an ellipsis.
    const natural = inner?.getBoundingClientRect().width
    if (room <= 0 || (natural && natural <= room)) {
      setDisplay(props.text)
      return
    }
    const font = fontOf(style)
    const parsed = parseFloat(style.letterSpacing)
    const spacing = Number.isFinite(parsed) ? parsed : 0
    const shortened = middleEllipsis(props.text, room, font, spacing)
    setDisplay(shortened)
    const width = textWidth(shortened, font, spacing)
    if (props.fit && width > 0) outer.style.maxWidth = `${Math.min(room, Math.ceil(width)) + padding}px`
  }
  const cutOff = () => (props.ellipsis === "end" ? outer.scrollWidth > outer.clientWidth : display() !== props.text)
  createEffect(() => {
    props.text
    props.ellipsis
    folderFontSize()
    update()
  })
  const showTip = () => {
    if (scrolls()) return
    tipTimer = setTimeout(() => {
      if (scrolls() || !cutOff()) return
      const rect = outer.getBoundingClientRect()
      setTip({ x: rect.left, y: rect.bottom + 4 })
    }, TOOLTIP_DELAY_MS)
  }
  const hideTip = () => {
    clearTimeout(tipTimer)
    setTip(undefined)
  }
  const start = () => {
    if (!scrolls()) return
    const style = getComputedStyle(outer)
    const room = outer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    outer.dataset.scrolling = ""
    const distance = inner.scrollWidth - room
    if (distance <= 0) {
      delete outer.dataset.scrolling
      return
    }
    const move = (distance / MARQUEE_PX_PER_SECOND) * 1000
    const total = MARQUEE_START_PAUSE_MS + move * 2 + MARQUEE_END_PAUSE_MS
    const at = (ms: number) => ms / total
    animation = inner.animate(
      [
        { transform: "translateX(0)", offset: 0 },
        { transform: "translateX(0)", offset: at(MARQUEE_START_PAUSE_MS) },
        {
          transform: `translateX(-${distance}px)`,
          offset: at(MARQUEE_START_PAUSE_MS + move),
        },
        {
          transform: `translateX(-${distance}px)`,
          offset: at(MARQUEE_START_PAUSE_MS + move + MARQUEE_END_PAUSE_MS),
        },
        { transform: "translateX(0)", offset: 1 },
      ],
      // A negative delay skips most of the first start pause, so only the first slide begins after the short delay.
      {
        duration: total,
        delay: MARQUEE_FIRST_DELAY_MS - MARQUEE_START_PAUSE_MS,
        iterations: Infinity,
        easing: "linear",
      },
    )
  }
  const stop = () => {
    animation?.cancel()
    animation = undefined
    delete outer.dataset.scrolling
  }
  onMount(() => {
    const row = outer.closest(".wts-row") ?? outer
    let resize: ResizeObserver | undefined
    let classes: MutationObserver | undefined
    if (props.ellipsis !== "end") {
      resize = new ResizeObserver(update)
      resize.observe(outer)
      // A fitted box no longer grows with the line, so the line's own size tells when more of the name fits.
      if (props.fit && outer.parentElement) resize.observe(outer.parentElement)
      // Re-measure if unread/active toggles change font-weight without changing box width.
      classes = new MutationObserver(update)
      classes.observe(row, { attributes: true, attributeFilter: ["class"] })
      void document.fonts?.ready.then(update)
      update()
    }
    row.addEventListener("mouseenter", start)
    row.addEventListener("mouseleave", stop)
    outer.addEventListener("mouseenter", showTip)
    outer.addEventListener("mouseleave", hideTip)
    onCleanup(() => {
      stop()
      hideTip()
      resize?.disconnect()
      classes?.disconnect()
      row.removeEventListener("mouseenter", start)
      row.removeEventListener("mouseleave", stop)
      outer.removeEventListener("mouseenter", showTip)
      outer.removeEventListener("mouseleave", hideTip)
    })
  })
  return (
    <span ref={outer} class={`${props.class ?? "wts-label"} wts-marquee`}>
      <span class="wts-mid-display">{display()}</span>
      <span ref={inner} class="wts-marquee-text">
        {props.text}
      </span>
      <Show when={tip()}>
        {(at) => (
          <Portal>
            <div
              class="wts-tooltip"
              role="tooltip"
              style={{
                left: `${Math.max(8, Math.min(at().x, window.innerWidth - 328))}px`,
                top: `${Math.min(at().y, window.innerHeight - 40)}px`,
              }}
            >
              {props.text}
            </div>
          </Portal>
        )}
      </Show>
    </span>
  )
}

// Folder paths come from the OS, so Windows paths use backslashes.
const basename = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path

const isInside = (root: string, path: string) => {
  const trim = (value: string) => value.replace(/[\\/]+$/, "")
  const base = trim(root)
  const inner = trim(path)
  return inner === base || inner.startsWith(`${base}/`) || inner.startsWith(`${base}\\`)
}

// The client throws the server's declared errors as plain objects, e.g. `{ _tag, data: { message } }`.
const serverError = (cause: unknown): { message: string; forceRequired: boolean } => {
  const data = (cause as { data?: { message?: unknown; forceRequired?: unknown } } | undefined)?.data
  if (data && typeof data.message === "string") return { message: data.message, forceRequired: !!data.forceRequired }
  return { message: cause instanceof Error ? cause.message : String(cause), forceRequired: false }
}

// The two largest units, e.g. "45s", "1m 05s", "1h 23m", "1d 2h".
const RUN_GRACE_MS = 2_000
const ATTENTION_DELAY_MS = 1_200
const RECENT_MODELS = 5
const PR_TABS_KEPT = 50
const PR_DETAILS_KEPT = 50
const PR_SOURCES_KEPT = 200
const AGENT_PRS_HANDLED_KEPT = 2_000
// An agent's PR offer older than this is no longer opened or offered, e.g. for a session first visited weeks later.
const AGENT_PR_FRESH_MS = 7 * 24 * 60 * 60_000
const CHANGES_VIEWS_KEPT = 100
// Context lines around the agent turn's hunks. The server sends every file's patch at once, so whole-file context
// (as the git views load per file) could make one response very large.
const TURN_CONTEXT = 20
const PR_SEEN_KEPT = 100
const CONVO_READ_KEPT = 300
const REVIEW_FOLDERS_KEPT = 50
const REVIEW_BASES_KEPT = 100
const REVIEW_SEARCH_DEBOUNCE_MS = 250
const PRS_STALE_MS = 60_000
const PRS_REFRESH_MS = 180_000
// The folders' branch PRs: one batched GraphQL call costing a single rate-limit point, so it can refresh often.
const BRANCH_PRS_REFRESH_MS = 30_000
// Each branch PR load holds one of the window's few connections to the server for a GitHub round trip, so the first
// waits until OpenCode's own startup requests are done.
const BRANCH_PRS_STARTUP_MS = 3_000
// How long the PRs tab must stay selected before it loads, so Tab cycling past it doesn't run gh.
const PRS_TAB_DELAY_MS = 300
// How often a missing Linear MCP server is looked for again, so connecting one later shows the Sprint list.
const LINEAR_RECHECK_MS = 5 * 60_000
const POPUP_HINT_USES = 3
const DAY_MS = 24 * 60 * 60 * 1000
// "Idle after" choices in the sidebar filter, in days.
const IDLE_AFTER_DAYS = [0, 1, 3, 7, 14, 21] as const
// Rows PageUp and PageDown move the pop-up's highlight.
const PAGE_ROWS = 8
// "Clear sidebar search" choices: at once, after a delay, or never.
const SEARCH_CLEAR_CHOICES = ["open", "10s", "30s", "1m", "never"] as const
const SEARCH_HISTORY_LIMIT = 100
const SEARCH_CLEAR_DELAY_MS: Partial<Record<(typeof SEARCH_CLEAR_CHOICES)[number], number>> = {
  "10s": 10_000,
  "30s": 30_000,
  "1m": 60_000,
}
// How recently the view may have left a session for its archive event to still count as archiving the open session.
const CLOSED_TAB_WINDOW_MS = 3_000
const GIT_FETCH_TICK_MS = 30_000
const MAINTENANCE_REMIND_MS = 24 * 60 * 60_000
const MAINTENANCE_SHOWN_KEPT = 100
// Startup retries while the plugin's server part may still be loading: 1s, 2s, 4s, then every 8s.
const retryDelay = (attempt: number) => Math.min(1_000 * 2 ** attempt, 8_000)

const formatElapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (value: number) => String(value).padStart(2, "0")
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${pad(Math.floor((seconds % 3600) / 60))}m`
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`
}

const RELATIVE_TIME_TICK_MS = 15_000
const relativeTime = (time: number, now: number) => {
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d`
  return `${Math.round(days / 30)}mo`
}

// The host turns a global store's `value` undefined once the plugin is disposed, while panels it renders can still
// re-run one last time; each handle here keeps answering with its last loaded value instead.
function heldStores<S extends Record<string, Persisted<object, object>>>(stores: S): S {
  const held = Object.entries(stores).map(([name, handle]) => {
    let last = handle.value
    const wrapped: Persisted<object, object> = {
      get value() {
        const current = handle.value
        if (current !== undefined) last = current
        return last
      },
      ready: () => handle.ready(),
      update: (mutate) => handle.update(mutate),
      set: (next) => handle.set(next),
    }
    return [name, wrapped] as const
  })
  return Object.fromEntries(held) as S
}

export default Plugin.define({
  icons: {
    folderOpen,
    changes,
    expandH,
    collapseH,
    collapseV,
    commit,
    contextLess,
    contextMore,
    contextAll,
    filter,
    keyboard,
    openIn,
    pr,
    prClosed,
    prMerged,
    sortNewest,
    sortOldest,
    sortPriority,
    split,
    textSearch,
    threads,
  },
  stores: {
    tree: Store.global(Schema.Struct({ collapsed: Schema.Array(Schema.String) }), { collapsed: [] }),
    // The last loaded sessions, projects, folder git states and branch pull requests, drawn at startup until fresh
    // ones arrive.
    snapshot: Store.global(
      Schema.Struct({
        sessions: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            title: Schema.String,
            projectID: Schema.String,
            directory: Schema.String,
            updated: Schema.Number,
            idle: Schema.optional(Schema.Number),
            viewed: Schema.optional(Schema.Number),
            busy: Schema.optional(Schema.Number),
            empty: Schema.Boolean,
            providerID: Schema.optional(Schema.String),
            modelID: Schema.optional(Schema.String),
          }),
        ),
        projects: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            canonical: Schema.String,
            active: Schema.Number,
            directories: Schema.Array(Schema.String),
          }),
        ),
        git: Schema.Array(
          Schema.Struct({
            directory: Schema.String,
            branch: Schema.optional(Schema.String),
            head: Schema.optional(Schema.String),
            behind: Schema.optional(Schema.Number),
            upstream: Schema.optional(Schema.String),
            base: Schema.optional(Schema.String),
            baseBehind: Schema.optional(Schema.Number),
            ahead: Schema.optional(Schema.Number),
            tracking: Schema.optional(Schema.String),
            changes: Schema.Number,
            unstaged: Schema.optional(Schema.Number),
            watched: Schema.Boolean,
          }),
        ),
        prs: Schema.Array(
          Schema.Struct({
            directory: Schema.String,
            repo: Schema.String,
            branch: Schema.String,
            base: Schema.String,
            number: Schema.Number,
            title: Schema.String,
            url: Schema.String,
            state: Schema.Literals(["draft", "open", "merged"]),
            id: Schema.optional(Schema.String),
            headSha: Schema.optional(Schema.String),
            baseSha: Schema.optional(Schema.String),
            review: Schema.optional(Schema.String),
            checks: Schema.optional(Schema.String),
            mergeState: Schema.optional(Schema.String),
            waiting: Schema.optional(Schema.Number),
            approvals: Schema.optional(Schema.Number),
            othersCommentedAt: Schema.optional(Schema.Number),
            byOthers: Schema.optional(Schema.Boolean),
          }),
        ),
      }),
      { sessions: [], projects: [], git: [], prs: [] },
    ),
    left: Store.global(Schema.Struct({ mode: Schema.Literals(["replace", "above", "off"]) }), { mode: "replace" }),
    marks: Store.global(Schema.Struct({ unread: Schema.Array(Schema.String) }), { unread: [] }),
    nav: Store.global(Schema.Struct({ hidden: Schema.Boolean }), {
      hidden: true,
    }),
    // Replaced by afterCreate; read once to carry an earlier "on" over.
    settings: Store.global(Schema.Struct({ modelPicker: Schema.Boolean }), { modelPicker: false }),
    afterCreate: Store.global(Schema.Struct({ do: Schema.Literals(["nothing", "picker", "alias"]) }), {
      do: "alias",
    }),
    // The alias step's choice kept by "don't ask again", per where the step opens from; empty asks each time.
    rememberAlias: Store.global(Schema.Struct({ sidebar: Schema.String, popup: Schema.String }), {
      sidebar: "",
      popup: "",
    }),
    aliases: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            providerID: Schema.String,
            modelID: Schema.String,
            variant: Schema.String,
          }),
        ),
      }),
      { list: [] },
    ),
    // The pull request each session's PR tab shows; the most recent PR_TABS_KEPT sessions are remembered.
    prTabs: Store.global(
      Schema.Struct({
        list: Schema.Array(Schema.Struct({ session: Schema.String, repo: Schema.String, number: Schema.Number })),
      }),
      { list: [] },
    ),
    prQueueViews: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            key: Schema.String,
            query: Schema.String,
            sources: Schema.Array(Schema.Literals(["mine", "requested", "activity", "sprint"])),
            sort: Schema.Literals(["priority", "latest", "oldest"]),
            collapsed: Schema.Array(Schema.String),
            width: Schema.optional(Schema.Number),
            top: Schema.Number,
            selected: Schema.optional(Schema.Struct({ repo: Schema.String, number: Schema.Number })),
          }),
        ),
      }),
      { list: [] },
    ),
    // What each PR tab last showed: the PR, the tab in front and how far it was scrolled, keyed by session and tab.
    prTabViews: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            key: Schema.String,
            pr: Schema.String,
            tab: Schema.String,
            spots: Schema.Array(
              Schema.Struct({
                tab: Schema.String,
                anchor: Schema.optional(Schema.String),
                offset: Schema.Number,
                top: Schema.Number,
              }),
            ),
          }),
        ),
      }),
      { list: [] },
    ),
    // Where each session's Changes diff was scrolled, keyed by session and folder, with a spot for each view. The
    // spot outside `views` is the one last saved, which entries saved before views had their own are limited to.
    changesScroll: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            key: Schema.String,
            ...scrollSpotFields,
            views: Schema.optional(Schema.Array(Schema.Struct({ view: Schema.String, ...scrollSpotFields }))),
          }),
        ),
      }),
      { list: [] },
    ),
    // When each session was last on screen, so it ranks as recent after a restart too.
    viewedAt: Store.global(
      Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, at: Schema.Number })) }),
      { list: [] },
    ),
    // Loom's side tabs of each session whose tab closed, in strip order, with the one that was on screen; put back
    // when the session's tab opens again.
    closedPanels: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            session: Schema.String,
            ids: Schema.Array(Schema.String),
            selected: Schema.optional(Schema.String),
          }),
        ),
      }),
      { list: [] },
    ),
    // The folder each session's Changes tab for a PR reads it from, keyed by session and PR; "" is GitHub's own diff.
    prChangesSources: Store.global(
      Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, directory: Schema.String })) }),
      { list: [] },
    ),
    // The details of each PR with a Changes tab, as last read from GitHub; the most recent PR_DETAILS_KEPT are kept.
    prDetails: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            repo: Schema.String,
            number: Schema.Number,
            branch: Schema.String,
            base: Schema.String,
            title: Schema.String,
            url: Schema.String,
            id: Schema.optional(Schema.String),
            headSha: Schema.optional(Schema.String),
            baseSha: Schema.optional(Schema.String),
          }),
        ),
      }),
      { list: [] },
    ),
    marquee: Store.global(Schema.Struct({ enabled: Schema.Boolean }), { enabled: true }),
    polishButton: Store.global(Schema.Struct({ enabled: Schema.Boolean }), { enabled: true }),
    layout: Store.global(Schema.Struct({ by: Schema.Literals(["folders", "sessions"]) }), { by: "folders" }),
    branchLine: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
    gitLine: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
    activityTime: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: false }),
    activityStrip: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
    stripStyle: Store.global(Schema.Struct({ by: Schema.Literals(["marks", "counts"]) }), { by: "marks" }),
    // "Hide idle sessions" in the sidebar filter.
    idleSessions: Store.global(Schema.Struct({ hide: Schema.Boolean }), { hide: false }),
    // How long a session must be inactive to count as idle; 0 is as soon as it's read.
    idleAfter: Store.global(Schema.Struct({ days: Schema.Number }), { days: 0 }),
    // "Hide idle folders" in the sidebar filter.
    idleFolders: Store.global(Schema.Struct({ hide: Schema.Boolean }), { hide: false }),
    // Changes and commits to push that "Hide idle folders" looks past. Kept apart from idleFolders so its saved value
    // still decodes.
    idleFolderIgnore: Store.global(Schema.Struct({ changes: Schema.Boolean, ahead: Schema.Boolean }), {
      changes: false,
      ahead: false,
    }),
    folderSize: Store.global(Schema.Struct({ px: Schema.Number }), { px: 14 }),
    openIn: Store.global(Schema.Struct({ app: Schema.String }), { app: "auto" }),
    folderOrder: Store.global(Schema.Struct({ by: Schema.Literals(["name", "recent"]) }), { by: "name" }),
    // Folders the sidebar lists together under a coloured rail; see folder-groups.ts.
    folderGroups: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            icon: Schema.optional(Schema.String),
            showName: Schema.optional(Schema.Boolean),
            // A string, so a colour later removed from the palette doesn't fail the whole list's load.
            color: Schema.String,
            members: Schema.Array(Schema.String),
            created: Schema.Number,
          }),
        ),
      }),
      { list: [] },
    ),
    // Offers to group folders on the same branch; branches whose offer got Not now aren't offered again.
    groupSuggestions: Store.global(Schema.Struct({ enabled: Schema.Boolean, dismissed: Schema.Array(Schema.String) }), {
      enabled: true,
      dismissed: [],
    }),
    sessionOrder: Store.global(Schema.Struct({ by: Schema.Literals(["recent", "status"]) }), { by: "recent" }),
    sidebarSearchClear: Store.global(Schema.Struct({ after: Schema.Literals(SEARCH_CLEAR_CHOICES) }), {
      after: "open",
    }),
    // Searches a session was opened from, newest first; ↑ in the empty sidebar search box brings them back.
    sidebarSearchHistory: Store.global(Schema.Struct({ queries: Schema.Array(Schema.String) }), { queries: [] }),
    afterArchive: Store.global(Schema.Struct({ go: Schema.Literals(["previous", "next", "stay"]) }), {
      go: "previous",
    }),
    perFolder: Store.global(Schema.Struct({ count: Schema.Number }), { count: 5 }),
    popupTab: Store.global(Schema.Struct({ open: Schema.Literals(["last", "all", "active"]) }), { open: "last" }),
    // Kept apart from popupTab so its saved value still decodes.
    popupLast: Store.global(Schema.Struct({ tab: Schema.Literals(DIALOG_TABS) }), { tab: "all" }),
    popupTabVisibility: Store.global(Schema.Struct({ hidden: Schema.Array(Schema.Literals(DIALOG_TABS)) }), {
      hidden: [],
    }),
    // How many pop-up visits used the keyboard; the shortcut footer shows until POPUP_HINT_USES.
    popupHints: Store.global(Schema.Struct({ uses: Schema.Number }), { uses: 0 }),
    shiftTab: Store.global(Schema.Struct({ enabled: Schema.Boolean }), { enabled: true }),
    // What happens when the agent creates a pull request: open it in the session's PR panel, offer it in a pill above
    // the message box, or nothing. A PR the agent is asked to show always opens.
    agentPrs: Store.global(Schema.Struct({ mode: Schema.Literals(["open", "suggest", "off"]) }), { mode: "open" }),
    // The PRs tab's Sprint list, offered while a Linear MCP server is connected.
    sprintPrs: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
    // Linear team ids left out of the Sprint list; teams the user joins later show by default.
    sprintTeams: Store.global(Schema.Struct({ hidden: Schema.Array(Schema.String) }), { hidden: [] }),
    // Agent PR offers already dealt with (opened, picked from the pill, or dismissed), by session and offer time.
    agentPrsHandled: Store.global(
      Schema.Struct({ list: Schema.Array(Schema.Struct({ session: Schema.String, at: Schema.Number })) }),
      { list: [] },
    ),
    // Minutes between background fetches of each repo; 0 turns fetching off.
    fetch: Store.global(Schema.Struct({ minutes: Schema.Number }), { minutes: 3 }),
    // Repository maintenance reminders, and the branch and stash counts above which they show.
    maintenance: Store.global(
      Schema.Struct({ enabled: Schema.Boolean, branches: Schema.Number, stashes: Schema.Number }),
      { enabled: true, branches: 300, stashes: 50 },
    ),
    // Repositories (by common git dir) whose reminder was muted; they stay quiet until unmuted in settings.
    maintenanceMuted: Store.global(Schema.Struct({ repos: Schema.Array(Schema.String) }), { repos: [] }),
    // When each repository's reminder last showed, so a closed one comes back no sooner than a day later.
    maintenanceShown: Store.global(
      Schema.Struct({ list: Schema.Array(Schema.Struct({ repo: Schema.String, at: Schema.Number })) }),
      { list: [] },
    ),
    changesView: Store.global(Schema.Struct({ files: Schema.Boolean }), {
      files: true,
    }),
    changesTree: Store.global(Schema.Struct({ width: Schema.Number }), {
      width: 0,
    }),
    changesPrefs: Store.global(
      Schema.Struct({
        layout: Schema.Literals(["unified", "split"]),
        wrap: Schema.Boolean,
        ignoreWhitespace: Schema.Boolean,
      }),
      { layout: "unified", wrap: false, ignoreWhitespace: false },
    ),
    changesContext: Store.global(Schema.Struct({ lines: Schema.Number }), { lines: DEFAULT_DIFF_CONTEXT_LINES }),
    changesImage: Store.global(Schema.Struct({ mode: Schema.Literals(["side", "swipe", "onion"]) }), {
      mode: "side",
    }),
    // `open` is the commit box in the file list; `docked` the one under the diffs when the list is hidden.
    changesCommit: Store.global(Schema.Struct({ open: Schema.Boolean, docked: Schema.optional(Schema.Boolean) }), {
      open: true,
    }),
    // The PR panel's "Files with comments" list, shown or hidden for every PR.
    prFilesRail: Store.global(Schema.Struct({ shown: Schema.Boolean }), { shown: true }),
    // Per PR (`owner/repo#number`): when its comments were last marked seen, and comments seen individually since
    // (posted from Loom or acted on). `own` keeps its original name so saved state carries over. The most recent
    // PR_SEEN_KEPT PRs are remembered.
    prSeen: Store.global(
      Schema.Struct({
        list: Schema.Array(Schema.Struct({ key: Schema.String, at: Schema.Number, own: Schema.Array(Schema.String) })),
      }),
      { list: [] },
    ),
    // Per PR (`owner/repo#number`): the conversation comments marked read, each with when it was marked, so a later
    // edit makes it unread again. The most recent PR_SEEN_KEPT PRs are remembered.
    convoRead: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            key: Schema.String,
            read: Schema.Array(Schema.Struct({ id: Schema.String, at: Schema.Number })),
          }),
        ),
      }),
      { list: [] },
    ),
    // Per PR: unread conversation comments as of the PR panel's last load, for the PRs tab and PR tooltips.
    convoUnread: Store.global(
      Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, count: Schema.Number })) }),
      { list: [] },
    ),
    // Per PR: the newest conversation comment the PR panel has loaded (0 when it had none), so the sidebar can tell
    // when someone commented on a PR since, or on one never opened there.
    convoLatest: Store.global(
      Schema.Struct({ list: Schema.Array(Schema.Struct({ key: Schema.String, at: Schema.Number })) }),
      { list: [] },
    ),
    // The folder each project's last PR review used, offered first next time.
    reviewFolders: Store.global(
      Schema.Struct({ list: Schema.Array(Schema.Struct({ project: Schema.String, directory: Schema.String })) }),
      { list: [] },
    ),
    // The merge method last used in each repo.
    mergeMethods: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({ repo: Schema.String, method: Schema.Literals(["merge", "squash", "rebase"]) }),
        ),
      }),
      { list: [] },
    ),
    // The branch update method last chosen in each repo.
    updateMethods: Store.global(
      Schema.Struct({
        list: Schema.Array(Schema.Struct({ repo: Schema.String, method: Schema.Literals(["merge", "rebase"]) })),
      }),
      { list: [] },
    ),
    // The user's versions of agent prompts, by the i18n key of each default; prompts not listed use the default.
    // `base` is the default the user edited from, so a newer built-in default can be flagged.
    prompts: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({ key: Schema.String, text: Schema.String, base: Schema.optional(Schema.String) }),
        ),
      }),
      { list: [] },
    ),
    // Which changes each session's Git changes panel shows; `commit` is "all", a commit id, or "" for the working copy.
    // The most recent CHANGES_VIEWS_KEPT sessions are remembered.
    changesModes: Store.global(
      Schema.Struct({
        list: Schema.Array(
          Schema.Struct({
            session: Schema.String,
            mode: Schema.Literals(["unstaged", "staged", "all"]),
            commit: Schema.String,
            turn: Schema.optional(Schema.Boolean),
          }),
        ),
      }),
      { list: [] },
    ),
    // Sessions whose side panel shows at full width, restored on return. The most recent CHANGES_VIEWS_KEPT are
    // remembered.
    expandedSessions: Store.global(Schema.Struct({ list: Schema.Array(Schema.String) }), { list: [] }),
    // The base branch of PRs checked out with Review PR, per folder and branch, so Changes compares against it.
    reviewBases: Store.global(
      Schema.Struct({
        list: Schema.Array(Schema.Struct({ directory: Schema.String, branch: Schema.String, base: Schema.String })),
      }),
      { list: [] },
    ),
    folders: Store.global(Schema.Struct({ hidden: Schema.Array(Schema.String) }), { hidden: [] }),
    pins: Store.global(
      Schema.Struct({
        local: Schema.Array(Schema.String),
        global: Schema.Array(Schema.String),
      }),
      {
        local: [],
        global: [],
      },
    ),
  },
  i18n: {
    en: {
      title: "Sessions",
      "command.toggle": "Show sessions",
      "command.refresh": "Refresh sessions sidebar",
      search: "Search sessions",
      "search.titles": "Search titles",
      empty: "No sessions",
      "empty.search": "No sessions found",
      "empty.searchHistory": "Search history",
      "dialog.all": "All",
      "dialog.active": "Active",
      "dialog.new": "New",
      "dialog.prs": "PRs",
      "dialog.messages": "History",
      "messages.search": "Search session history",
      "messages.intro":
        "Finds sessions by what was said in them: your prompts, the agent's replies and compaction summaries.",
      "messages.syntax": "Sessions with every word in one message come first. The last word matches as you type it.",
      "messages.unsupported":
        "History search isn't available: the SQLite in this OpenCode can't build the full-text index it needs.",
      "messages.scope": "Switch where to search",
      "messages.scope.all": "All projects",
      "messages.count.one": "1 session",
      "messages.count.other": "{{count}} sessions",
      "messages.limited": "Top matches only",
      "messages.limitedHint": "Only the best matches are shown. Add words to narrow it down.",
      "messages.partial": "Other matches",
      "messages.partialHint": "No single message in these sessions has every word",
      "messages.wider.one": "1 session in all projects",
      "messages.wider.other": "{{count}} sessions in all projects",
      "messages.widerMany": "{{count}}+ sessions in all projects",
      "messages.kind.user": "You",
      "messages.kind.assistant": "Agent",
      "messages.kind.compaction": "Summary",
      "messages.kind.title": "Title",
      "messages.titleMatch": "Matched the title",
      "messages.fork": "Fork",
      "messages.open": "Open",
      "messages.unarchive": "Unarchive",
      "messages.reference": "Reference in current session",
      "messages.referenceText": "See earlier session “{{title}}” ({{id}}). ",
      "messages.referenceMessage": "See message {{message}} in earlier session “{{title}}” ({{id}}). ",
      "messages.kind.subagent": "Subagent",
      "messages.sort": "Sort by",
      "messages.sort.best": "Best match",
      "messages.sort.newest": "Newest",
      "messages.preview": "Preview",
      "messages.hidePreview": "Hide preview",
      "messages.previewLoading": "Reading the conversation…",
      "messages.previewFailed": "Couldn't read this part of the session",
      "messages.previewEmpty": "No text around this match",
      "messages.searching": "Searching…",
      "messages.none": "No session mentions that",
      "messages.archived": "Archived",
      "messages.searchShort": "Search history",
      "messages.toggleOn": "Search history instead of titles",
      "messages.toggleOff": "Search session titles",
      "messages.toggleOpen": "Search history in Sessions",
      "messages.unavailable":
        "History search uses OpenCode's experimental full-text index, which is off. Add this to your opencode.json(c) to turn it on:",
      "messages.unavailableNote":
        "Or set OPENCODE_FLAGS=sqlite_fts. OpenCode builds the index in the background, so older sessions show up as it finishes.",
      "messages.copySetting": "Copy setting",
      "messages.copied": "Setting copied",
      "messages.failed": "Search failed",
      "command.searchMessages": "Search session history",
      "command.searchSidebar": "Search sidebar",
      "dialog.tabVisibility": "Visible tabs",
      "dialog.tabVisibilityDescription": "Choose which tabs to show in Sessions. At least one tab stays visible.",
      "hints.title": "Keyboard shortcuts",
      "hints.tabs": "switch tab",
      "hints.tabVisibility": "choose visible tabs",
      "hints.move": "move",
      "hints.open": "open",
      "hints.create": "create",
      "hints.search": "search",
      "hints.messages": "search history",
      "hints.preview": "preview",
      "hints.scope": "this project or all",
      "hints.close": "close",
      "hints.back": "back",
      "hints.review": "review here",
      "hints.moveHere": "move here",
      "hints.choosePr": "choose PR",
      "hints.jump": "jump to tab",
      "hints.menu": "actions",
      "hints.prFilter": "Switch PR list",
      "hints.noCheckout": "open without checkout",
      "hints.askAlias": "choose model alias",
      "hints.hide": "Hide",
      "dialog.tabCount.active.one": "1 session needs a look",
      "dialog.tabCount.active.other": "{{count}} sessions need a look",
      "dialog.showAll": "Show all sessions",
      "dialog.newSession": "New session",
      "dialog.clearSearch": "Clear search",
      "dialog.folderSessions.one": "1 session, last active {{time}}",
      "dialog.folderSessions.other": "{{count}} sessions, last active {{time}}",
      "dialog.noSessionsYet": "No sessions yet",
      "prs.search": "Search pull requests or paste a PR link",
      "prs.panel": "Pull requests",
      "prs.openPanel": "Open pull requests panel",
      "prs.openTab": "Open in tab",
      "prs.back": "Back to list",
      "prs.activity": "Activity",
      "prs.select": "Select a pull request to preview it here.",
      "prs.needs": "Needs you",
      "prs.waiting": "Waiting",
      "prs.priority": "Priority",
      "prs.oldest": "Oldest",
      "prs.linkReview": "Review #{{number}}",
      "prs.linkOpening": "Opening #{{number}}…",
      "prs.linkChecking": "Checking the pull request…",
      "prs.linkOpenHere": "Open #{{number}} in this session",
      "prs.linkOpenHereHint":
        "No local clone of {{repo}}. Opens the PR and GitHub's diff here, without checking anything out.",
      "prs.linkNoSession": "No local clone of {{repo}}. Open a session first to read this PR in it.",
      "prs.linkUnreadable": "Couldn't read #{{number}}: {{message}}",
      "prs.linkNotFound": "Couldn't find pull request #{{number}}",
      "command.reviewPr": "Review pull request",
      "prs.refresh": "Refresh",
      "prs.loading": "Loading pull requests…",
      "prs.mine": "Mine",
      "prs.requested": "Review requested",
      "prs.noneRequested": "No pull requests are waiting on your review.",
      "prs.sprint": "Sprint",
      "prs.sprintLoading": "Loading sprint tickets from Linear…",
      "prs.sprintNone": "No tickets in your teams' current cycles have an open pull request linked.",
      "prs.sprintNoCycles": "None of your Linear teams has a current cycle.",
      "prs.sprintUnavailable": "Connect a Linear MCP server in OpenCode to see your sprint's pull requests here.",
      "prs.sprintFailed": "Couldn't load sprint tickets: {{message}}",
      "prs.sprintCycles": "{{cycles}}, ends {{date}}",
      "prs.openTicket": "Open {{id}} in Linear",
      "prs.refreshFailed": "Refresh failed: {{message}}",
      "prs.retry": "Retry",
      "prs.copyLogin": "Copy “gh auth login”",
      "prs.copied": "Copied",
      "prs.updated": "updated {{time}} ago",
      "prs.updatedNow": "updated just now",
      "prs.lastUpdated": "Last updated {{time}} ago",
      "prs.lastUpdatedNow": "Last updated just now",
      "prs.by": "by {{author}}",
      "prs.repos.one": "{{count}} GitHub repo",
      "prs.repos.other": "{{count}} GitHub repos",
      "prs.missing": "Install the GitHub CLI (gh) to see your pull requests here.",
      "prs.loggedOut": "The GitHub CLI isn't signed in. Run gh auth login in a terminal, then refresh.",
      "prs.failed": "Couldn't load pull requests: {{message}}",
      "pr.failed": "Couldn't load this pull request: {{message}}",
      "prs.noRepos": "None of your folders has a GitHub origin remote.",
      "prs.none": "You have no open or draft pull requests in these repos.",
      "prs.noMatch": "No matching pull requests",
      "prs.draft": "Draft",
      "prs.approved": "Approved",
      "prs.approvedCount": "Approved by {{count}}",
      "prs.changes": "Changes requested",
      "prs.reviewRequired": "Review required",
      "prs.checksPassed": "Checks passed",
      "prs.checksFailed": "Checks failed",
      "prs.checksRunning": "Checks running",
      "prs.comments.one": "{{count}} comment",
      "prs.comments.other": "{{count}} comments",
      "prs.waitingForYou.one": "{{count}} review thread waiting for you",
      "prs.waitingForYou.other": "{{count}} review threads waiting for you",
      "prs.behindBlocks": "Behind base, blocks merging",
      "prs.newComments": "New conversation comments",
      "prs.unreadComments.one": "{{count}} unread conversation comment",
      "prs.unreadComments.other": "{{count}} unread conversation comments",
      "pr.title": "Pull request",
      "pr.tabTitle": "#{{number}} PR",
      "pr.tab.threads": "Threads",
      "pr.warning": "Warning",
      "pr.tab.checks": "Checks",
      "pr.tab.conversation": "Conversation",
      "pr.noChecks": "No checks reported.",
      "pr.noConversation": "No conversation comments yet.",
      "pr.draftNotice": "Draft pull request",
      "pr.blockersSummary": "{{count}} items need attention",
      "pr.blocker.error": "Refresh failed",
      "pr.blocker.branch": "Wrong branch",
      "pr.blocker.conflicts": "Conflicts",
      "pr.blocker.checks.one": "1 check",
      "pr.blocker.checks.other": "{{count}} checks",
      "pr.blocker.draft": "Draft",
      "pr.otherBranchShort": "Folder on {{current}}, PR is {{branch}}",
      "pr.checkout": "Checkout",
      "pr.checksFailing.one": "1 check failing ({{passed}}/{{total}} passed)",
      "pr.checksFailing.other": "{{count}} checks failing ({{passed}}/{{total}} passed)",
      "pr.checksCancelled.one": "1 check cancelled ({{passed}}/{{total}} passed)",
      "pr.checksCancelled.other": "{{count}} checks cancelled ({{passed}}/{{total}} passed)",
      "pr.conflictNotice": "Merge conflicts with {{base}}",
      "pr.fixConflicts": "Fix conflicts",
      "pr.blocker.behind": "Behind base",
      "pr.behindNotice": "{{base}} has new commits",
      "pr.behindUpdate": "Update",
      "pr.behindCount.one": "{{base}} has 1 new commit",
      "pr.behindCount.other": "{{base}} has {{count}} new commits",
      "pr.behindNotRequired.one": "{{base}} has 1 new commit. Not required to merge.",
      "pr.behindNotRequired.other": "{{base}} has {{count}} new commits. Not required to merge.",
      "pr.askMergeBaseMenu": "Ask agent to merge {{base}} locally",
      "pr.updateWithMerge": "Update with merge",
      "pr.updateWithRebase": "Update with rebase",
      "pr.updateWithMergeHint":
        "Merge the latest {{base}} into this branch on GitHub. Keeps the branch's history as is.",
      "pr.updateWithRebaseHint":
        "Replay this branch's commits on top of the latest {{base}} on GitHub. Rewrites history, so local copies need a reset.",
      "pr.updateMethod": "Update method",
      "pr.updateFailed": "Couldn't update branch",
      "pr.updatedToast": "Updated with the latest {{base}}",
      "pr.askMergeBase": "Ask agent",
      "pr.askMergeBaseHint": "Ask the agent to merge the latest base into this branch, run checks and push",
      "pr.updateBasePrompt":
        "Bring this pull request up to date with {{base}}, resolving any merge conflicts.\n1. Check that this folder is on branch {{branch}}. If it isn't, stop and tell me.\n2. Fetch and merge the latest {{base}} into it. Merge rather than rebase unless the repo clearly expects rebasing, and ask me before any force-push.\n3. Resolve each conflict so both sides' changes keep working. If you can't tell what the right result is, stop and ask.\n4. Run the relevant checks, commit the merge, and push.",
      "pr.askPrompt":
        "Help me decide how to handle the attached review feedback on this pull request: review threads or conversation comments. Check the current code first, since some of it may already be addressed. For each item, explain what the reviewer is asking for and whether you think they're right, and give me a few ways to respond, as code changes or a reply, with the trade-offs of each. If there's more than one, finish with the order you'd tackle them in. Don't change anything yet.",
      "pr.fixPrompt":
        "Address the attached review feedback on this pull request, one item at a time.\n1. Check that this folder is on branch {{branch}}. If it isn't, stop and tell me.\n2. For each item, make the smallest change that resolves it and run the relevant checks. Commit each fix with a one-line message, and push once at the end.\n3. For each item you fixed, reply as the PR author in a sentence or two saying what changed. Where reply and resolve commands are provided, use them to reply on the thread and resolve it; otherwise give me the reply to post.\nLeave anything you don't think needs a code change as it is, and tell me why.",
      "pr.forkPushNote":
        'This branch tracks {{head}} on the fork {{repo}} under a different name, so a plain `git push` fails. Push with `git push "$(git config branch.{{branch}}.remote)" HEAD:{{head}}`.',
      "pr.approve": "Approve",
      "pr.approving": "Approving…",
      "pr.approveTitle": "Approve #{{number}}?",
      "pr.approveDescription":
        "This submits an approving review on GitHub as you and notifies the author. If you have a pending review with comments on GitHub, they're submitted with it.",
      "pr.approvedToast": "Approved #{{number}}",
      "pr.merge": "Merge",
      "pr.merging": "Merging…",
      "pr.mergeHint": "Merge into {{base}} on GitHub",
      "pr.mergeTitle": "Merge #{{number}}?",
      "pr.mergeDescription":
        "This merges the pull request into {{base}} on GitHub. If anyone pushed since this panel last refreshed, GitHub refuses the merge.",
      "pr.mergeMethod": "Merge method",
      "pr.mergeCommit": "Create a merge commit",
      "pr.squashMerge": "Squash and merge",
      "pr.rebaseMerge": "Rebase and merge",
      "pr.mergeCommitHint": "All commits from this branch are added to the base branch with a merge commit.",
      "pr.squashMergeHint": "The commits from this branch are combined into one commit on the base branch.",
      "pr.rebaseMergeHint": "The commits from this branch are rebased and added to the base branch.",
      "pr.mergeCommitTitle": "Commit title",
      "pr.mergeDeleteBranch": "Delete {{branch}} on GitHub after merging",
      "pr.mergeAutoDeleteBranch": "GitHub deletes {{branch}} after merging (repository setting)",
      "pr.mergedToast": "Merged #{{number}}",
      "pr.mergeFailed": "Couldn't merge",
      "pr.mergeQueue": "This repo merges through a merge queue. Add it to the queue on GitHub.",
      "pr.mergeConflicts": "Resolve the merge conflicts first",
      "pr.mergeBehind": "The branch is behind its base and the repo requires it to be up to date",
      "pr.mergeBlocked": "Blocked by required reviews or checks",
      "pr.mergeChecking": "GitHub is still checking whether this can merge",
      "pr.description": "Description",
      "pr.noDescription": "This pull request has no description.",
      "pr.requestChanges": "Request changes",
      "pr.requestingChanges": "Requesting…",
      "pr.requestChangesTitle": "Request changes on #{{number}}",
      "pr.requestChangesDescription":
        "This submits a review on GitHub as you that blocks the PR until you approve it. If you have a pending review with comments on GitHub, they're submitted with it.",
      "pr.requestChangesPlaceholder": "What needs to change before this can be approved?",
      "pr.requestedChangesToast": "Requested changes on #{{number}}",
      "pr.blocker.unpulled": "New commits",
      "pr.unpulled.one": "1 new commit on the PR to pull",
      "pr.unpulled.other": "{{count}} new commits on the PR to pull",
      "pr.unpulledUnknown": "The PR has new commits to pull",
      "pr.markReady": "Mark ready",
      "pr.markReadyTitle": "Mark #{{number}} ready for review?",
      "pr.markReadyDescription": "This removes draft status on GitHub and notifies requested reviewers.",
      "pr.close": "Close pull request",
      "pr.closing": "Closing…",
      "pr.closeTitle": "Close #{{number}}?",
      "pr.closeDescription":
        "This closes the pull request on GitHub without merging it. The branch stays, so it can be reopened later.",
      "pr.closeCommentPlaceholder": "Leave a comment explaining why (optional)",
      "pr.closedToast": "Closed #{{number}}",
      "pr.reopen": "Reopen pull request",
      "pr.reopenedToast": "Reopened #{{number}}",
      "pr.openOnGitHub": "Open on GitHub",
      "pr.openCommentOnGitHub": "Open comment on GitHub",
      "pr.copyBranch": "Copy branch name",
      "pr.copiedBranch": "Copied branch",
      "pr.copyLink": "Copy link",
      "pr.copiedLink": "Copied link",
      "pr.retry": "Retry",
      "pr.actionFailed": "GitHub action failed",
      "pr.taskFailed": "Couldn't update the checklist",
      "pr.suggestedChange": "Suggested change",
      "pr.commitSuggestion": "Commit suggestion",
      "pr.committingSuggestion": "Committing…",
      "pr.suggestionDeletes": "Deletes the commented lines",
      "pr.suggestionCommitted": "Suggestion committed",
      "pr.suggestionFailed": "Couldn't commit the suggestion",
      "pr.fixWithAgent": "Fix with agent",
      "pr.fixOne": "Fix",
      "pr.fixOneHint": "Ask the agent to fix this, push, reply on the thread and resolve it",
      "pr.fixAll": "Fix all",
      "pr.fixAllHint": "Ask the agent to fix every unresolved thread, push, reply on each and resolve them",
      "pr.fixShown": "Fix {{count}}",
      "pr.fixShownHint": "Ask the agent to fix the open threads shown, push, reply on each and resolve them",
      "pr.askOne": "Ask",
      "pr.attach": "Attach",
      "pr.attachHint": "Attach this thread to the message box without sending, then ask your own question",
      "pr.attachConvoHint": "Attach this comment to the message box without sending, then ask your own question",
      "pr.attached": "Attached {{target}} to chat",
      "pr.askOneHint": "Send this thread to the agent and ask it to assess the comment and suggest options",
      "pr.askAll": "Ask all",
      "pr.askAllHint": "Send every unresolved thread to the agent and ask it to assess each and suggest options",
      "pr.askShown": "Ask {{count}}",
      "pr.askShownHint": "Send the open threads shown to the agent and ask it to assess each and suggest options",
      "pr.askConvoHint": "Send this comment to the agent to assess and suggest options",
      "pr.fixConvoHint": "Ask the agent to address this comment on the PR's branch",
      "pr.checks": "Checks",
      "pr.showPassedChecks.one": "Show 1 passed check",
      "pr.showPassedChecks.other": "Show {{count}} passed checks",
      "pr.hidePassedChecks.one": "Hide 1 passed check",
      "pr.hidePassedChecks.other": "Hide {{count}} passed checks",
      "pr.fixCi": "Fix CI",
      "pr.fixCiHint": "Send failing CI checks to the agent to investigate and fix",
      "pr.fixCiPrompt":
        "Fix the {{count}} failing CI checks on my pull request.\n1. Check that this folder is on branch {{branch}}. If it isn't, stop and tell me.\n2. Read the failure logs (for GitHub Actions: `gh run view <run-id> --log-failed`) and find the root cause.\n3. Fix it with the smallest change. Change a test only if the test itself is wrong, and never skip or disable a check to get it passing.\n4. Run the failing checks locally where you can, commit with a one-line message, and push.\nIf a failure looks flaky or unrelated to this PR, tell me instead of changing code.",
      "pr.rerunFailedChecks": "Re-run failed",
      "pr.rerunFailedHint": "Re-run the failed and cancelled GitHub Actions jobs",
      "pr.rerunAll": "Re-run all",
      "pr.rerunAllHint": "Re-run every job in the PR's finished GitHub Actions workflow runs",
      "pr.rerunAllTitle": "Re-run all checks?",
      "pr.rerunAllDescription.one":
        "Every job in 1 GitHub Actions workflow run starts again, including jobs that passed.",
      "pr.rerunAllDescription.other":
        "Every job in {{count}} GitHub Actions workflow runs starts again, including jobs that passed.",
      "pr.rerunJob": "Re-run job",
      "pr.rerunStarted": "Re-run requested",
      "pr.rerunFailed": "Couldn't re-run checks",
      "pr.logs": "Logs",
      "pr.reviewers": "Reviewers",
      "pr.reviewer.approved": "Approved",
      "pr.reviewer.changes": "Changes requested",
      "pr.reviewer.dismissed": "Review dismissed",
      "pr.reviewer.dismissedApproval": "Approval dismissed",
      "pr.reviewer.dismissedChanges": "Change request dismissed",
      "pr.reviewer.pending": "Review requested",
      "pr.reviewer.when": "{{state}} {{age}} ago",
      "pr.reviewer.justNow": "{{state}} just now",
      "pr.reviewer.teamPending": "Review requested from the team",
      "pr.reviewer.open": "Click to open on GitHub",
      "pr.reviewer.commented": "Commented",
      "pr.reviewer.rerequested": "New review requested",
      "pr.reviewer.uncountedApproval": "Doesn't count: no write access",
      "pr.reviewer.uncountedChanges": "Doesn't block: no write access",
      "pr.reviewer.codeOwner": "Code owner review requested",
      "pr.reviewer.teamCodeOwner": "Code owner review requested from the team",
      "pr.reviewer.codeOwnerAgain": "Code owner approval dismissed; a new review is needed",
      "pr.reviewer.codeOwnerCommented": "Commented by {{login}}; approval still needed",
      "pr.reviewer.codeOwnerDraft": "Code owner review once the PR is ready",
      "pr.reviewer.codeOwnerNeeded": "Code owner review needed",
      "pr.reviewer.codeOwnerFor": "Code owner for {{teams}}",
      "pr.reviewer.ownedFiles.one": "Owns 1 changed file still needing approval",
      "pr.reviewer.ownedFiles.other": "Owns {{count}} changed files still needing approval",
      "pr.author.opened": "Opened this pull request {{age}} ago",
      "pr.author.openedJustNow": "Opened this pull request just now",
      "pr.new": "New",
      "pr.newThread": "New thread",
      "pr.newCount": "{{count}} new",
      "pr.markSeen": "Mark threads seen",
      "pr.markRead": "Mark read",
      "pr.markUnread": "Mark unread",
      "pr.markAllRead": "Mark all read",
      "pr.markedRead.one": "Marked {{count}} comment read",
      "pr.markedRead.other": "Marked {{count}} comments read",
      "pr.undo": "Undo",
      "pr.readProgress": "{{read}} of {{total}} read",
      "pr.unreadWarning": "An unread comment looks like a warning",
      "pr.edited": "Edited",
      "pr.editedHint": "Edited {{age}} ago, after you read it",
      "pr.editedJustNow": "Edited just now, after you read it",
      "pr.loadOlder": "Load older comments",
      "pr.loadEarlierReplies.one": "Load {{count}} earlier reply",
      "pr.loadEarlierReplies.other": "Load {{count}} earlier replies",
      "pr.newThreadComments": "New comments since you marked threads seen",
      "pr.expandComment": "Show the whole comment",
      "pr.collapseComment": "Fold to one line",
      "pr.yourTurn": "Waiting for you",
      "pr.yourTurnHint": "Someone else had the last word in this thread. Reply or resolve it to clear this.",
      "pr.none": "Pick a pull request in the Sessions pop-up's PRs tab.",
      "pr.loading": "Loading pull request…",
      "pr.open": "Open",
      "pr.merged": "Merged",
      "pr.closed": "Closed",
      "pr.conflicts": "Conflicts",
      "pr.readyToMerge": "Ready to merge",
      "pr.behindBase": "Behind base",
      "pr.blocked": "Blocked by a branch rule",
      "pr.author": "Author",
      "pr.bot": "Bot",
      "pr.files.one": "1 file",
      "pr.files.other": "{{count}} files",
      "pr.commentsCount.one": "1 comment",
      "pr.commentsCount.other": "{{count}} comments",
      "pr.filesRail": "Files with comments",
      "pr.showFilesRail": "Show files with comments",
      "pr.hideFilesRail": "Hide files with comments",
      "pr.updatedAgo": "updated {{time}}",
      "pr.unresolved": "Unresolved comments",
      "pr.allResolved": "No unresolved review threads.",
      "pr.filter.label": "Show threads",
      "pr.filter.you": "Waiting for you",
      "pr.filter.youHint": "Show or hide open threads where someone else had the last word",
      "pr.filter.others": "Waiting on others",
      "pr.filter.othersHint": "Show or hide open threads that aren't waiting for you",
      "pr.filter.resolved": "Resolved",
      "pr.filter.resolvedHint": "Show or hide resolved threads",
      "pr.nothingForYou": "Nothing is waiting for you.",
      "pr.showWaitingOnOthers.one": "Show the one waiting on others",
      "pr.showWaitingOnOthers.other": "Show the {{count}} waiting on others",
      "pr.noMatchingThreads": "No threads match the filters above.",
      "pr.resolved": "Resolved",
      "pr.outdated": "Outdated",
      "pr.reply": "Reply on GitHub",
      "pr.replyShort": "Reply",
      "pr.replyPlaceholder": "Write a reply on GitHub…",
      "pr.postReply": "Post reply",
      "pr.replyAndResolve": "Reply & resolve",
      "pr.cancel": "Cancel",
      "pr.editComment": "Edit comment",
      "pr.saveComment": "Save",
      "pr.deleteComment": "Delete comment",
      "pr.deleteCommentTitle": "Delete comment?",
      "pr.deleteCommentDescription": "This deletes the comment on GitHub for everyone. It can't be undone.",
      "pr.discardEditTitle": "Discard your edit?",
      "pr.discardEditDescription": "You're editing another comment. Your changes to it haven't been saved.",
      "pr.discardEdit": "Discard",
      "pr.resolveShort": "Resolve",
      "pr.unresolveShort": "Unresolve",
      "pr.showMore": "Show more",
      "pr.showMoreLines.one": "Show 1 more line",
      "pr.showMoreLines.other": "Show {{count}} more lines",
      "pr.showLess": "Show less",
      "pr.openInChanges": "Reveal {{path}} in the PR's changes",
      "pr.addComment": "Comment",
      "pr.commentPlaceholder": "Comment on pull request…",
      "pr.postComment": "Post comment",
      "pr.conversation": "Conversation",
      "dialog.searchFolders": "Search folders",
      "dialog.noFolders": "No matching folders",
      "dialog.noActive": "Nothing running, waiting for you or unread",
      loading: "Loading sessions…",
      failed: "Couldn't load sessions",
      retry: "Retry",
      newSession: "New session in this worktree",
      "settings.title": "Loom",
      "settings.about": "About",
      "settings.changelog": "Changelog",
      "settings.changelogUpdated": "Last updated {{date}}",
      "settings.changelogDescription": "What changed in Loom, newest first.",
      "settings.changelogOpen": "View changelog",
      "settings.sessions": "Sessions",
      "settings.sidebar": "Left sidebar",
      "settings.git": "Git",
      "settings.popup": "Sessions pop-up",
      "settings.shortcut": "Keyboard shortcut",
      "settings.shortcutDescription":
        "Opens and closes the Sessions pop-up from anywhere. Change it in Settings › Shortcuts.",
      "settings.popupTab": "Opens on",
      "settings.popupTabDescription": "Which tab the Sessions pop-up shows when it opens.",
      "settings.popupTab.last": "The last tab used",
      "settings.popupTab.all": "All",
      "settings.popupTab.active": "Active, when anything is active",
      "settings.shiftTab": "Shift+Tab opens the pop-up",
      "settings.shiftTabDescription":
        "Works in the message box and on the page, not in text fields, dialogs or menus. Shift+Tab then no longer moves focus backwards there.",
      "settings.quickAction": "Review PRs from other apps",
      "settings.quickActionDescription":
        "Adds Review PR in Loom to the macOS Services menu. Right-click a GitHub PR link in Slack, a browser or any other app to open it in PRs. macOS asks for Accessibility access the first time.",
      "settings.quickActionInstall": "Install",
      "settings.quickActionReinstall": "Reinstall",
      "settings.quickActionDone": "Quick Action installed",
      "settings.quickActionDoneDescription": "Right-click a GitHub PR link and choose Services › Review PR in Loom.",
      "settings.quickActionFailed": "Couldn’t install the Quick Action",
      "settings.fetch": "Fetch in the background",
      "settings.fetchDescription":
        "Runs git fetch for each repo while OpenCode is focused, so the incoming-commit count stays current. Turn it off if each fetch asks your SSH agent for approval.",
      "maintenance.section": "Repository maintenance",
      "maintenance.setting": "Suggest repository maintenance",
      "maintenance.settingDescription":
        "Reminds you, at most once a day per repo, when it has piled up branches or stashes, needs git housekeeping, or git warned about performance. Clean up hands the findings to an agent, which asks before deleting anything.",
      "maintenance.branches": "Branch limit",
      "maintenance.branchesDescription": "Suggest cleanup when a repo has more local branches than this.",
      "maintenance.stashes": "Stash limit",
      "maintenance.stashesDescription": "Suggest cleanup when a repo has more stashes than this.",
      "maintenance.title": "Git maintenance suggested for {{name}}",
      "maintenance.cleanUp": "Clean up in new session",
      "maintenance.cleanUpShort": "Clean up",
      "maintenance.mute": "Mute",
      "maintenance.unmute": "Unmute",
      "maintenance.muted": "Muted",
      "maintenance.quoteLabel": "Git maintenance check",
      "maintenance.issue.branches.one": "1 local branch",
      "maintenance.issue.branches.other": "{{count}} local branches",
      "maintenance.issue.stashes.one": "1 stash",
      "maintenance.issue.stashes.other": "{{count}} stashes",
      "maintenance.issue.looseObjects.one": "1 loose object",
      "maintenance.issue.looseObjects.other": "{{count}} loose objects",
      "maintenance.issue.packs.one": "1 pack file",
      "maintenance.issue.packs.other": "{{count}} pack files",
      "maintenance.issue.gcFailed": "last background gc failed",
      "maintenance.issue.warnings.one": "1 git performance warning",
      "maintenance.issue.warnings.other": "{{count}} git performance warnings",
      "settings.gitWatcher": "Git status",
      "settings.gitWatcherDescription": "Refresh timing and watcher diagnostics for your folders.",
      "settings.gitWatcherSummary": "{{active}} active · {{idle}} idle",
      "settings.gitWatcherLastChecked": "{{time}} ago",
      "settings.gitWatcherSummaryChecked": "{{folders}} · last checked {{time}}",
      "settings.gitWatcherEmpty": "No folders to check yet.",
      "settings.gitWatcherSetup": "Status and setup",
      "settings.gitWatcherRefresh": "Refresh now",
      "settings.gitWatcherRefreshing": "Refreshing…",
      "settings.gitWatcherRefreshFailed": "Couldn't refresh Git status",
      "settings.gitWatcherGit": "Git used by Loom",
      "settings.gitWatcherSupport": "Built-in watcher",
      "settings.gitWatcherChecking": "Checking…",
      "settings.gitWatcherVersion": "Git {{version}}",
      "settings.gitWatcherSupported": "Supported",
      "settings.gitWatcherUnsupported": "Unsupported by this build",
      "settings.gitWatcherFolders": "Folders",
      "settings.gitWatcherFilter": "Filter folders",
      "settings.gitWatcherNoMatch": "No folders match your search.",
      "settings.gitWatcherFolder": "Folder",
      "settings.gitWatcherInterval": "Loom refresh",
      "settings.gitWatcherSeconds": "{{seconds}}s",
      "settings.gitWatcher.activity.current": "Current session",
      "settings.gitWatcher.activity.running": "Agent running",
      "settings.gitWatcher.activity.recent": "Recent session",
      "settings.gitWatcher.activity.idle": "Idle",
      "settings.gitWatcherRetry": "{{activity}} · retry",
      "settings.gitWatcherLastCheck": "Last Git check",
      "settings.gitWatcherDuration": "{{duration}} ms",
      "settings.gitWatcherCheckFailed": "Check failed",
      "settings.gitWatcherNotChecked": "Not checked yet",
      "settings.gitWatcherColumn": "Watcher",
      "settings.gitWatcher.config.configured": "Configured",
      "settings.gitWatcher.config.off": "Off",
      "settings.gitWatcher.config.hook": "External hook configured",
      "settings.gitWatcher.config.unavailable": "Configuration unavailable",
      "settings.gitWatcher.daemon.running": "Running",
      "settings.gitWatcher.daemon.stopped": "Not running",
      "settings.gitWatcher.daemon.unsupported": "Unsupported",
      "settings.gitWatcher.daemon.incompatible": "Unsupported in this folder",
      "settings.gitWatcher.daemon.unavailable": "Running state unavailable",
      "settings.gitWatcher.scope.local": "Repository config",
      "settings.gitWatcher.scope.global": "Global config",
      "settings.gitWatcher.scope.worktree": "Worktree config",
      "settings.gitWatcher.scope.system": "System config",
      "settings.gitWatcher.scope.command": "Command-line config",
      "settings.gitWatcherScope": "Config scope: {{scope}}",
      "settings.gitWatcherPolling":
        "While OpenCode is visible, the selected session’s folder refreshes about every 10s. Folders with a running agent and up to 10 other folders where a session ran in the past 24 hours get 20s. Idle folders and failed checks get 60s.",
      "settings.gitWatcherPolicy": "How refresh intervals are chosen",
      "settings.gitWatcherOptional": "Optional Git optimizations",
      "settings.gitWatcherSetupTitle": "Built-in file watcher",
      "settings.gitWatcherCacheTitle": "Untracked-file cache",
      "settings.gitWatcherCommands":
        "May speed up Git in a large local repository. If supported, time git status first, then run this in the repository’s main checkout.",
      "settings.gitWatcherStart":
        "Run {{command}} in the worktree to start the watcher, then compare a few runs with your earlier timings.",
      "settings.gitWatcherCache":
        "Helps Git skip unchanged directories when looking for untracked files. Run this in the repository, then run git status to initialize it.",
      "settings.gitWatcherUnavailable": "Unavailable",
      "settings.gitWatcherCopy": "Copy watcher command",
      "settings.gitWatcherCopyCache": "Copy untracked-cache command",
      "settings.gitWatcherCopyFailed": "Couldn’t copy the command",
      "settings.agentPrs": "When the agent opens a PR",
      "settings.agentPrsDescription":
        "When the agent creates a pull request with gh or a GitHub tool, open it in a tab beside the session, or offer it above the message box. A PR you ask the agent to show always gets a tab.",
      "settings.agentPrs.open": "Open in a PR tab",
      "settings.agentPrs.suggest": "Offer above the message box",
      "settings.agentPrs.off": "Do nothing",
      "settings.linear": "Linear",
      "settings.linearTeams": "Teams in the Sprint list",
      "settings.linearTeamsDescription":
        "Turn off the teams whose tickets you don't want in the PRs tab's Sprint list. Teams you join later are shown.",
      "settings.linearTeamCycle": "{{key}} · {{cycle}}",
      "settings.linearTeamNoCycle": "{{key}} · No current cycle",
      "settings.linearTeamsLoading": "Loading your Linear teams…",
      "settings.linearTeamsNone": "You aren't a member of any Linear team.",
      "settings.linearUnavailable": "Connect a Linear MCP server in OpenCode to choose teams.",
      "settings.linearTeamsFailed": "Couldn't load your Linear teams: {{message}}",
      "settings.linearTeamsRefresh": "Refresh",
      "settings.linearTeamsChoose": "Choose",
      "settings.linearTeamsSummary": "{{shown}} of {{total}} teams shown in the Sprint list.",
      "settings.linearAccount": "Linear account",
      "settings.linearAccountDescription":
        "Which Linear MCP server and sign-in Loom uses, who you're signed in as, and a way to reconnect.",
      "settings.linearAuthLoading": "Checking how Loom reaches Linear…",
      "settings.linearAuth.viewer": "Signed in as {{viewer}}.",
      "settings.linearAuth.connected": "Connected through the “{{server}}” MCP server with {{method}}.",
      "settings.linearAuth.credential": "OpenCode credential: {{account}}.",
      "settings.linearAuth.needsAuth": "The “{{server}}” MCP server needs you to sign in to Linear.",
      "settings.linearAuth.pending": "Connecting to the “{{server}}” MCP server…",
      "settings.linearAuth.disabled": "The “{{server}}” MCP server is turned off in OpenCode.",
      "settings.linearAuth.failed": "The “{{server}}” MCP server couldn't connect: {{message}}",
      "settings.linearMethod.oauth": "OAuth (OpenCode's sign-in)",
      "settings.linearMethod.key": "an API key",
      "settings.linearMethod.external": "an external sign-in",
      "settings.linearMethod.env": "the {{name}} environment variable",
      "settings.linearMethod.none": "its own configuration, without an OpenCode sign-in",
      "linear.signIn": "Sign in",
      "linear.reconnect": "Reconnect",
      "linear.signInWaiting": "Approve access in the browser, then come back here.",
      "linear.signInOpen": "Open browser again",
      "linear.signInCancel": "Cancel",
      "linear.signInCode": "Code or redirect URL",
      "linear.signInCodeHint":
        "If the browser shows a code, or can't get back to OpenCode, paste the code or the page's address here.",
      "linear.signInSubmit": "Submit",
      "linear.signedIn": "Signed in to Linear",
      "linear.signInFailed": "Linear sign-in failed",
      "linear.signInExpired": "The Linear sign-in expired. Start it again.",
      "linear.signInUnavailable": "This Linear MCP server doesn't offer a sign-in in OpenCode.",
      "prs.sprintNeedsAuth": "Sign in to Linear to see your sprint's pull requests.",
      "settings.sprintPrs": "Sprint pull requests",
      "settings.sprintPrsDescription":
        "In the PRs tab, list in-progress tickets in your Linear teams' current cycles that have an open pull request linked. Needs a Linear MCP server connected in OpenCode.",
      "agentPr.label": "PR #{{number}}",
      "agentPr.title": "The agent opened {{repo}}#{{number}}",
      "agentPr.labelMany": "{{count}} PRs",
      "agentPr.titleMany": "The agent opened {{count}} pull requests",
      "agentPr.show": "Show in PR panel",
      "agentPr.showOne": "Show #{{number}}",
      "agentPr.showAll": "Show all in PR panel",
      "agentPr.github": "Open on GitHub",
      "agentPr.dismiss": "Dismiss",
      "settings.fetch.0": "Off",
      "settings.fetch.1": "Every minute",
      "settings.fetch.3": "Every 3 minutes",
      "settings.fetch.10": "Every 10 minutes",
      "settings.leftMode": "Show in left sidebar",
      "settings.afterArchive": "After archiving the open session",
      "settings.afterArchiveDescription":
        "Where to go when the session you're in is archived. Without one to go back to, the session below it in the folder opens (or above, if it was last); when the folder has none left, a new session opens there.",
      "settings.afterArchive.previous": "Open the previous session",
      "settings.afterArchive.next": "Open the session below it",
      "settings.afterArchive.stay": "Stay on the archived session",
      "settings.searchClear": "Clear sidebar search",
      "settings.searchClearDescription":
        "When to clear the sidebar's search after you open a session from it. With a delay, typing in the search box again keeps it. Shift+Enter or Shift-click opens a session and keeps the search, and ↑ in the empty search box brings back earlier searches.",
      "settings.searchClear.open": "After opening a session",
      "settings.searchClear.10s": "10 seconds after opening a session",
      "settings.searchClear.30s": "30 seconds after opening a session",
      "settings.searchClear.1m": "1 minute after opening a session",
      "settings.searchClear.never": "Never",
      "settings.marquee": "Scroll long names on hover",
      "settings.marqueeDescription":
        "A cut-off folder, branch or session name scrolls to show the rest. When off, hovering shows the full name as a tooltip.",
      "settings.layout": "Session list",
      "settings.layoutDescription":
        "Group sessions under their folders, or list every session in one list, most recent first, with its folder name at the end of the row. Applies to the left sidebar and the pop-up's All tab.",
      "settings.layout.folders": "Grouped by folder",
      "settings.layout.sessions": "All sessions, most recent first",
      "settings.branchLine": "Show branch under folders",
      "settings.branchLineDescription": "The folder's current git branch, under its name.",
      "settings.gitLine": "Show git counts under folders",
      "settings.gitLineDescription":
        "Shows commits to pull (↓), commits to push (↑), changed files (✱) and a dot when the branch is behind its base. Click the dot to merge the base.",
      "settings.stripStyle": "Activity strip",
      "settings.stripStyleDescription":
        "A line under the left sidebar's search with sessions waiting for you, running and unread, and the folders' open PRs. Marks gives up to three sessions in a state a mark each that opens it. Larger groups show one icon and a number, and list just those sessions when clicked. When the line runs out of room, running, unread and PR groups also shrink to one icon and a number. Counts always shows one icon and a number per state. Off hides the strip.",
      "settings.stripStyle.marks": "Marks",
      "settings.stripStyle.counts": "Counts",
      "settings.stripStyle.off": "Off",
      "strip.waiting.one": "1 waiting for you",
      "strip.waiting.other": "{{count}} waiting for you",
      "strip.running.one": "1 running",
      "strip.running.other": "{{count}} running",
      "strip.unread.one": "1 unread",
      "strip.unread.other": "{{count}} unread",
      "strip.showAll": "Show all",
      "filter.title": "Filter sessions and folders",
      "filter.head": "Filter",
      "filter.waiting": "Waiting for you",
      "filter.running": "Running",
      "filter.unread": "Unread",
      "filter.other": "Other",
      "filter.hideIdleFolders": "Hide idle folders",
      "filter.idleFoldersHint": "No shown sessions, changes, commits to push or open PR",
      "filter.idleFoldersHint.ignoreChanges": "No shown sessions, commits to push or open PR",
      "filter.idleFoldersHint.ignoreAhead": "No shown sessions, changes or open PR",
      "filter.idleFoldersHint.ignoreBoth": "No shown sessions or open PR",
      "filter.ignoreChanges": "Ignore uncommitted changes",
      "filter.ignoreAhead": "Ignore commits to push",
      "filter.reset": "Reset",
      "filter.hideIdle": "Hide idle sessions",
      "filter.idleSessionsHint": "Not open, pinned, waiting, running or unread",
      "filter.idleAfter": "Idle after",
      "filter.idleAfter.0": "Now",
      "filter.idleAfter.1": "1d",
      "filter.idleAfter.3": "3d",
      "filter.idleAfter.7": "1w",
      "filter.idleAfter.14": "2w",
      "filter.idleAfter.21": "3w",
      "filter.idleAfterHint.0": "Idle as soon as it's read",
      "filter.idleAfterHint.1": "Idle after a day without activity",
      "filter.idleAfterHint.3": "Idle after 3 days without activity",
      "filter.idleAfterHint.7": "Idle after a week without activity",
      "filter.idleAfterHint.14": "Idle after 2 weeks without activity",
      "filter.idleAfterHint.21": "Idle after 3 weeks without activity",
      "filter.showing": "Showing {{states}}",
      "filter.hiding": "Hiding {{states}}",
      "filter.none": "Nothing matches the filter",
      "settings.activityTime": "Show last activity time",
      "settings.activityTimeDescription":
        "How long ago each session last ran, in the left sidebar. Always shown in the pop-up.",
      "settings.folderSize": "Folder name size",
      "settings.folderSizeDescription": "Text size for folder names in the left sidebar and the pop-up's All tab.",
      "settings.openIn": "Open folder in",
      "settings.openInDescription":
        "Automatic uses Cursor if installed, otherwise VS Code, or Off if neither is installed. Adds an item to the folder menu and buttons to Git changes and PR threads.",
      "settings.openIn.auto": "Automatic",
      "settings.openIn.autoResolved": "Automatic ({{app}})",
      "settings.openIn.none": "Off",
      "openIn.menu": "Open in {{app}}",
      "openIn.failed": "Couldn't open in {{app}}",
      "revealIn.menu": "Reveal in {{app}}",
      "settings.folderOrder": "Folder order",
      "settings.folderOrderDescription":
        "How folders are sorted in the left sidebar and the pop-up's All tab. Most recent puts the folder whose session last worked first.",
      "settings.folderOrder.name": "Alphabetical",
      "settings.folderOrder.recent": "Most recent activity first",
      "settings.sessionOrder": "Session order",
      "settings.sessionOrderDescription":
        "How sessions are sorted within each folder in the left sidebar and the pop-up's All tab. By status lists the ones waiting for you first, then unread, then running, then the rest, each group newest first. Pinned sessions stay on top either way.",
      "settings.sessionOrder.recent": "Most recent activity first",
      "settings.sessionOrder.status": "By status, then most recent",
      "settings.perFolder": "Sessions per folder",
      "settings.perFolderDescription":
        "How many sessions each folder lists before Show more, which then adds the same number again. Also applies to the pop-up's All tab.",
      "settings.leftModeDescription":
        "Loom's session list replaces the app's own in the left sidebar. When off, the app's list comes back and Loom stays in the ⌘⇧E pop-up.",
      "settings.modelPicker": "After creating a session",
      "settings.modelPickerDescription":
        "Applies to + in the sidebar and the pop-up's New tab. If there are no model aliases, Pick a model alias opens the session without a picker.",
      "settings.afterCreate.nothing": "Nothing",
      "settings.afterCreate.picker": "Open OpenCode's model picker",
      "settings.afterCreate.alias": "Pick a model alias",
      "aliases.title": "Model aliases",
      "aliases.description":
        "Named models, such as Review or Coding. By default, Loom asks which alias to use when you start a session.",
      "aliases.empty": "No model aliases yet",
      "aliases.add": "Add alias…",
      "aliases.edit": "Edit alias",
      "aliases.new": "New model alias",
      "aliases.model": "Model",
      "aliases.noModels": "No matching models",
      "aliases.delete": "Delete",
      "aliases.deleteTitle": "Delete the alias “{{name}}”?",
      "aliases.moveUp": "Move up",
      "aliases.moveDown": "Move down",
      "aliases.name": "Name",
      "aliases.namePlaceholder": "Review, Coding…",
      "aliases.searchModels": "Search models",
      "aliases.recent": "Recent",
      "aliases.reasoning": "Reasoning",
      "aliases.loading": "Loading models…",
      "aliases.cancel": "Cancel",
      "aliases.save": "Save",
      "aliases.unavailable": "Not available: {{model}}",
      "aliases.failed": "Couldn't set the model for “{{name}}”; the session uses its default model.",
      "aliases.back": "Back to folders",
      "aliases.stepTitle": "New session in {{folder}}",
      "aliases.searchAliases": "Search aliases",
      "aliases.defaultModel": "Default model",
      "aliases.otherModel": "Other model…",
      "aliases.remember": "Don't ask again",
      "aliases.rememberHint.sidebar":
        "+ in the sidebar uses what you pick from now on. Ask again in Loom's settings undoes it.",
      "aliases.rememberHint.popup":
        "The pop-up uses what you pick from now on. Ask again in Loom's settings undoes it.",
      "settings.remembered.sidebar": "Skip model alias step: + in the sidebar",
      "settings.remembered.popup": "Skip model alias step: in pop-up",
      "settings.rememberedDescription": "Always uses {{choice}}.",
      "settings.notRememberedDescription": "Off. Tick “Don't ask again” when picking a model alias.",
      "settings.askAgain": "Ask again",
      "newSession.askHint": "Hold or {{key}}-click to choose a model alias",
      "dialog.askAlias": "Choose model alias",
      "newSession.failed": "Couldn't create session",
      untitled: "Untitled session",
      root: "root",
      "root.description": "OpenCode's root folder for this project",
      showMore: "Show more",
      showLess: "Show less",
      "command.leftShow": "Show Loom in left sidebar",
      "command.leftHide": "Hide Loom from left sidebar",
      "left.failed": "Sessions sidebar couldn't load",
      "left.failedDescription": "The built-in sidebar is shown instead. The ⌘⇧E pop-up still works.",
      rename: "Rename",
      "rename.title": "Rename session",
      "rename.failed": "Couldn't rename session",
      move: "Move",
      "move.title": "Move “{{title}}” to",
      "move.current": "Current folder",
      "move.failed": "Couldn't move session",
      markUnread: "Mark as unread",
      markRead: "Mark as read",
      hideFolder: "Hide folder",
      "group.add": "Add to group",
      "group.addTitle": "Add “{{folder}}” to",
      "group.newWith": "New group with {{folders}}",
      "group.newWithDescription": "Also on {{branch}}",
      "group.new": "New group",
      "group.folders.one": "{{count}} folder",
      "group.folders.other": "{{count}} folders",
      "group.remove": "Remove from group",
      "group.edit": "Edit",
      "group.ungroup": "Ungroup",
      "group.createTitle": "New folder group",
      "group.editTitle": "Edit group",
      "group.name": "Name",
      "group.colour": "Colour",
      "group.colour.purple": "Purple",
      "group.colour.pink": "Pink",
      "group.colour.green": "Green",
      "group.colour.cyan": "Cyan",
      "group.colour.lime": "Lime",
      "group.colour.slate": "Slate",
      "group.colour.coral": "Coral",
      "group.colour.brown": "Brown",
      "group.colour.pear": "Pear",
      "group.icon": "Icon",
      "group.iconHint":
        "Optional. With an icon, the name shows when you point at the group unless you choose to always show it.",
      "group.showName": "Always show the name",
      "group.showNameHint": "Show the name next to the icon all the time, not just when you point at the group.",
      "group.noIcon": "No icon",
      "group.searchIcons": "Search icons",
      "group.allIcons": "All",
      "group.noIcons": "No matching icons",
      "group.create": "Create group",
      "group.save": "Save",
      "group.cancel": "Cancel",
      "group.collapse": "Collapse {{name}}",
      "group.expand": "Expand {{name}}",
      "group.drop": "Group",
      "group.dropAdd": "Add to group",
      "group.suggest": "{{count}} folders are on {{branch}}. Group them?",
      "group.suggestGroup": "Group",
      "group.suggestLater": "Not now",
      "settings.groupSuggestions": "Suggest folder groups",
      "settings.groupSuggestionsDescription":
        "Offers to group folders from different repositories that are on the same branch. Not now stops the offer for that branch.",
      "worktree.delete": "Delete worktree",
      "worktree.deleteTitle": "Delete the worktree “{{folder}}”?",
      "worktree.deleteDescription": "Removes {{path}} from disk.",
      "worktree.deleteKeepsBranch": "The branch {{branch}} stays.",
      "worktree.deleteDetached": "It isn't on a branch, so commits made here that no branch contains will be lost.",
      "worktree.dirtyTitle": "Delete {{folder}} with its changes?",
      "worktree.dirtyDescription": "It has uncommitted changes or untracked files. Deleting it loses them.",
      "worktree.deleteAnyway": "Delete anyway",
      "worktree.deleteChanges.one": "1 uncommitted change will be lost.",
      "worktree.deleteChanges.other": "{{count}} uncommitted changes will be lost.",
      "worktree.deleteSessions.one": "Its session is archived.",
      "worktree.deleteSessions.other": "Its {{count}} sessions are archived.",
      "worktree.deleteRunning": "A session in it is still running.",
      "worktree.deleteConfirm": "Delete",
      "worktree.deleting": "Deleting {{folder}}…",
      "worktree.deleted": "Deleted worktree {{folder}}",
      "worktree.deleteFailed": "Couldn't delete {{folder}}",
      "git.pull": "Pull",
      "git.push": "Push",
      "git.switch": "Switch branch",
      "git.switchTitle": "Switch branch in {{folder}}",
      "git.switchPlaceholder": "Search branches",
      "git.localBranches": "Local branches",
      "git.remoteBranches": "Remote branches",
      "git.openIn": "Checked out in {{folder}}",
      "git.baseBranch": "Base branch",
      "git.branchInUse":
        "{{branch}} is already checked out in {{folder}}. Git allows a branch in only one worktree at a time.",
      "git.branchesFailed": "Couldn't list branches",
      "git.details": "Show details",
      "git.showOutput": "Show output",
      "git.hideOutput": "Hide output",
      "git.title.pull": "Pull",
      "git.title.merge": "Merge base branch",
      "git.statusFailed": "Couldn't read git status",
      "git.running.merge": "Merging {{branch}}…",
      "git.mergeBase": "Merge {{base}}",
      "git.mergedBase": "Merged {{base}}",
      "git.mergedWithBackup": "Merged {{base}} · local changes reapplied, stash backup kept",
      "git.baseTip": "{{count}} behind {{base}} as of the last fetch · Merge {{base}}",
      "git.baseBehind": "{{count}} behind {{base}} as of the last fetch",
      "git.stashMerge": "Stash, merge and reapply",
      "git.stashWarning":
        "Stash local changes (including untracked files), merge {{base}} into {{branch}}, then reapply your changes? A named stash backup is kept.",
      "git.title.rebase": "Rebase onto base branch",
      "git.running.rebase": "Rebasing onto {{branch}}…",
      "git.rebaseBase": "Rebase {{base}}",
      "git.rebasedBase": "Rebased onto {{base}}",
      "git.rebasedWithBackup": "Rebased onto {{base}} · local changes reapplied, stash backup kept",
      "git.stashRebase": "Stash, rebase and reapply",
      "git.rebaseConfirm": "Rebase",
      "git.rebasePushedWarning":
        "Rebasing rewrites {{branch}}'s commits, and it's already pushed to {{upstream}}, so the next push has to be a force push.",
      "git.stashRebaseWarning":
        "Stash local changes (including untracked files), rebase {{branch}} onto {{base}}, then reapply your changes? A named stash backup is kept.",
      "folder.copyPath": "Copy path",
      "folder.copiedPath": "Copied path",
      "folder.copyPrLink": "Copy PR link",
      "folder.copiedPrLink": "Copied PR link",
      "folder.discard": "Discard changes",
      "folder.discardTitle.one": "Discard 1 change in {{folder}}?",
      "folder.discardTitle.other": "Discard {{count}} changes in {{folder}}?",
      "folder.discardDescription":
        "Staged and unstaged edits and untracked files move to a named stash, and the folder goes back to its last commit. Ignored files stay.",
      "folder.discardNone": "No changes to discard in {{folder}}",
      "folder.discarded": "Discarded changes in {{folder}}",
      "folder.discardedBackup": "Kept in stash {{stash}}. Get them back with git stash apply --index {{stash}}.",
      "folder.discardFailed": "Couldn't discard changes in {{folder}}",
      "folder.discardRemaining": "Left in place: {{paths}}. Git can't stash nested repositories or submodule edits.",
      "folder.copyFailed": "Couldn't copy to the clipboard",
      "git.title.push": "Push",
      "git.title.switch": "Switch branch",
      "git.running.pull": "Pulling…",
      "git.running.push": "Pushing…",
      "git.running.switch": "Switching to {{branch}}…",
      "git.upToDate": "Already up to date",
      "git.pulled": "Pulled",
      "git.pulledFiles.one": "Updated: 1 file changed",
      "git.pulledFiles.other": "Updated: {{count}} files changed",
      "git.pulledWithBackup": "Pulled · local changes reapplied, stash backup kept",
      "git.stashPull": "Stash, pull and reapply",
      "git.pushed": "Pushed",
      "git.pushedTo": "Pushed to {{ref}}",
      "git.switchedTo": "Switched to {{branch}}",
      "git.switchedWithBackup": "Switched to {{branch}} · local changes reapplied, stash backup kept",
      "git.stashSwitch": "Stash, switch and reapply",
      "git.failedGeneric": "git exited with an error",
      "git.fixInSession": "Fix in new session",
      "fix.actionPrompt":
        "I asked Loom to {{action}}, and it failed. The attached report says where and when it ran, what Git looked like just before, and the output.\n1. Compare the report with how things are now. The action may have partly happened, been done another way since, or no longer apply.\n2. Work out from the output why it failed.\n3. If it's still needed, finish it, as close to what I asked for as you can. If it's already done or no longer makes sense, tell me instead of redoing it.\n4. If it stopped on conflicts, resolve them so both sides' changes keep working. Stop and ask when you can't tell what the right result is, and don't abort without asking.\n5. Keep local work and existing commits. Don't force-push, reset, bypass hooks or discard anything beyond what I asked for without asking me first.\n6. Tell me what you did and where things stand now.",
      "fix.stashedPrompt":
        "I asked Loom to {{action}}, and it stopped partway. The attached report says where and when it ran, what Git looked like just before, and the output. Before starting, Loom stashed all local changes, staged and untracked included, as stash commit {{stash}}. That stash has not been applied yet.\n1. Compare the report with how things are now, and work out from the output what stopped it.\n2. If a merge or rebase is in progress, finish it, resolving each conflict so both sides' changes keep working. Stop and ask when you can't tell what the right result is, and don't abort without asking.\n3. If the action never got going and is still needed, do it now. If it no longer makes sense, tell me and go straight to restoring the changes.\n4. Restore the local changes exactly once with `git stash apply --index {{stash}}`. Resolve the conflicts it reports so the new code and the local changes both survive, and leave staged what the stash had staged.\n5. Keep stash {{stash}}; don't drop or pop it.\n6. Don't push, force-push, reset or discard changes.\n7. Tell me what you did and where the branch ended up.",
      "fix.reapplyPrompt":
        "I asked Loom to {{action}}. Loom set the local changes aside first, and putting them back failed. The attached report says where and when it ran, what Git looked like just before, and the output. Loom stashed all local changes, staged and untracked included, as stash commit {{stash}}, then ran `git stash apply --index {{stash}}` once, and that run stopped partway: the worktree may hold some of the changes, conflict markers, or none of them.\n1. Check from the report and the current state whether the action itself happened. Don't redo it here; if it didn't happen, tell me.\n2. Don't run `git stash apply` or `git stash pop` again; changes already restored would be applied twice.\n3. Compare the worktree with the stash: `git stash show -p --include-untracked {{stash}}` lists every stashed change, and `git diff {{stash}}^1 {{stash}}^2` shows which of them were staged.\n4. Resolve conflict markers and restore the missing changes by hand, so the current code and the local changes both survive. Stop and ask when you can't tell what the right result is.\n5. Stage exactly what the stash had staged.\n6. Keep stash {{stash}}; don't drop it.\n7. Don't push, reset, rebase or discard changes.\n8. Tell me what you did and list any changes you couldn't restore.",
      "git.maintenancePrompt":
        'Loom\'s health check suggests maintenance for the {{repo}} repository; its findings are attached. Clean it up without losing work.\n1. Look before changing anything: list local branches with their last commit date, upstream, whether a worktree has them checked out, whether they\'re merged into the default branch, and whether they have commits that exist on no other branch or remote. List stashes with their dates and messages. If `gh` is available, check which branches have open pull requests.\n2. Propose what to remove as two lists, branches and stashes, each item with a one-line reason, and wait for my go-ahead before deleting anything. Never propose the default branch, a branch checked out in any worktree, a branch with an open pull request, or a branch whose commits exist nowhere else. Stashes named "Loom merge…" or "Loom rebase…" are backups Loom kept; suggest dropping old ones, but keep those from the last 7 days.\n3. Stash positions are shared by every worktree of the repo, so re-read `git stash list` right before dropping and drop from the highest position down.\n4. Without asking you may run housekeeping that loses no work: `git worktree prune`, `git fetch --prune`, `git pack-refs --all` and `git gc` (without `--prune=now`). If `.git/gc.log` exists, read it, fix the cause if you can, then delete it. Ask before `git maintenance start`, since it changes global git config and installs a scheduled job.\n5. Finish with the branch, stash and object counts before and after, and what you left alone and why.',
      "git.continue": "Continue",
      "git.runningWarning": "A session in this folder is running. Changing files under it can confuse the agent.",
      "command.nav.show": "Show Home, Search and New session in left sidebar",
      "command.nav.hide": "Hide Home, Search and New session in left sidebar",
      pin: "Pin",
      unpin: "Unpin",
      pinGlobal: "Pin globally",
      unpinGlobal: "Unpin globally",
      pinned: "Pinned",
      running: "Running",
      waiting: "Waiting for you",
      "git.behind": "{{count}} to pull (as of the last fetch)",
      "git.ahead": "{{count}} to push",
      "git.changes": "{{count}} changed files",
      fork: "Fork",
      archive: "Archive",
      changes: "Changes",
      "changes.title": "Git changes",
      "changes.modeLabel": "Which changes",
      "changes.mode.unstaged": "Unstaged",
      "changes.commits": "Commits",
      "changes.allCommits": "All commits",
      "changes.commitNow": "now",
      "changes.noCommits": "No commits ahead of {{base}}",
      "changes.noBase": "No base branch found",
      "changes.comparedWith": "Compared with {{base}}",
      "changes.prTitle": "#{{number}} changes",
      "changes.prFromFolder":
        "#{{number}} ({{branch}}) at its latest commit on GitHub · diff from local clone {{folder}}",
      "changes.prFromGitHub":
        "#{{number}} ({{branch}}) at its latest commit on GitHub · diff from GitHub, no local clone of this repo",
      "changes.remoteCommits": "Without a local clone of this repo, commits aren't listed",
      "changes.remoteNoPatch": "GitHub doesn't show a diff for this file.",
      "changes.remoteTruncated": "GitHub lists only the first {{shown}} files of this pull request.",
      "changes.viewOnGitHub": "View on GitHub",
      "changes.skipped": "{{count}} unmodified lines not in this diff",
      "changes.retry": "Retry",
      "changes.cloneOffer": "{{folder}} has this repo. Read the PR from it for commits, full context and images.",
      "changes.cloneUse": "Use local clone",
      "changes.refreshFailed": "Couldn't refresh #{{number}} from GitHub. Showing what was loaded before.",
      "changes.prMoved": "#{{number}} has new commits. Its changes now show them.",
      "changes.prRetargeted": "#{{number}} now merges into {{base}}. Its changes were reloaded.",
      "changes.prSourceGone": "#{{number}} can't be read from {{folder}} anymore",
      "changes.prSourceNow": "Its changes are now read from {{folder}}.",
      "changes.prSourceGitHub": "Its changes now show GitHub's diff.",
      "changes.previewFetching": "Fetching #{{number}} from GitHub…",
      "changes.previewFailed": "Couldn't fetch #{{number}} from GitHub.",
      "changes.previewMismatch": "#{{number}} is in {{other}}, but this folder is {{repo}}.",
      "review.menu": "Review PR",
      "review.title": "Review PR in {{folder}}",
      "review.heldTitle": "Opening #{{number}} in {{folder}}",
      "review.heldDescription":
        "Its branch is already checked out there, and git can't check it out in {{source}} too.",
      "review.dirtyAskTitle.one": "{{folder}} has 1 uncommitted change",
      "review.dirtyAskTitle.other": "{{folder}} has {{count}} uncommitted changes",
      "review.dirtyAskDescription":
        "Checking out #{{number}} needs a clean folder. Discarding moves your changes to a named stash, so you can get them back. Opening without checkout keeps them and shows the PR beside your current branch.",
      "review.dirtyAskCancel": "Cancel",
      "review.dirtyAskNoCheckout": "Open without checkout",
      "review.dirtyAskDiscard": "Discard and check out",
      "review.search": "Search pull requests or paste a PR URL",
      "review.back": "Back",
      "review.none": "No open pull requests ready for review in this repo",
      "review.noRepo": "This folder's origin isn't on github.com.",
      "review.mismatch": "That pull request is in {{other}}, but this folder is {{repo}}.",
      "review.merged": "Merged",
      "review.closed": "Closed",
      "review.mergedHint": "Already merged · nothing left to review",
      "review.closedHint": "Closed without merging · nothing left to review",
      "review.fork": "Fork",
      "review.dirtyTitle": "{{folder}} has uncommitted changes",
      "review.whereTitle": "Where should #{{number}} be checked out?",
      "review.whereNoCheckout": "Where should #{{number}} open, without checking out?",
      "review.noCheckoutToggle": "No checkout",
      "review.noCheckoutToggleTitle": "Open the PR in a folder as it is, without checking out its branch",
      "review.newWorktreeNeedsCheckout": "Needs a checkout",
      "review.lastUsed": "Last used",
      "review.clean": "No uncommitted changes",
      "review.cleanRunning": "No uncommitted changes · a session here is running",
      "review.onBranch": "Already on this PR's branch · updates it",
      "review.onBranchDirty": "Already on this PR's branch · opens with your local changes",
      "review.reasonDirty.one": "1 uncommitted change",
      "review.reasonDirty.other": "{{count}} uncommitted changes",
      "review.reasonHeld": "The PR's branch is checked out in {{folder}}",
      "review.newWorktree": "New worktree",
      "review.searchFolders": "Search worktrees",
      "review.newWorktreeHint": "Creates {{name}} next to your other worktrees",
      "review.worktreeFailed": "Couldn't create a worktree for the review",
      "review.worktree":
        "{{branch}} is already checked out in {{folder}}. Review it there, or remove that worktree first.",
      "review.done": "Checked out #{{number}} for review",
      "git.title.review": "Review PR",
      "git.running.review": "Checking out {{branch}}…",
      "pr.openDiff": "Open the PR's changes",
      "changes.mode.staged": "Staged",
      "changes.mode.all": "Uncommitted",
      "changes.mode.turn": "Last agent turn",
      "changes.mode.turnHint": "Files the agent changed in its most recent turn in this session",
      "changes.turnNone": "The agent's last turn changed no files",
      "changes.turnUnavailable": "Not connected to the OpenCode server",
      "changes.collapseAll": "Collapse all files",
      "changes.expandAll": "Expand all files",
      "changes.expand": "Expand",
      "panel.fullWidth": "Full width",
      "panel.exitFullWidth": "Exit full width",
      "changes.more": "More options",
      "changes.section.diff": "Diff options",
      "changes.section.actions": "Actions",
      "changes.split": "Split view",
      "changes.unified": "Unified view",
      "changes.wordWrap": "Word wrap",
      "changes.ignoreWhitespace": "Ignore whitespace",
      "changes.lessContext": "Less context ({{count}} lines)",
      "changes.moreContext": "More context ({{count}} lines)",
      "changes.showAllLines": "Show all unmodified lines",
      "changes.restoreContext": "Show {{count}} lines of context",
      "changes.refresh": "Refresh",
      "changes.copyFiles": "Copy file list",
      "changes.copiedFiles.one": "Copied 1 file path",
      "changes.copiedFiles.other": "Copied {{count}} file paths",
      "changes.whitespaceOnly": "Only whitespace changes",
      "changes.showWhitespace": "Show whitespace",
      "changes.largeDiff": "Large diff (+{{added}} −{{deleted}} lines)",
      "changes.deletedFile": "Deleted file · {{deleted}} lines removed",
      "changes.lockfile": "Lockfile · +{{added}} −{{deleted}}",
      "changes.sr.added": "Added",
      "changes.sr.removed": "Removed",
      "changes.sr.modified": "Modified",
      "changes.sr.moved": "Moved",
      "changes.showDiff": "Show diff",
      "changes.commit.staged.one": "1 staged",
      "changes.commit.staged.other": "{{count}} staged",
      "changes.commit.nothingStaged": "Nothing staged",
      "changes.commit.placeholder": "Commit message",
      "changes.commit.draft": "Draft",
      "changes.commit.drafting": "Drafting…",
      "changes.commit.draftHint": "Generate a commit message from your changes",
      "changes.commit.draftFailed": "Couldn't draft commit message",
      "changes.commit.commit": "Commit",
      "changes.commit.committing": "Committing…",
      "changes.commit.commitAndPush": "Commit & Push",
      "changes.commit.pushing": "Pushing…",
      "changes.commit.needStage": "Stage at least one file to commit",
      "changes.commit.needMessage": "Enter a commit message",
      "changes.commit.committed": "Committed",
      "changes.commit.committedAndPushed": "Committed and pushed",
      "changes.commit.pushFailed": "Committed, but push failed",
      "changes.commit.failed": "Commit failed",
      "changes.commit.stageAll": "Stage all",
      "changes.commit.collapse": "Collapse commit box",
      "changes.commit.expand": "Expand commit box",
      "changes.comment": "Ask agent",
      "changes.commentHint": "Send a question or instruction about these lines to the agent in this session",
      "changes.commentPlaceholder": "Ask about these lines",
      "changes.attach": "Attach",
      "changes.attachHint": "Quote in the message box without sending",
      "changes.askFileTitle": "Ask agent about {{file}}",
      "changes.askFileHint": "The file's changes are attached, and the agent in this session gets your question.",
      "changes.askFilePlaceholder": "Ask about this file",
      "changes.explainMore": "More ways to ask the agent",
      "changes.attached": "Attached {{target}} to chat",
      "changes.send": "Send to agent",
      "changes.prComment": "Comment on PR #{{number}}",
      "changes.prCommentHint": "Post a review comment on these lines to PR #{{number}} on GitHub",
      "changes.prCommentOutside":
        "GitHub only takes comments on changed lines and up to 3 unchanged lines around them, within one section",
      "changes.prCommentTitle": "Review comment on PR #{{number}}",
      "changes.viewed": "Viewed",
      "changes.viewedHint": "Mark this file as viewed on the PR, as on GitHub",
      "changes.markViewed": "Mark as viewed",
      "changes.unmarkViewed": "Mark as not viewed",
      "changes.viewedChanged": "Changed since viewed",
      "changes.viewedChangedHint": "You marked this file viewed, then a later push changed it",
      "changes.viewedCountHint": "{{viewed}} of {{total}} viewed on the PR",
      "changes.hideViewed": "Hide viewed",
      "changes.allViewed": "Every file is viewed",
      "changes.toReview": "To review · {{count}}",
      "changes.viewedGroup": "Viewed · {{count}}",
      "changes.viewedFailed": "Couldn't mark the file as viewed",
      "changes.unviewedFailed": "Couldn't unmark the file",
      "changes.prCommentBehind":
        "Your checkout isn't at the PR's latest commit on GitHub. Pull the new commits (or push yours) to comment.",
      "changes.prCommentBase": "The PR's base commit isn't in this repo yet. Pull or fetch, then try again.",
      "changes.prCommentPreviewStale": "#{{number}} has newer commits on GitHub. Refresh the PR panel, then comment.",
      "changes.prCommentPreviewBase": "GitHub's base commit for this PR couldn't be fetched. Refresh to try again.",
      "changes.prCommentWhitespace": "Turn off Ignore whitespace to comment on the PR",
      "changes.prCommentPlaceholder": "Leave a comment",
      "changes.prVisible": "Visible on GitHub",
      "changes.prPost": "Post to GitHub",
      "changes.prPosting": "Posting…",
      "changes.prPosted": "Commented on PR #{{number}}",
      "changes.prPostFailed": "Couldn't post the comment",
      "changes.cancel": "Cancel",
      "changes.copy": "Copy",
      "changes.stageHunk": "Stage hunk",
      "changes.unstageHunk": "Unstage hunk",
      "changes.discardHunk": "Discard hunk",
      "changes.discardHunkTitle": "Discard this hunk in {{file}}?",
      "changes.stageLines": "Stage selected lines",
      "changes.unstageLines": "Unstage selected lines",
      "changes.discardLines": "Discard selected lines",
      "changes.discardLinesTitle": "Discard {{range}} in {{file}}?",
      "changes.stagedHunk": "Staged hunk",
      "changes.unstagedHunk": "Unstaged hunk",
      "changes.stagedLines": "Staged {{range}}",
      "changes.unstagedLines": "Unstaged {{range}}",
      "changes.undo": "Undo",
      "changes.movedTo": "↗ Moved to L{{line}}",
      "changes.movedFrom": "↙ Moved from L{{line}}",
      "changes.minimap": "Change overview",
      "changes.resetFilters": "Reset filters",
      "changes.hideFiles": "Hide file list",
      "changes.splitPaused": "Split view (shown as unified until the panel is wider)",
      "changes.resize": "Drag to resize, double-click to reset",
      "changes.showFiles": "Show file list",
      "changes.collapse": "Collapse",
      "changes.search": "Search files",
      "changes.filter": "Filter files",
      "changes.filterShow": "Show",
      "changes.filterReset": "Reset",
      "changes.filter.deleted": "Deleted files",
      "changes.filter.tests": "Test files",
      "changes.filter.generated": "Lock & generated",
      "changes.stageAll": "Stage all",
      "changes.filesChanged.one": "1 file changed",
      "changes.filesChanged.other": "{{count}} files changed",
      "changes.filesFiltered": "{{shown}} of {{total}} files",
      "changes.unlisted": "Showing {{shown}} of {{total}} changed files. File counts and line totals cover only these.",
      "changes.loading": "Loading…",
      "changes.none": "No changes",
      "changes.noneInMode": "No changes in this view.",
      "changes.binary": "Binary file",
      "changes.binaryChanged": "Binary file · {{from}} → {{to}}",
      "changes.binaryAdded": "Binary file added · {{size}}",
      "changes.binaryDeleted": "Binary file deleted · {{size}}",
      "changes.lfsHint": "Stored with Git LFS",
      "changes.lfsMissing": "LFS object not downloaded",
      "changes.imageTooLarge": "Too large to preview",
      "changes.imageUnreadable": "Can't display this image",
      "changes.lfsMovedIn": "Moved into Git LFS · {{from}} → {{to}}",
      "changes.lfsMovedOut": "Moved out of Git LFS · {{from}} → {{to}}",
      "changes.imageModes": "Image comparison",
      "changes.imageSide": "Side by side",
      "changes.imageSwipe": "Swipe",
      "changes.imageOnion": "Onion skin",
      "changes.imageSwipeLabel": "Swipe between before and after",
      "changes.imageOpacity": "After image opacity",
      "changes.imageZoomIn": "Click to view at actual size",
      "changes.imageZoomOut": "Click to fit",
      "changes.imageBefore": "Before",
      "changes.imageAfter": "After",
      "changes.imageAdded": "Added",
      "changes.imageDeleted": "Deleted",
      "changes.showSvgPreview": "Show preview",
      "changes.showSvgDiff": "Show diff",
      "changes.tooLarge": "This diff is too large to show",
      "changes.unmodified": "{{count}} unmodified lines",
      "changes.expandDown": "Show more lines below",
      "changes.expandUp": "Show more lines above",
      "changes.revert": "Discard changes",
      "changes.copyPath": "Copy path",
      "changes.copied": "Copied",
      "changes.copiedRange": "Copied {{range}}",
      "changes.explain": "Explain",
      "changes.explainPrompt":
        "In a short paragraph, explain the attached change and why it matters, the way a teammate would walk me through a diff. It's either selected lines, quoted in full, or a whole file, named with the git command that shows its diff (read the file itself if it's new). For selected lines, focus on those and bring in the rest of the file only where it's needed to make sense of them. I'll ask if I want more detail. Don't edit any files.",
      "changes.revertAll": "Discard all changes",
      "changes.revertFolder": "Discard changes in this folder",
      "changes.revertOne": "Discard changes in {{file}}?",
      "changes.revertMany": "Discard changes in {{count}} files?",
      "changes.revertDescription": "The file goes back to its last staged or committed version. This can't be undone.",
      "changes.revertUntracked":
        "New files are deleted, and changed files go back to their last staged or committed version. This can't be undone.",
      "changes.failed": "git failed",
      "archive.done": "Archived “{{title}}”",
      "archive.undo": "Undo",
      "archive.failed": "Couldn't archive session",
      "fork.title": "Fork from message",
      "fork.placeholder": "Choose where the fork starts",
      "fork.all": "Whole conversation",
      "fork.running": "Forking session…",
      "fork.failed": "Couldn't fork session",
      unreadCount: "{{count}} unread",
      "command.hidden": "Manage hidden folders…",
      "prompts.title": "Agent prompts",
      "prompts.description":
        "The instructions Loom's agent actions send, such as Explain, Fix and Draft. Edit one to change what the agent is asked to do.",
      "prompts.edit": "Edit",
      "prompts.customized": "Customized",
      "prompts.editTitle": "Edit prompt: {{name}}",
      "prompts.reset": "Reset to default",
      "prompts.resetShort": "Reset",
      "prompts.resetTitle": "Reset “{{name}}” to the default?",
      "prompts.resetDescription": "Your edited version is discarded and the built-in prompt is used from now on.",
      "prompts.defaultChanged": "Default updated",
      "prompts.defaultChangedNote":
        "The built-in prompt changed since you edited this one. Reset to default to see it; nothing changes until you save.",
      "prompts.cancel": "Cancel",
      "prompts.save": "Save",
      "prompts.vars": "Filled in when sent: {{vars}}.",
      "prompts.noVars": "",
      "prompts.context":
        "The code, threads or checks the action is about are always attached; an empty prompt uses the default.",
      "prompts.fixContext":
        "A report is always attached: the action, where and when it ran, the Git state just before, the pull request and inputs involved, and the output. An empty prompt uses the default.",
      "prompts.commitContext":
        "Recent commit subjects, the changed files and the diff are always added after it; an empty prompt uses the default.",
      "prompts.name.explain": "Explain changes",
      "prompts.name.commitDraft": "Draft commit message",
      "prompts.name.polish": "Polish writing",
      "prompts.where.polish": "Wand in commit messages and PR review fields.",
      "polish.context": "Only the selected text or field contents are sent.",
      "text.polishPrompt":
        "Fix grammar, spelling, punctuation and clarity. Keep the author's voice, language and meaning. Do not add content. Preserve Markdown, line breaks, code, suggestion blocks, links, issue references and mentions.",
      "polish.action": "Polish writing (⌘/Ctrl+Shift+E)",
      "polish.undo": "Undo",
      "polish.cancel": "Cancel polishing",
      "polish.pending": "Polishing text…",
      "polish.unchanged": "Already looks good",
      "polish.failed": "Couldn’t polish text",
      "settings.polish": "Show polish wand",
      "settings.polishDescription": "Show the writing shortcut in commit messages and PR review fields.",
      "prompts.name.askReview": "Ask about review feedback",
      "prompts.name.fixReview": "Fix review feedback",
      "prompts.name.fixCi": "Fix CI",
      "prompts.name.updateBase": "Update with base",
      "prompts.name.fixAction": "Fix a failed action",
      "prompts.name.fixStashed": "Fix an action stopped with stashed changes",
      "prompts.name.fixReapply": "Restore stashed changes",
      "prompts.name.maintenance": "Clean up a repository",
      "prompts.where.explain": "Git changes › Explain on a file header or on selected lines.",
      "prompts.where.commitDraft":
        "Git changes › Draft in the commit box. Generates the message without using the chat.",
      "prompts.where.askReview": "Pull request › Ask on a review thread, Ask all, or Conversation › Ask.",
      "prompts.where.fixReview": "Pull request › Fix on a review thread, Fix all, or Conversation › Fix.",
      "prompts.where.fixCi": "Pull request › Checks › Fix CI.",
      "prompts.where.updateBase": "Pull request › Fix conflicts, or Ask agent when the branch is behind its base.",
      "prompts.where.fixAction":
        "Fix in new session, after a Git, worktree or pull request action fails: pull, push, switch, merge or rebase, commit, stage, discard, review checkout, worktree changes, and pull request merges, reviews and comments. The action is filled in as what you asked for, such as “push feature-x”.",
      "prompts.where.fixStashed":
        "Fix in new session, after Stash, pull, merge or rebase and reapply stops before Loom puts the stashed changes back.",
      "prompts.where.fixReapply":
        "Fix in new session, after Loom stashed local changes for a pull, merge, rebase or switch and couldn't put them back.",
      "prompts.where.maintenance":
        "Git maintenance reminder or Settings › Repository maintenance › Clean up in new session.",
      "hidden.title": "Hidden folders",
      "hidden.description":
        "Folders hidden with Hide folder in the sidebar. Their sessions and git status stay out of Loom.",
      "hidden.empty": "No hidden folders",
      "hidden.show": "Show",
    },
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
      if (disposed || !sessionsLive() || snapshotTimer) return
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

    type ProjectInfo = Awaited<ReturnType<OpenCodeClient["project"]["list"]>>[number]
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

    type SessionInfo = Awaited<ReturnType<OpenCodeClient["session"]["get"]>>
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
          if (!info || disposed || (rowShownSeq.get(id) ?? 0) > seq) return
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

    const [gitStates, setGitStates] = createSignal<Record<string, GitState>>(
      Object.fromEntries(snapshot.git.map((state) => [state.directory, { ...state }])),
    )
    const [gitChecks, setGitChecks] = createStore<Record<string, GitCheck | undefined>>({})
    const gitDirectories = createMemo(() => {
      const hidden = new Set(stores.folders.value.hidden)
      return [
        ...new Set([
          ...projects().flatMap((project) => project.directories),
          ...(sessions() ?? []).map((session) => session.directory),
        ]),
      ]
        .filter((directory) => !hidden.has(directory))
        .sort()
    })
    const visibleGitDirectories = createMemo(() => new Set(gitDirectories()))
    const currentGitDirectory = () => {
      const current = ctx.sessions.current()
      if (current?.server.id === SERVER && visibleGitDirectories().has(current.directory)) return current.directory
    }
    const gitActivity = () => {
      const visible = visibleGitDirectories()
      const current = currentGitDirectory()
      const activity = new Map<string, GitFolderActivity>()
      if (current) activity.set(current, "current")
      const recent = new Map<string, number>()
      const since = Date.now() - GIT_RECENT_ACTIVITY_MS
      const data = server()?.data
      for (const id of busyRoots()) {
        const directory = sessionsById().get(id)?.directory ?? data?.session.get(id)?.location.directory
        if (directory && directory !== current && visible.has(directory)) {
          activity.set(directory, "running")
        }
      }
      for (const row of sessions() ?? []) {
        if (activity.has(row.directory) || !visible.has(row.directory)) continue
        const at = Math.max(row.busy ?? 0, row.idle ?? 0)
        if (at >= since) recent.set(row.directory, Math.max(at, recent.get(row.directory) ?? 0))
      }
      const lastWorked = [...recent].sort((a, b) => b[1] - a[1]).slice(0, GIT_RECENT_FOLDER_LIMIT)
      for (const [directory] of lastWorked) activity.set(directory, "recent")
      return activity
    }
    const gitCheckFailed = (directory: string) => !!gitChecks[directory] && !gitStates()[directory]
    const gitRefreshInterval = (directory: string, activity: GitFolderActivity) => {
      if (activity === "idle" || gitCheckFailed(directory)) return GIT_FULL_REFRESH_MS
      return activity === "current" ? GIT_REFRESH_MS : GIT_ACTIVE_REFRESH_MS
    }
    const gitChecked = new Map<string, number>()
    const gitPollAfter = new Map<string, number>()
    // Without saved states the first full check runs at once; with them it waits like any other, leaving the window's
    // few connections to the server to OpenCode's own startup requests. Until one succeeds, a failed check retries
    // with backoff.
    const gitCached = snapshot.git.length > 0
    let gitLoaded = false
    let gitFullRunning = false
    let gitSweepAgain = false
    let lastFullGit = 0
    let gitRetry = 0
    let gitTimer: ReturnType<typeof setTimeout> | undefined
    // Checks overlap (a single folder's after a git action, a slow full one), so each folder keeps the result of the
    // check that started last; one that started earlier would bring back the state from before the action.
    let gitSeq = 0
    const gitShownSeq = new Map<string, number>()
    const applyGit = (seq: number, directories: string[], states: GitState[], checks: GitCheck[] = []) => {
      const visible = visibleGitDirectories()
      const pending = directories.filter(
        (directory) => visible.has(directory) && (gitShownSeq.get(directory) ?? 0) < seq,
      )
      if (pending.length === 0) return
      const next = { ...gitStates() }
      const fresh = new Map(states.map((state) => [state.directory, state]))
      const reports = new Map(checks.map((check) => [check.directory, check]))
      const checked = Date.now()
      for (const directory of pending) {
        gitChecked.set(directory, checked)
        gitPollAfter.delete(directory)
        gitShownSeq.set(directory, seq)
        const state = fresh.get(directory)
        if (state) next[directory] = state
        else delete next[directory]
      }
      setGitStates(next)
      setGitChecks((previous) => {
        const updated: Record<string, GitCheck> = {}
        for (const directory of pending) {
          const report = reports.get(directory)
          if (report && (previous[directory]?.checkedAt ?? 0) <= report.checkedAt) updated[directory] = report
        }
        return updated
      })
      saveSnapshot()
    }
    const readGitBatches = async (
      ref: NonNullable<ReturnType<typeof server>>,
      directories: string[],
      options: {
        fresh?: boolean
        urgent?: boolean
        refreshWatcher?: boolean
        onChecked?: (directory: string) => void
      } = {},
    ) => {
      const active = () => !disposed && server()?.client === ref.client
      const activity = gitActivity()
      const priority = (directory: string) => GIT_FOLDER_PRIORITY[activity.get(directory) ?? "idle"]
      const ordered = [...new Set(directories)].sort((a, b) => priority(b) - priority(a))
      let succeeded = false
      for (let offset = 0; offset < ordered.length && active(); offset += GIT_STATE_BATCH_SIZE) {
        const batch = ordered
          .slice(offset, offset + GIT_STATE_BATCH_SIZE)
          .filter((directory) => visibleGitDirectories().has(directory))
        if (batch.length === 0) continue
        const seq = ++gitSeq
        const requestID = crypto.randomUUID()
        const rpc = ref.client.rpc(Loom)
        const unsubscribe = rpc.events.on("gitStateChecked", (event) => {
          const result = event.data as { requestID: string; directory: string; state?: GitState; check?: GitCheck }
          if (result.requestID === requestID && active()) {
            applyGit(seq, [result.directory], result.state ? [result.state] : [], result.check ? [result.check] : [])
            options.onChecked?.(result.directory)
          }
        })
        try {
          const lane: Lane = options.urgent || options.fresh ? "interactive" : "background"
          const { states, checks } = (await requests.schedule(
            lane,
            () =>
              rpc.gitState(
                {
                  directories: batch,
                  bases: baseHints(batch),
                  priorities: Object.fromEntries(
                    batch.map((directory) => [
                      directory,
                      Math.max(
                        priority(directory),
                        options.urgent ? GIT_STATUS_PRIORITY.refresh : GIT_STATUS_PRIORITY.idle,
                      ),
                    ]),
                  ),
                  requestID,
                  ...(options.fresh ? { fresh: true } : {}),
                  ...(options.refreshWatcher ? { refreshWatcher: true } : {}),
                },
                { signal: ctx.signal },
              ),
            { label: "gitState", signal: ctx.signal },
          )) as { states: GitState[]; checks?: GitCheck[] }
          if (active()) applyGit(seq, batch, states, checks)
          succeeded = true
        } catch {
          // A failed batch must not prevent checking the rest of the folders.
        } finally {
          unsubscribe()
          for (const directory of batch) options.onChecked?.(directory)
        }
      }
      return succeeded
    }
    const loadGit = async (sweep = false) => {
      const ref = server()
      if (!ref || disposed || document.hidden) return
      if (gitFullRunning) {
        gitSweepAgain = true
        return
      }
      const activity = gitActivity()
      const directories = gitDirectories().filter(
        (directory) => !gitChecked.has(directory) || (sweep && !activity.has(directory)),
      )
      if (sweep || lastFullGit === 0) lastFullGit = Date.now()
      if (directories.length === 0) return
      gitFullRunning = true
      try {
        const succeeded = await readGitBatches(ref, directories)
        if (disposed || server()?.client !== ref.client) return
        if (succeeded) {
          gitLoaded = true
        } else if (!gitLoaded && !gitSweepAgain) {
          clearTimeout(gitTimer)
          gitTimer = setTimeout(() => void loadGit(), retryDelay(gitRetry++))
        }
      } finally {
        gitFullRunning = false
        if (gitSweepAgain && !disposed) {
          gitSweepAgain = false
          scheduleGit()
        }
      }
    }
    const scheduleGit = () => {
      clearTimeout(gitTimer)
      gitTimer = setTimeout(() => void loadGit(), gitLoaded || gitFullRunning || gitCached ? GIT_DEBOUNCE_MS : 0)
    }
    // A folder's status can take seconds in a large repo, so a burst of actions on it runs one check at a time plus a
    // single follow-up that starts after the last of them.
    const gitRefreshing = new Set<string>()
    const gitRefreshAgain = new Set<string>()
    /** Rechecks just these folders, right away, after a git action changed them. */
    const refreshGitFor = async (directories: string[]) => {
      const ref = server()
      if (!ref || disposed) return
      const visible = visibleGitDirectories()
      const wanted: string[] = []
      for (const directory of new Set(directories)) {
        if (!visible.has(directory)) continue
        if (gitRefreshing.has(directory)) gitRefreshAgain.add(directory)
        else wanted.push(directory)
      }
      if (wanted.length === 0) return
      for (const directory of wanted) gitRefreshing.add(directory)
      try {
        await readGitBatches(ref, wanted, { fresh: true })
      } finally {
        for (const directory of wanted) gitRefreshing.delete(directory)
        const again = wanted.filter((directory) => gitRefreshAgain.delete(directory))
        if (again.length > 0) void refreshGitFor(again)
      }
    }
    // Remote refs are shared by a repository's worktrees, so a pull or fetch can move all of their counts.
    const withSiblingWorktrees = (directories: string[]) =>
      directories.flatMap(
        (directory) =>
          projects().find((project) => project.directories.includes(directory))?.directories ?? [directory],
      )
    const gitPolling = new Set<string>()
    const pollActiveGit = (ref: NonNullable<ReturnType<typeof server>>, now: number) => {
      const due = new Set<string>()
      for (const [directory, activity] of gitActivity()) {
        const checked = gitChecked.get(directory)
        const interval = gitRefreshInterval(directory, activity)
        const nextCheck = Math.max((checked ?? 0) + interval, gitPollAfter.get(directory) ?? 0)
        if (gitPolling.has(directory) || now < nextCheck) continue
        gitPolling.add(directory)
        gitPollAfter.set(directory, now + interval)
        due.add(directory)
      }
      if (due.size === 0) return
      const release = (directory: string) => {
        if (due.delete(directory)) gitPolling.delete(directory)
      }
      void readGitBatches(ref, [...due], { onChecked: release }).finally(() => due.forEach(release))
    }
    const gitInterval = setInterval(() => {
      const ref = server()
      if (document.hidden || !ref) return
      const now = Date.now()
      pollActiveGit(ref, now)
      if (!gitFullRunning && now - lastFullGit >= GIT_FULL_REFRESH_MS) {
        clearTimeout(gitTimer)
        void loadGit(true)
      }
    }, GIT_TICK_MS)
    const refreshCurrentGit = () => {
      const ref = server()
      const directory = currentGitDirectory()
      if (ref && directory && !document.hidden) void readGitBatches(ref, [directory], { urgent: true })
    }

    // Asks the server to fetch, while this window is focused; the server decides which repos are due, so frequent
    // asks from several windows still fetch each repo at most once per period. It answers at once and reports each
    // repository that fetched with a `fetched` event (see below).
    const fetchRemotes = async () => {
      const ref = server()
      const directories = gitDirectories()
      const minutes = stores.fetch.value.minutes
      if (!ref || minutes <= 0 || directories.length === 0 || document.hidden || !document.hasFocus()) return
      try {
        const rpc = ref.client.rpc(Loom)
        const { fetched } = (await requests.schedule(
          "maintenance",
          () => rpc.gitFetch({ directories, periodMs: minutes * 60_000 }),
          { label: "gitFetch" },
        )) as { fetched: string[] }
        if (fetched.length > 0) void refreshGitFor(withSiblingWorktrees(fetched))
      } catch {
        // The server part may still be loading; the next tick retries.
      }
    }
    const fetchInterval = setInterval(() => void fetchRemotes(), GIT_FETCH_TICK_MS)
    const onFocus = () => {
      refreshCurrentGit()
      void fetchRemotes()
    }
    window.addEventListener("focus", onFocus)
    onCleanup(() => {
      clearInterval(fetchInterval)
      window.removeEventListener("focus", onFocus)
    })
    const onVisible = () => {
      if (document.hidden) return
      refreshCurrentGit()
      if (!gitLoaded) scheduleGit()
    }
    document.addEventListener("visibilitychange", onVisible)
    onCleanup(() => {
      clearTimeout(gitTimer)
      clearInterval(gitInterval)
      document.removeEventListener("visibilitychange", onVisible)
    })
    createEffect(on(currentGitDirectory, refreshCurrentGit))
    createKeyed(
      () => gitDirectories().join("\n"),
      () => {
        const visible = visibleGitDirectories()
        const states = gitStates()
        const retained = Object.entries(states).filter(([directory]) => visible.has(directory))
        if (retained.length < Object.keys(states).length) {
          setGitStates(Object.fromEntries(retained))
          saveSnapshot()
        }
        for (const directory of gitChecked.keys()) {
          if (visible.has(directory)) continue
          gitChecked.delete(directory)
          gitShownSeq.delete(directory)
          setGitChecks(directory, undefined)
        }
        for (const directory of gitPollAfter.keys()) {
          if (!visible.has(directory)) gitPollAfter.delete(directory)
        }
        scheduleGit()
      },
    )
    createKeyed(
      () => server()?.data,
      (data) => {
        scheduleGit()
        // Session activity rechecks just the session's folder; a folder not listed yet waits for the full check.
        const sessionChanged = (sessionID: string) => {
          const directory = sessionsById().get(sessionID)?.directory ?? data.session.get(sessionID)?.location.directory
          if (directory) void refreshGitFor([directory])
          else scheduleGit()
        }
        onCleanup(
          data.on("session.step.ended", (event) => {
            // A step that reports its touched files and touched none (a plain reply) can't have moved the counts.
            if (event.data.files?.length === 0) return
            sessionChanged(event.data.sessionID)
          }),
        )
        onCleanup(data.on("session.shell.ended", (event) => sessionChanged(event.data.sessionID)))
        // The end of a run catches anything a step didn't report.
        onCleanup(data.on("session.idle", (event) => sessionChanged(event.data.sessionID)))
        onCleanup(
          data.on("vcs.branch.updated", (event) => {
            const directory = event.location?.directory
            if (directory) void refreshGitFor([directory])
            else scheduleGit()
          }),
        )
      },
    )
    // Git actions from any window report their folder.
    createEffect(() => {
      const ref = server()
      if (!ref) return
      const rpc = ref.client.rpc(Loom)
      onCleanup(rpc.events.on("changed", (event) => void refreshGitFor([event.data.directory as string])))
      // A fetch moves remote refs, which every worktree of the repository shares.
      onCleanup(
        rpc.events.on(
          "fetched",
          (event) => void refreshGitFor(withSiblingWorktrees(event.data.directories as string[])),
        ),
      )
    })

    // The plugin's own git check reports the branch together with the counts, so prefer it and fall back to
    // OpenCode's tracking until the first check returns or for folders it cannot read.
    const synced = new Set<string>()
    const branch = (directory: string) => {
      const state = gitStates()[directory]
      if (state) return state.branch
      const data = server()?.data
      if (!data) return undefined
      if (!synced.has(directory)) {
        synced.add(directory)
        void data.location.vcs.sync({ directory }).catch(() => synced.delete(directory))
      }
      return data.location.vcs.info({ directory })?.branch.current
    }

    const [branchPrs, setBranchPrs] = createSignal<Record<string, BranchPullRequest>>(
      Object.fromEntries(snapshot.prs.map(({ directory, ...pr }) => [directory, pr])),
    )
    let branchPrsDisabled = false
    let branchPrsGen = 0
    // Until a load succeeds, a failed one retries with backoff rather than waiting for the next refresh.
    let branchPrsLoaded = false
    let branchPrsRetry = 0
    const branchPrsHoldUntil = Date.now() + BRANCH_PRS_STARTUP_MS
    let branchPrTimer: ReturnType<typeof setTimeout> | undefined
    // One load runs at a time; asks meanwhile share a single follow-up, forced if any of them was.
    let branchPrsRunning = false
    let branchPrsAgain: boolean | undefined
    const branchPairs = createMemo(() =>
      gitDirectories().flatMap((directory) => {
        const current = branch(directory)
        return current ? [{ directory, branch: current }] : []
      }),
    )
    const loadBranchPrs = async (force = false) => {
      const ref = server()
      const folders = branchPairs()
      if (!ref || folders.length === 0) return
      if (branchPrsDisabled && !force) return
      if (branchPrsRunning) {
        branchPrsAgain = !!branchPrsAgain || force
        return
      }
      branchPrsRunning = true
      const current = ++branchPrsGen
      try {
        const rpc = ref.client.rpc(Loom)
        const result = (await requests.schedule("background", () => rpc.githubBranchPullRequests({ folders }), {
          label: "githubBranchPullRequests",
        })) as BranchPullRequests
        if (current !== branchPrsGen) return
        branchPrsLoaded = true
        if (result.status === "missing" || result.status === "logged-out") {
          branchPrsDisabled = true
          setBranchPrs({})
          saveSnapshot()
          return
        }
        if (result.status === "ok") {
          branchPrsDisabled = false
          setBranchPrs(result.prs)
          saveSnapshot()
          // gh works, so the PRs tab's list is fetched now rather than when the tab first opens.
          if (prs() === undefined) void loadPrs("background")
        }
      } catch {
        if (disposed || branchPrsLoaded || current !== branchPrsGen) return
        clearTimeout(branchPrTimer)
        branchPrTimer = setTimeout(() => void loadBranchPrs(force), retryDelay(branchPrsRetry++))
      } finally {
        branchPrsRunning = false
        const again = branchPrsAgain
        branchPrsAgain = undefined
        if (again !== undefined && !disposed) void loadBranchPrs(again)
      }
    }
    const scheduleBranchPrs = (force = false) => {
      clearTimeout(branchPrTimer)
      const wait = Math.max(GIT_DEBOUNCE_MS, branchPrsHoldUntil - Date.now())
      branchPrTimer = setTimeout(() => void loadBranchPrs(force), wait)
    }
    createKeyed(
      () =>
        branchPairs()
          .map((item) => `${item.directory}\0${item.branch}`)
          .join("\n"),
      () => scheduleBranchPrs(),
    )
    const branchPrInterval = setInterval(() => {
      if (!document.hidden && document.hasFocus()) void loadBranchPrs()
    }, BRANCH_PRS_REFRESH_MS)
    onCleanup(() => {
      clearTimeout(branchPrTimer)
      clearInterval(branchPrInterval)
    })
    // Applies what the PR panel just loaded to the folders showing that PR, ahead of the sidebar's next refresh.
    type LoadedPr = NonNullable<PullRequestDetails["pr"]>
    const setBranchPrStatus = (target: LoadedPr, waiting: number) => {
      const { review, checks, mergeState, title } = target
      const state = target.state === "MERGED" ? "merged" : target.draft ? "draft" : "open"
      const approvals = target.reviewers.filter((reviewer) => reviewer.state === "approved").length
      const current = branchPrs()
      let next: typeof current | undefined
      for (const [dir, pr] of Object.entries(current)) {
        if (!isPr(pr, target)) continue
        if (target.state === "CLOSED") {
          next ??= { ...current }
          delete next[dir]
          continue
        }
        if (
          pr.title === title &&
          pr.state === state &&
          pr.waiting === waiting &&
          pr.review === review &&
          pr.checks === checks &&
          pr.mergeState === mergeState &&
          (pr.approvals ?? 0) === approvals
        )
          continue
        next ??= { ...current }
        next[dir] = { ...pr, state, waiting, review, checks, mergeState, approvals, title }
      }
      if (!next) return
      // Drops any sidebar load already in flight, which may have been answered before the panel's load.
      branchPrsGen++
      setBranchPrs(next)
      saveSnapshot()
    }
    const branchPr = (directory: string) => {
      const current = branchPrs()[directory]
      return current && current.branch === branch(directory) ? current : undefined
    }
    // The panel keys PRs by the repo name of whatever opened it, and a folder's remote URL may differ in case. Lists are
    // in write order, so the last match is the latest.
    const prEntries = <T extends { key: string }>(list: readonly T[], key: string) =>
      list.filter((entry) => entry.key.toLowerCase() === key.toLowerCase())
    const dropPrEntries = (list: { key: string }[], key: string) => {
      for (let index = list.length - 1; index >= 0; index--)
        if (list[index]!.key.toLowerCase() === key.toLowerCase()) list.splice(index, 1)
    }
    const prEntry = <T extends { key: string }>(list: readonly T[], repo: string, number: number) =>
      prEntries(list, `${repo}#${number}`).at(-1)
    const unreadOf = (repo: string, number: number) => prEntry(stores.convoUnread.value.list, repo, number)?.count ?? 0
    // Someone else commented after the PR panel last loaded this PR, or on a PR never loaded there.
    const commentedSince = (pr: BranchPullRequest) => {
      if (!pr.othersCommentedAt || !stores.convoLatest.ready()) return false
      const loaded = prEntry(stores.convoLatest.value.list, pr.repo, pr.number)?.at
      return loaded === undefined || pr.othersCommentedAt > loaded
    }
    // The one mark beside an open PR's icon, most urgent first: attention (changes requested, failing checks or
    // conflicts), unresolved (review threads waiting for you, or unread conversation comments on your own PR, since
    // reading them is only tracked here and nothing you do on GitHub clears them), running (checks in progress),
    // waiting (blocked though reviews are satisfied; GitHub reports BEHIND only when an up-to-date branch is required
    // and nothing else blocks), ready (mergeable with reviews satisfied), or none worth showing. Reviews are satisfied
    // when approved, or when the repo requires none and GitHub reports no review decision.
    type PrReadiness = "attention" | "unresolved" | "running" | "waiting" | "ready"
    const prReadiness = (pr: BranchPullRequest): PrReadiness | undefined => {
      if (pr.state !== "open") return undefined
      if (pr.review === "CHANGES_REQUESTED" || pr.checks === "FAILURE" || pr.checks === "ERROR") return "attention"
      if (pr.mergeState === "DIRTY") return "attention"
      if ((pr.waiting ?? 0) > 0) return "unresolved"
      if (!pr.byOthers && (unreadOf(pr.repo, pr.number) > 0 || commentedSince(pr))) return "unresolved"
      if (pr.checks === "PENDING" || pr.checks === "EXPECTED") return "running"
      const reviewed = pr.review !== "REVIEW_REQUIRED"
      if (pr.mergeState === "BEHIND" || (pr.mergeState === "BLOCKED" && reviewed)) return "waiting"
      if ((pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS") && reviewed) return "ready"
      return undefined
    }
    type PrFact = { label: string; tone: "good" | "bad" | "wait" | "neutral" | "new" }
    const prStateLabel = (pr: BranchPullRequest) =>
      ctx.t(pr.state === "draft" ? "prs.draft" : pr.state === "merged" ? "pr.merged" : "pr.open")
    // What GitHub reported about an open PR's review, checks and merging, one fact each, plus how far an unmerged PR's
    // folder is behind its base as of the last fetch.
    const prFacts = (pr: BranchPullRequest, directory?: string): PrFact[] => {
      const unread = pr.state === "merged" ? 0 : unreadOf(pr.repo, pr.number)
      const unreadFact: PrFact[] =
        unread > 0
          ? [{ label: ctx.plural("prs.unreadComments", unread), tone: "new" }]
          : pr.state !== "merged" && commentedSince(pr)
            ? [{ label: ctx.t("prs.newComments"), tone: "new" }]
            : []
      const base = pr.state !== "merged" && directory ? baseState(directory) : undefined
      const baseFact: PrFact[] = base?.count
        ? [{ label: ctx.t("git.baseBehind", { base: base.label, count: base.count }), tone: "neutral" }]
        : []
      if (pr.state !== "open") return [...baseFact, ...unreadFact]
      const facts: PrFact[] = []
      if (pr.review === "APPROVED") {
        const approvals = pr.approvals ?? 0
        facts.push({
          label: approvals > 1 ? ctx.t("prs.approvedCount", { count: approvals }) : ctx.t("prs.approved"),
          tone: "good",
        })
      }
      if (pr.review === "CHANGES_REQUESTED") facts.push({ label: ctx.t("prs.changes"), tone: "bad" })
      if (pr.review === "REVIEW_REQUIRED") facts.push({ label: ctx.t("prs.reviewRequired"), tone: "neutral" })
      if (pr.checks === "SUCCESS") facts.push({ label: ctx.t("prs.checksPassed"), tone: "good" })
      if (pr.checks === "FAILURE" || pr.checks === "ERROR")
        facts.push({ label: ctx.t("prs.checksFailed"), tone: "bad" })
      if (pr.checks === "PENDING" || pr.checks === "EXPECTED")
        facts.push({ label: ctx.t("prs.checksRunning"), tone: "wait" })
      if (pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS")
        facts.push({ label: ctx.t("pr.readyToMerge"), tone: "good" })
      if (pr.mergeState === "DIRTY") facts.push({ label: ctx.t("pr.conflicts"), tone: "bad" })
      if (pr.mergeState === "BEHIND") facts.push({ label: ctx.t("prs.behindBlocks"), tone: "neutral" })
      facts.push(...baseFact)
      // GitHub doesn't say which rule blocks, so the line shows only when no other fact accounts for it.
      const blockExplained =
        pr.review === "REVIEW_REQUIRED" ||
        pr.review === "CHANGES_REQUESTED" ||
        (!!pr.checks && pr.checks !== "SUCCESS") ||
        !!pr.waiting
      if (pr.mergeState === "BLOCKED" && !blockExplained) facts.push({ label: ctx.t("pr.blocked"), tone: "neutral" })
      if (pr.waiting) facts.push({ label: ctx.plural("prs.waitingForYou", pr.waiting), tone: "new" })
      return [...facts, ...unreadFact]
    }
    // One line for screen readers; the tooltip shows the same as a card.
    const prSummary = (pr: BranchPullRequest, directory?: string, showRepo?: boolean) =>
      [
        `${showRepo ? `${pr.repo.split("/").pop()} ` : ""}#${pr.number}`,
        prStateLabel(pr),
        ...prFacts(pr, directory).map((fact) => fact.label),
      ].join(" · ") + ` — ${pr.title}`
    // `showRepo` names the repository where no folder row next to the icon does.
    const PrTooltip = (props: { pr: BranchPullRequest; directory?: string; showRepo?: boolean }) => (
      <div class="wts-pr-tip">
        <div class="wts-pr-tip-head">
          <Show when={props.showRepo}>
            <span class="wts-pr-tip-repo">{props.pr.repo.split("/").pop()}</span>
          </Show>
          <span class="wts-pr-tip-num">#{props.pr.number}</span>
          <span class="wts-pr-tip-state" data-state={props.pr.state}>
            {prStateLabel(props.pr)}
          </span>
        </div>
        <div class="wts-pr-tip-title">{props.pr.title}</div>
        <Show when={prFacts(props.pr, props.directory).length > 0}>
          <div class="wts-pr-tip-facts">
            <For each={prFacts(props.pr, props.directory)}>
              {(fact) => (
                <span class="wts-pr-tip-fact" data-tone={fact.tone}>
                  <span class="wts-pr-tip-glyph" aria-hidden="true">
                    <Show when={fact.tone !== "wait"} fallback={<span class="wts-spinner" />}>
                      {fact.tone === "good" ? "✓" : fact.tone === "bad" ? "✕" : "•"}
                    </Show>
                  </span>
                  {fact.label}
                </span>
              )}
            </For>
          </div>
        </Show>
      </div>
    )

    const folderGroups = () => withKnownColors(stores.folderGroups.value.list)
    const setFolderGroups = (list: readonly FolderGroup[]) => stores.folderGroups.set({ list: [...list] })
    const groupFor = (directory: string) => groupOf(folderGroups(), directory)
    // After a full load: folders whose worktree or project was removed leave their group, and empty groups go.
    const pruneFolderGroups = () => {
      const list = folderGroups()
      if (!stores.folderGroups.ready() || list.length === 0) return
      const known = new Set([
        ...projects().flatMap((project) => project.directories),
        ...(sessions() ?? []).map((session) => session.directory),
      ])
      const next = pruneGroups(list, (directory) => known.has(directory))
      if (next.length !== list.length || next.some((group, index) => group.members !== list[index].members))
        setFolderGroups(next)
    }

    // "#123" also matches the folder whose checked-out branch has pull request 123, and a group's name matches all of
    // its folders.
    const folderMatches = (directory: string, needle: string) =>
      basename(directory).toLowerCase().includes(needle) ||
      !!groupFor(directory)?.name.toLowerCase().includes(needle) ||
      (stores.branchLine.value.shown && (branch(directory) ?? "").toLowerCase().includes(needle)) ||
      (/^#\d+$/.test(needle) && branchPr(directory)?.number === Number(needle.slice(1)))
    const sessionMatches = (session: SessionRow, needle: string) =>
      !needle || session.title.toLowerCase().includes(needle) || folderMatches(session.directory, needle)

    // The sidebar filter: `session` keeps matching sessions, `folder` keeps matching folders. `focus` (a strip group)
    // also drops folders left without sessions and opens collapsed ones. `all` lifts the per-folder session limit so
    // every match lists; hiding idle sessions alone keeps the limit.
    type Narrow = {
      session?: (session: SessionRow) => boolean
      folder?: (directory: string) => boolean
      focus?: boolean
      all?: boolean
    }
    // Sessions in a folder, newest first. Sorting by status puts waiting ones first, then unread, then running, then the
    // rest, each group newest first; the open session keeps the rank it had when it was opened (see heldRank).
    const SESSION_STATUS_RANK = { waiting: 0, unread: 1, running: 2, other: 3 } as const
    const statusRank = (session: SessionRow) => {
      const held = heldRank()
      return held?.id === session.id ? held.rank : SESSION_STATUS_RANK[stripKindOf(session) ?? "other"]
    }
    const sessionOrder = (a: SessionRow, b: SessionRow) => {
      if (stores.sessionOrder.value.by === "status") {
        const gap = statusRank(a) - statusRank(b)
        if (gap) return gap
      }
      return b.updated - a.updated
    }
    const groupsFor = (needle: string, narrow?: Narrow): ProjectGroup[] | undefined => {
      const keep = narrow?.session
      const rows = sessions()
      if (!rows) return undefined
      const groups = new Map<string, ProjectGroup>()
      const worktrees = new Map<string, WorktreeGroup>()
      const worktreeOf = (project: ProjectGroup, directory: string) => {
        const key = `${project.id}\n${directory}`
        let worktree = worktrees.get(key)
        if (!worktree) {
          worktree = { directory, updated: 0, sessions: [] }
          project.worktrees.push(worktree)
          worktrees.set(key, worktree)
        }
        return worktree
      }

      for (const info of projects()) {
        const project: ProjectGroup = {
          id: info.id,
          name: info.name,
          canonical: info.canonical,
          updated: info.active,
          worktrees: [],
        }
        for (const directory of info.directories) worktreeOf(project, directory)
        groups.set(info.id, project)
      }

      for (const row of rows) {
        if (!sessionMatches(row, needle) || (keep && !keep(row))) continue
        let project = groups.get(row.projectID)
        if (!project) {
          project = {
            id: row.projectID,
            name: basename(row.directory),
            canonical: undefined,
            updated: 0,
            worktrees: [],
          }
          groups.set(row.projectID, project)
        }
        const worktree = worktreeOf(project, row.directory)
        worktree.sessions.push(row)
        worktree.updated = Math.max(worktree.updated, row.updated)
        project.updated = Math.max(project.updated, row.updated)
      }

      let list = [...groups.values()]
      const hidden = new Set(stores.folders.value.hidden)
      if (hidden.size > 0) {
        for (const project of list) {
          project.worktrees = project.worktrees.filter((worktree) => !hidden.has(worktree.directory))
        }
        list = list.filter((project) => project.worktrees.length > 0)
      }
      if (needle) {
        for (const project of list) {
          project.worktrees = project.worktrees.filter(
            (worktree) => worktree.sessions.length > 0 || folderMatches(worktree.directory, needle),
          )
        }
        list = list.filter((project) => project.worktrees.length > 0 || project.name.toLowerCase().includes(needle))
      }
      if (narrow) {
        const folder = narrow.folder
        for (const project of list) {
          project.worktrees = project.worktrees.filter(
            (worktree) => (!folder || folder(worktree.directory)) && (!narrow.focus || worktree.sessions.length > 0),
          )
        }
        list = list.filter((project) => project.worktrees.length > 0)
      }
      list.sort((a, b) => b.updated - a.updated)
      for (const project of list) {
        project.worktrees.sort((a, b) => {
          if (a.directory === project.canonical) return -1
          if (b.directory === project.canonical) return 1
          return b.updated - a.updated
        })
        for (const worktree of project.worktrees) worktree.sessions.sort(sessionOrder)
      }
      return list
    }

    const collapsed = (key: string) => stores.tree.value.collapsed.includes(key)
    const toggleCollapsed = (key: string) =>
      stores.tree.update((draft) => {
        const index = draft.collapsed.indexOf(key)
        if (index === -1) draft.collapsed.push(key)
        else draft.collapsed.splice(index, 1)
        return undefined
      })
    const expandDirectory = (directory: string) => {
      const suffix = `\n${directory}`
      if (!stores.tree.value.collapsed.some((key) => key.endsWith(suffix))) return
      stores.tree.update((draft) => {
        for (let index = draft.collapsed.length - 1; index >= 0; index--) {
          if (draft.collapsed[index].endsWith(suffix)) draft.collapsed.splice(index, 1)
        }
        return undefined
      })
    }

    // A session counts as running while it or any of its subagents runs, or it has queued prompts, as in the app's own
    // sidebar. Handoffs between a parent and its subagents leave short gaps with nothing running, so a run is only over
    // once the family has been quiet for RUN_GRACE_MS; until then it keeps its spinner and its start time.
    const busyRoots = createMemo(() => {
      const data = server()?.data
      if (!data) return new Set<string>()
      const roots = new Set(data.session.active().map((id) => data.session.root(id)))
      for (const session of sessions() ?? []) {
        if (data.session.pending.list(session.id).some((item) => item.type !== "synthetic")) roots.add(session.id)
      }
      return roots
    })
    const [runs, setRuns] = createStore<Record<string, { start: number; quietSince?: number }>>({})
    const graceTimers = new Map<string, ReturnType<typeof setTimeout>>()
    onCleanup(() => graceTimers.forEach(clearTimeout))
    const runStart = (id: string) => {
      const live = server()?.data.session.get(id)?.time
      const row = (sessions() ?? []).find((session) => session.id === id)
      const busy = live?.busy ?? row?.busy
      const idle = live?.idle ?? row?.idle
      return busy !== undefined && (idle === undefined || busy > idle) ? busy : Date.now()
    }
    createEffect(() => {
      const roots = busyRoots()
      for (const id of roots) {
        clearTimeout(graceTimers.get(id))
        graceTimers.delete(id)
        if (!runs[id]) setRuns(id, { start: runStart(id) })
        else if (runs[id].quietSince !== undefined) setRuns(id, "quietSince", undefined)
      }
      for (const id of Object.keys(runs)) {
        if (roots.has(id) || graceTimers.has(id)) continue
        setRuns(id, "quietSince", Date.now())
        graceTimers.set(
          id,
          setTimeout(() => {
            graceTimers.delete(id)
            setRuns(id, undefined!)
          }, RUN_GRACE_MS),
        )
      }
    })
    const running = (id: string) => !!runs[id]

    // A session waits for the user when it or one of its subagents has a pending permission request or question.
    // The app may approve permission requests on its own, which plugins can't see, so one only counts once it has
    // stayed pending for ATTENTION_DELAY_MS; until then the session keeps its running spinner.
    const asking = createMemo(() => {
      const data = server()?.data
      if (!data) return new Set<string>()
      return new Set(data.session.form.sessions().map((id) => data.session.root(id)))
    })
    // Pending permission requests by ID, each with the root session it holds up.
    const permissionRequests = createMemo(() => {
      const data = server()?.data
      const requests = new Map<string, string>()
      if (!data) return requests
      for (const id of data.session.permission.sessions()) {
        for (const request of data.session.permission.list(id)) requests.set(request.id, data.session.root(id))
      }
      return requests
    })
    // Requests that have stayed pending past ATTENTION_DELAY_MS. Each request is timed on its own, so a run of quickly
    // approved requests never adds up to one long wait.
    const [overdue, setOverdue] = createSignal(new Set<string>())
    const permissionTimers = new Map<string, ReturnType<typeof setTimeout>>()
    onCleanup(() => permissionTimers.forEach(clearTimeout))
    createEffect(() => {
      const requests = permissionRequests()
      const shown = untrack(overdue)
      for (const id of requests.keys()) {
        if (permissionTimers.has(id) || shown.has(id)) continue
        permissionTimers.set(
          id,
          setTimeout(() => {
            permissionTimers.delete(id)
            if (permissionRequests().has(id)) setOverdue((prev) => new Set(prev).add(id))
          }, ATTENTION_DELAY_MS),
        )
      }
      for (const [id, timer] of permissionTimers) {
        if (requests.has(id)) continue
        clearTimeout(timer)
        permissionTimers.delete(id)
      }
      if ([...shown].some((id) => !requests.has(id))) setOverdue(new Set([...shown].filter((id) => requests.has(id))))
    })
    const permissionWaiting = createMemo(() => {
      const requests = permissionRequests()
      return new Set([...overdue()].flatMap((id) => (requests.has(id) ? [requests.get(id)!] : [])))
    })
    const needsAttention = (id: string) => asking().has(id) || permissionWaiting().has(id)
    // Requests that arrived before this window opened are only known once loaded; events keep them current after.
    const requestsLoaded = new Set<string>()
    createEffect(() => {
      const data = server()?.data
      if (!data) return
      for (const session of sessions() ?? []) {
        if (requestsLoaded.has(session.id) || !running(session.id)) continue
        requestsLoaded.add(session.id)
        void data.session.permission.sync(session.id).catch(() => undefined)
        void data.session.form.sync(session.id).catch(() => undefined)
      }
    })

    const [now, setNow] = createSignal(Date.now())
    const clock = setInterval(() => setNow(Date.now()), 1_000)
    onCleanup(() => clearInterval(clock))
    // Relative times only change by the minute, so the rows showing them needn't re-render every second.
    const [labelNow, setLabelNow] = createSignal(Date.now())
    const labelClock = setInterval(() => setLabelNow(Date.now()), RELATIVE_TIME_TICK_MS)
    onCleanup(() => clearInterval(labelClock))
    const elapsed = (session: SessionRow) => {
      const run = runs[session.id]
      return run ? formatElapsed(Math.max(0, now() - run.start)) : undefined
    }
    const activeID = () => ctx.sessions.current()?.id

    const markedUnread = (id: string) => stores.marks.value.unread.includes(id)
    const serverUnread = (session: SessionRow) =>
      session.idle !== undefined && (session.viewed === undefined || session.idle > session.viewed)
    // A manual mark shows even on the open session; it clears the next time the session is opened.
    const unread = (session: SessionRow) =>
      markedUnread(session.id) || (session.id !== activeID() && serverUnread(session))
    const stripKindOf = (session: SessionRow): "waiting" | "running" | "unread" | undefined =>
      needsAttention(session.id) ? "waiting" : running(session.id) ? "running" : unread(session) ? "unread" : undefined
    // Opening a session clears its unread state, and later its status can change while it is open. Sorting by status
    // keeps its rank from just before it was opened, so the row doesn't move under the pointer; it moves once another
    // session is opened. Defined before the effect that clears the opened session's manual mark, so it sees the mark.
    const heldRank = createMemo(() => {
      const id = activeID()
      if (!id) return undefined
      return untrack(() => {
        const session = (sessions() ?? []).find((row) => row.id === id)
        if (!session) return undefined
        const kind = needsAttention(id)
          ? "waiting"
          : running(id)
            ? "running"
            : markedUnread(id) || serverUnread(session)
              ? "unread"
              : "other"
        return { id, rank: SESSION_STATUS_RANK[kind] }
      })
    })
    const setMarked = (id: string, value: boolean) =>
      stores.marks.update((draft) => {
        const index = draft.unread.indexOf(id)
        if (value && index === -1) draft.unread.push(id)
        if (!value && index !== -1) draft.unread.splice(index, 1)
        return undefined
      })
    createKeyed(activeID, (id) => {
      if (markedUnread(id)) setMarked(id, false)
    })

    const markRead = (session: SessionRow) => {
      setMarked(session.id, false)
      const ref = server()
      if (ref && serverUnread(session) && session.idle !== undefined) {
        void ref.client.session.view({ sessionID: session.id, idle: session.idle }).then(() => scheduleRow(session.id))
      }
    }

    const rename = async (session: SessionRow) => {
      const title = await ctx.dialogs.prompt({
        title: ctx.t("rename.title"),
        value: session.title,
      })
      const ref = server()
      if (!title || title === session.title || !ref) return
      try {
        await ref.client.session.update({ sessionID: session.id, title })
        scheduleRow(session.id)
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("rename.failed") })
      }
    }

    // Asks where to move a session, as a step in the pop-up (opening it when needed).
    const [moveStep, setMoveStep] = createSignal<SessionRow>()
    // Set when the step opened the pop-up itself, so going back closes it rather than showing the tabs.
    const [moveOpenedPopup, setMoveOpenedPopup] = createSignal(false)
    const backFromMoveStep = () => {
      if (moveOpenedPopup()) return dialog?.close()
      setMoveStep(undefined)
    }
    const move = (session: SessionRow) => {
      endReviewStep(undefined)
      endPrStep()
      setAliasFolder(undefined)
      setMoveOpenedPopup(!dialog)
      setMoveStep(session)
      if (!dialog) openDialog()
    }
    // A running session moves at its next step.
    const finishMove = async (session: SessionRow, directory: string) => {
      backFromMoveStep()
      const ref = server()
      if (!ref) return
      try {
        await ref.client.session.move({ sessionID: session.id, directory })
        expandDirectory(directory)
        scheduleLoad(false)
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("move.failed") })
      }
    }

    type MenuChoice = { label: string; run: () => void; count?: number; disabled?: boolean }
    type MenuAction = MenuChoice & { alt?: MenuChoice }
    type MenuEntry = MenuAction | "separator"
    // Mirrors the app's "Fork from message": the fork keeps the history above the chosen prompt and opens with that
    // prompt back in its composer. "Whole conversation" copies everything and starts with an empty composer.
    const fork = async (session: SessionRow) => {
      const ref = server()
      if (!ref) return
      try {
        await ref.data.session.message.sync(session.id)
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("fork.failed") })
        return
      }
      const prompts = ref.data.session.message
        .list(session.id)
        .flatMap((message) => (message.type === "user" && message.text ? [message] : []))
        .reverse()
      const choice = await ctx.dialogs.select<string>({
        title: ctx.t("fork.title"),
        placeholder: ctx.t("fork.placeholder"),
        options: [
          { title: ctx.t("fork.all"), value: WHOLE_CONVERSATION },
          ...prompts.map((message) => ({
            title: message.text.replace(/\s+/g, " ").slice(0, 200),
            description: new Date(message.time.created).toLocaleString(undefined, {
              dateStyle: "short",
              timeStyle: "short",
            }),
            value: message.id,
          })),
        ],
      })
      if (choice === undefined) return
      const prompt = prompts.find((message) => message.id === choice)?.text
      const pending = ctx.toast.show({
        variant: "loading",
        title: ctx.t("fork.running"),
        persistent: true,
      })
      try {
        const forked = await ref.client.session.fork({
          sessionID: session.id,
          before: choice === WHOLE_CONVERSATION ? undefined : choice,
        })
        ctx.tabs.open({ server: SERVER, id: forked.id }, { focus: true })
        if (prompt) whenRouted(forked.id, () => ctx.screen.current()?.composer.setText(prompt))
        scheduleLoad(false)
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("fork.failed") })
      } finally {
        pending.dismiss()
      }
    }

    const setArchived = (sessionID: string, archived: boolean) =>
      server()
        ?.client.session.update({ sessionID, archived })
        .then(() => scheduleLoad(false))

    // Session order within a folder as the sidebar lists it: locally pinned first, then by the Session order setting.
    const folderOrder = (directory: string) => {
      const inFolder = (sessions() ?? [])
        .filter((session) => session.directory === directory && !pinnedGlobally(session.id))
        .sort(sessionOrder)
      return [
        ...inFolder.filter((session) => pinnedLocally(session.id)),
        ...inFolder.filter((session) => !pinnedLocally(session.id)),
      ]
    }

    // Sessions this window showed, most recent last, for going back to the previous one after an archive.
    const visited: string[] = []
    // The session shown before the latest switch, with the history as it was then: OpenCode's own archive closes the
    // session's tab, so its archive event arrives after the view has already moved on.
    let lastSwitch: { from: string | undefined; history: string[]; at: number } | undefined
    let shown: string | undefined
    createEffect(() => {
      const id = activeID()
      if (id === shown) return
      lastSwitch = { from: shown, history: [...visited], at: Date.now() }
      shown = id
      if (!id) return
      const index = visited.indexOf(id)
      if (index !== -1) visited.splice(index, 1)
      visited.push(id)
      if (visited.length > 50) visited.shift()
    })

    // Archiving the open session goes where the setting says: the session open before it, or the one below it in the
    // folder; failing that, a neighbour in the folder, else a new session there. Or it stays put.
    // Where to go once `session` is archived, worked out while it is still listed.
    const leaveTarget = (session: SessionRow, history: readonly string[] = visited) => {
      const order = folderOrder(session.directory)
      const index = order.findIndex((row) => row.id === session.id)
      const after = stores.afterArchive.value.go
      const listed = new Set((sessions() ?? []).map((row) => row.id))
      const previous =
        after === "previous" ? [...history].reverse().find((id) => id !== session.id && listed.has(id)) : undefined
      const neighbour = index === -1 ? order[0] : (order[index + 1] ?? order[index - 1])
      return { stay: after === "stay", target: previous ?? neighbour?.id }
    }
    const leave = (session: SessionRow, plan: ReturnType<typeof leaveTarget>, wasOpen = activeID() === session.id) => {
      if (!wasOpen || plan.stay) return
      if (plan.target) openSession(plan.target)
      else void newSession(session.directory, { skip: session.id })
    }

    // Archives started here move on themselves; others (the app's ⌘⇧S, another window) are caught by the event.
    const archivingHere = new Set<string>()
    createKeyed(
      () => server()?.data,
      (data) => {
        onCleanup(
          data.on("session.archived", (event) => {
            const id = event.data.sessionID
            if (archivingHere.has(id)) return
            const session = (sessions() ?? []).find((row) => row.id === id)
            if (!session) return
            if (id === activeID()) return leave(session, leaveTarget(session))
            if (lastSwitch?.from === id && Date.now() - lastSwitch.at < CLOSED_TAB_WINDOW_MS)
              leave(session, leaveTarget(session, lastSwitch.history), true)
          }),
        )
      },
    )

    const archiveRunning = new Set<string>()
    const archive = async (session: SessionRow) => {
      if (archiveRunning.has(session.id)) return
      const plan = leaveTarget(session)
      const hadTab = ctx.tabs.list().some((tab) => tab.session?.id === session.id)
      archivingHere.add(session.id)
      archiveRunning.add(session.id)
      try {
        await setArchived(session.id, true)
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("archive.failed") })
        return
      } finally {
        archiveRunning.delete(session.id)
        setTimeout(() => archivingHere.delete(session.id), 5_000)
      }
      leave(session, plan)
      ctx.toast.show({
        title: ctx.t("archive.done", { title: session.title }),
        actions: [
          {
            label: ctx.t("archive.undo"),
            run: () =>
              void setArchived(session.id, false)?.then(
                () => {
                  // Archiving closed the tab; cleared here first so the unarchive event can't race the reopen.
                  markArchived(session.id, false)
                  if (hadTab) ctx.tabs.open({ server: SERVER, id: session.id })
                },
                () =>
                  ctx.toast.show({
                    variant: "error",
                    title: ctx.t("archive.failed"),
                  }),
              ),
          },
        ],
      })
    }

    const whenRouted = (sessionID: string, run: () => void) => {
      const started = Date.now()
      const timer = setInterval(() => {
        if (ctx.sessions.current()?.id === sessionID) {
          clearInterval(timer)
          run()
        } else if (Date.now() - started > 5000) clearInterval(timer)
      }, 50)
    }

    const [menu, setMenu] = createSignal<{
      x: number
      y: number
      items: MenuEntry[]
    }>()
    // The keyboard-highlighted menu item, as an index into `items`; -1 when none.
    const [menuIndex, setMenuIndex] = createSignal(-1)
    const [menuAlt, setMenuAlt] = createSignal(false)
    // macOS menus swap in alternates while ⌥ is held; Windows shows extended menu items with Shift.
    const menuAltMac = isMacPlatform(ctx.desktop?.os)
    const menuAltKey = menuAltMac ? "Alt" : "Shift"
    const menuAltHeld = (event: MouseEvent | KeyboardEvent) => (menuAltMac ? event.altKey : event.shiftKey)
    const shownEntry = (entry: MenuAction): MenuChoice => (menuAlt() && entry.alt) || entry
    // Set while a keyboard shortcut opens a row's menu, so the menu starts with its first item highlighted.
    let menuFromKeyboard = false
    // Whether the highlight was last moved by keys rather than the pointer.
    let menuKeyboardHighlight = false
    // Matches tree.css: 28px items, 5px separators, 2px padding top and bottom.
    const menuHeight = (items: MenuEntry[]) =>
      items.reduce((height, entry) => height + (entry === "separator" ? 5 : 28), 4)
    const openMenu = (event: MouseEvent, items: MenuEntry[]) => {
      event.preventDefault()
      event.stopPropagation()
      setMenuIndex(menuFromKeyboard ? items.findIndex((entry) => entry !== "separator") : -1)
      menuKeyboardHighlight = menuFromKeyboard
      setMenuAlt(menuAltHeld(event))
      setMenu({ x: event.clientX, y: event.clientY, items })
    }
    const pinnedLocally = (id: string) => stores.pins.value.local.includes(id)
    const pinnedGlobally = (id: string) => stores.pins.value.global.includes(id)
    const setPin = (id: string, scope: "local" | "global" | undefined) =>
      stores.pins.update((draft) => {
        for (const list of [draft.local, draft.global]) {
          const index = list.indexOf(id)
          if (index !== -1) list.splice(index, 1)
        }
        if (scope) draft[scope].push(id)
        return undefined
      })
    const pinsFor = (needle: string) =>
      (sessions() ?? [])
        .filter((session) => pinnedGlobally(session.id))
        .filter((session) => sessionMatches(session, needle))
        .sort((a, b) => b.updated - a.updated)

    const sessionMenu = (session: SessionRow): MenuEntry[] => [
      unread(session)
        ? { label: ctx.t("markRead"), run: () => markRead(session) }
        : {
            label: ctx.t("markUnread"),
            run: () => setMarked(session.id, true),
          },
      "separator",
      { label: ctx.t("rename"), run: () => void rename(session) },
      { label: ctx.t("move"), run: () => move(session) },
      { label: ctx.t("fork"), run: () => void fork(session) },
      {
        label: ctx.t("changes"),
        run: () => void showChanges({ sessionID: session.id, working: true }),
      },
      "separator",
      pinnedLocally(session.id)
        ? { label: ctx.t("unpin"), run: () => setPin(session.id, undefined) }
        : { label: ctx.t("pin"), run: () => setPin(session.id, "local") },
      pinnedGlobally(session.id)
        ? {
            label: ctx.t("unpinGlobal"),
            run: () => setPin(session.id, undefined),
          }
        : {
            label: ctx.t("pinGlobal"),
            run: () => setPin(session.id, "global"),
          },
      "separator",
      { label: ctx.t("archive"), run: () => void archive(session) },
    ]

    const hiddenFolders = () => stores.folders.value.hidden
    const setHidden = (directory: string, value: boolean) =>
      stores.folders.update((draft) => {
        const index = draft.hidden.indexOf(directory)
        if (value && index === -1) draft.hidden.push(directory)
        if (!value && index !== -1) draft.hidden.splice(index, 1)
        return undefined
      })
    const terminalText = (raw: string) =>
      plainGitOutput(raw)
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((line) => line.slice(line.lastIndexOf("\r") + 1))
        .join("\n")
        .trim()

    type GitAction = "pull" | "push" | "switch" | "review" | "merge" | "rebase"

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

    // Runs a git action on the server. The dialog shows progress and can be sent to the background; success closes
    // it with a notice, failure keeps it open (or reopens on request) with git's error.
    const runGit = (input: {
      action: GitAction
      directory: string
      target?: string
      start: (rpc: NonNullable<ReturnType<typeof gitRpc>>, runID: string) => Promise<GitResult>
      /** Replaces the one-line summary, e.g. with a clearer reason than git's output. */
      summary?: (result: GitResult) => string | undefined
      /** Runs after the action finished and its dialog closed or stayed open on failure. */
      onDone?: (result: GitResult) => void
      /**
       * Offers a failed run to the agent in a fresh session, with a report of what was asked for, where, and the
       * folder's state when it started. `action` follows "I asked Loom to".
       */
      fix: {
        action: string
        command: string
        source: string
        pr?: FailurePr
        details?: FailureReport["details"] | (() => FailureReport["details"])
      }
      /** Offers a failed run another way to go, like stashing what blocked it; replaces Fix in new session. */
      retry?: { label: string; when: (result: GitResult) => boolean; run: () => void }
    }) => {
      const summarize = (done: GitResult) => input.summary?.(done) ?? gitSummary(input.action, done, input.target)
      const rpc = gitRpc()
      if (!rpc) return
      const existing = gitRuns.get(input.directory)
      if (existing && existing !== "preparing") return existing.reveal()
      const runID = crypto.randomUUID()
      const startedAt = Date.now()
      const before = stateSnapshot(input.directory)
      const folder = basename(input.directory)
      const description = [folder, branch(input.directory)].filter(Boolean).join(" · ")
      const [output, setOutput] = createSignal("")
      const [result, setResult] = createSignal<GitResult>()
      const [expanded, setExpanded] = createSignal(false)
      let handle: { close(): void } | undefined
      const unsubscribe = rpc.events.on("output", (event) => {
        if (event.data.runID === runID) setOutput((text) => text + event.data.text)
      })

      const canRetry = (done: GitResult | undefined) => done?.ok === false && !!input.retry?.when(done)
      const retry = () => {
        handle?.close()
        input.retry?.run()
      }
      const canFix = (done: GitResult | undefined) => done?.ok === false && !canRetry(done)
      // A stash Loom made and couldn't put back needs its own care: one that was never applied, or one applied partway.
      const fix = () => {
        const failed = result()
        if (!failed) return
        handle?.close()
        const { action, command, source, pr } = input.fix
        const details = (typeof input.fix.details === "function" ? input.fix.details() : input.fix.details) ?? []
        const stash = failed.stashBackup
        void fixFailure(
          {
            action,
            source,
            directory: input.directory,
            at: startedAt,
            state: before,
            pr,
            details: stash ? [...details, { label: "Stash Loom made of the local changes", text: stash }] : details,
            command,
            output: terminalText(failed.output),
          },
          {
            comment: stash
              ? prompt(failed.mergeStep === "merge" ? "fix.stashedPrompt" : "fix.reapplyPrompt", { action, stash })
              : undefined,
          },
        )
      }

      const show = () => {
        handle = ctx.dialogs.open(() => {
          onCleanup(() => (handle = undefined))
          let log: HTMLPreElement | undefined
          const text = () => terminalText(result()?.output ?? output())
          const follow = () => queueMicrotask(() => log && (log.scrollTop = log.scrollHeight))
          return (
            <ui.Dialog
              title={ctx.t(`git.title.${input.action}`)}
              description={description}
              size="fit"
              footer={
                canRetry(result()) ? (
                  <ui.Button variant="submit" onClick={retry}>
                    {input.retry!.label}
                  </ui.Button>
                ) : canFix(result()) ? (
                  <ui.Button variant="submit" onClick={fix}>
                    {ctx.t("git.fixInSession")}
                  </ui.Button>
                ) : undefined
              }
            >
              <div class="wts-git-run">
                <div class="wts-git-run-status" classList={{ "wts-git-failed": result()?.ok === false }}>
                  <Show when={result()} fallback={<span class="wts-spinner" />}>
                    {(done) => <ui.Icon name={done().ok ? "circle-check" : "circle-x"} size="small" />}
                  </Show>
                  <span>
                    {result()
                      ? summarize(result()!)
                      : ctx.t(`git.running.${input.action}`, {
                          branch: input.target ?? "",
                        })}
                  </span>
                </div>
                <Show when={!result() && lastLine(output())}>
                  {(line) => <div class="wts-git-progress">{line()}</div>}
                </Show>
                <Show when={text()}>
                  <button type="button" class="wts-more-button wts-git-toggle" onClick={() => setExpanded(!expanded())}>
                    {ctx.t(expanded() ? "git.hideOutput" : "git.showOutput")}
                  </button>
                  <Show when={expanded()}>
                    <pre ref={log} class="wts-git-log">
                      {(follow(), text())}
                    </pre>
                  </Show>
                </Show>
              </div>
            </ui.Dialog>
          )
        })
      }

      const entry = { reveal: () => void (handle ?? show()) }
      gitRuns.set(input.directory, entry)
      show()
      void input
        .start(rpc, runID)
        .catch((cause: unknown) => ({
          ok: false,
          output: cause instanceof Error ? cause.message : String(cause),
        }))
        .then((done) => {
          if (gitRuns.get(input.directory) === entry) gitRuns.delete(input.directory)
          unsubscribe()
          setResult(done)
          // The server notes any performance warning git printed, which makes that repo's health due at once.
          void checkRepoHealth()
          // Pulls, pushes and switches report their own folder through the server's change event.
          if (input.action === "pull")
            void refreshGitFor(withSiblingWorktrees([input.directory]).filter((item) => item !== input.directory))
          else if (input.action === "review") void refreshGitFor([input.directory])
          const summary = summarize(done)
          if (done.ok) {
            scheduleBranchPrs(true)
            handle?.close()
            ctx.toast.show({ variant: "success", title: summary, description })
            input.onDone?.(done)
            return
          }
          setExpanded(true)
          if (!handle) {
            ctx.toast.show({
              variant: "error",
              title: summary,
              description,
              actions: [
                { label: ctx.t("git.details"), run: show },
                ...(canRetry(done) ? [{ label: input.retry!.label, run: retry }] : []),
                ...(canFix(done) ? [{ label: ctx.t("git.fixInSession"), run: fix }] : []),
              ],
            })
          }
          input.onDone?.(done)
        })
    }
    const gitRpc = () => server()?.client.rpc(Loom)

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

    const desktopApps = ctx.desktop ? openAppsFor(ctx.desktop.os) : []
    const [installedApps, setInstalledApps] = createSignal<Set<string>>()
    if (ctx.desktop) {
      const desktop = ctx.desktop
      void Promise.all(
        desktopApps.map(async (app) =>
          app.reveal || !app.openWith
            ? app.id
            : (await desktop.installed(app.openWith).catch(() => false))
              ? app.id
              : undefined,
        ),
      ).then((ids) => setInstalledApps(new Set(ids.filter((id): id is string => !!id))))
    }
    const availableOpenApps = createMemo(() => {
      const installed = installedApps()
      const selected = stores.openIn.value.app
      if (!installed) return desktopApps
      return desktopApps.filter((app) => installed.has(app.id) || app.id === selected)
    })
    const automaticOpenApp = createMemo(() => {
      const installed = installedApps()
      const id = installed?.has("cursor") ? "cursor" : installed?.has("vscode") ? "vscode" : undefined
      return desktopApps.find((app) => app.id === id)
    })
    const selectedOpenApp = () => {
      const selected = stores.openIn.value.app
      return selected === "auto" ? automaticOpenApp() : desktopApps.find((app) => app.id === selected)
    }
    const openInApp = async (path: string, app: OpenApp) => {
      const desktop = ctx.desktop
      if (!desktop) return
      try {
        if (app.reveal) {
          const ok = await desktop.reveal(path)
          if (!ok) ctx.toast.show({ variant: "error", title: ctx.t("openIn.failed", { app: app.label }) })
        } else {
          await desktop.launch(path, app.openWith)
        }
      } catch (cause) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("openIn.failed", { app: app.label }),
          description: cause instanceof Error ? cause.message : undefined,
        })
      }
    }
    // With a file, editors open it and the file manager selects it; terminals offer nothing, since launching a file
    // with a terminal app runs it.
    const openInAction = (directory: string, file?: string) => {
      const app = selectedOpenApp()
      if (!app || !ctx.desktop || (file && app.terminal)) return undefined
      const path = file ? `${directory.replace(/[\\/]+$/, "")}/${file}` : directory
      return {
        label: ctx.t("openIn.menu", { app: app.label }),
        icon: app.reveal ? ("folder" as const) : app.terminal ? ("terminal" as const) : ctx.icons.openIn,
        run: () => void openInApp(path, app),
      }
    }

    // Review PR: asks which PR, checks it out (a branch open in another worktree is refused on the server), then opens
    // a session with the PR panel and Changes on all its commits. `preset` skips the PR picker, for a pull request
    // already chosen elsewhere, and asks which folder to use instead.
    // A folder with uncommitted work can't take the checkout, so the PR goes into a new worktree of the same project,
    // next to that work. OpenCode creates and registers it, so it appears in the sidebar like any other worktree.
    const reviewProject = (source: string) => projects().find((item) => item.directories.includes(source))
    // Named after the repository folder so review worktrees stay recognizable outside OpenCode.
    const reviewWorktreeName = (source: string, pr: ReviewPrItem) =>
      `${basename(reviewProject(source)?.canonical ?? source)}-pr-${pr.number}`
    const reviewWorktree = async (source: string, pr: ReviewPrItem) => {
      const ref = server()
      const project = reviewProject(source)
      if (!ref || !project) {
        ctx.toast.show({ variant: "error", title: ctx.t("review.worktreeFailed") })
        return undefined
      }
      try {
        const created = await ref.client.worktree.create({
          projectID: project.id,
          from: source,
          name: reviewWorktreeName(source, pr),
        })
        scheduleLoad(true)
        return created.directory as string
      } catch (cause) {
        const message = serverError(cause).message
        const name = reviewWorktreeName(source, pr)
        const at = Date.now()
        const state = stateSnapshot(source)
        ctx.toast.show({
          variant: "error",
          title: ctx.t("review.worktreeFailed"),
          description: message,
          actions: [
            {
              label: ctx.t("git.fixInSession"),
              run: () =>
                void fixFailure({
                  action: `create a new worktree named ${name} next to this folder, to check out pull request ${pr.repo}#${pr.number} for review`,
                  source: "Loom's Review PR, in a new worktree",
                  directory: source,
                  at,
                  state,
                  pr: {
                    repo: pr.repo,
                    number: pr.number,
                    title: pr.title,
                    url: pr.url,
                    branch: pr.branch,
                    base: pr.base,
                  },
                  details: [
                    {
                      label: "How Loom runs it",
                      text: "asks OpenCode to create and register the worktree from this folder; the PR is checked out there afterwards",
                    },
                  ],
                  output: message,
                }),
            },
          ],
        })
        return undefined
      }
    }

    // "panel" opens the PR panel in the folder without touching git. "dirty" asks what to do with the folder's
    // uncommitted changes first; "discard" stashes them away, then checks out.
    type ReviewTarget =
      | { kind: "checkout"; directory: string }
      | { kind: "open"; directory: string }
      | { kind: "panel"; directory: string }
      | { kind: "dirty"; directory: string; changes: number }
      | { kind: "discard"; directory: string }
      | { kind: "create" }
    // Held ⇧ or ⌥ in the pop-up: a PR that isn't checked out opens without checking it out.
    const [noCheckoutKey, setNoCheckoutKey] = createSignal(false)
    const wantsNoCheckout = (event?: MouseEvent) => !!event && (event.altKey || event.shiftKey || noCheckoutKey())
    // ⌥ held in the pop-up, which on the New tab asks for a model alias even when a choice has been remembered.
    const [askAliasKey, setAskAliasKey] = createSignal(false)
    type ReviewCandidate = {
      directory: string
      branch?: string
      onBranch: boolean
      changes: number
      running: boolean
      reason?: string
    }
    // Every worktree of the project, with what the review would do there. A folder with uncommitted work can't take
    // the checkout; while the PR's branch is checked out somewhere, git won't check it out anywhere else.
    const reviewCandidates = (source: string, pr: ReviewPrItem): ReviewCandidate[] => {
      const project = projects().find((item) => item.directories.includes(source))
      const directories = project ? project.directories : [source]
      const prBranch = pr.fork && pr.author ? `${pr.author}/${pr.branch}` : pr.branch
      const states = gitStates()
      const holder = directories.find((directory) => {
        const current = states[directory]?.branch
        return current === prBranch || current === pr.branch
      })
      return directories.map((directory) => {
        const state = states[directory]
        const onBranch = directory === holder
        const changes = state?.changes ?? 0
        const busy = (sessions() ?? []).some((session) => session.directory === directory && running(session.id))
        const reason = onBranch
          ? undefined
          : holder
            ? ctx.t("review.reasonHeld", { folder: basename(holder) })
            : changes > 0
              ? ctx.plural("review.reasonDirty", changes)
              : undefined
        return { directory, branch: state?.branch, onBranch, changes, running: busy, reason }
      })
    }
    const reviewFolderOf = (source: string) => {
      const project = projects().find((item) => item.directories.includes(source))
      return project ? stores.reviewFolders.value.list.find((item) => item.project === project.id) : undefined
    }
    const rememberReviewFolder = (source: string, directory: string) => {
      const project = projects().find((item) => item.directories.includes(source))
      if (!project) return
      stores.reviewFolders.update((draft) => {
        const index = draft.list.findIndex((item) => item.project === project.id)
        if (index !== -1) draft.list.splice(index, 1)
        draft.list.push({ project: project.id, directory })
        if (draft.list.length > REVIEW_FOLDERS_KEPT) draft.list.splice(0, draft.list.length - REVIEW_FOLDERS_KEPT)
        return undefined
      })
    }

    // Asks where to review, as a step in the pop-up (opening it when needed). Every worktree is listed, plus a new
    // worktree, even for a lone folder; folders that can't take the checkout are disabled with the reason.
    type ReviewStepState = {
      pr: ReviewPrItem
      candidates: ReviewCandidate[]
      worktreeName: string
      remembered?: string
      initial?: string
      resolve: (target: ReviewTarget | undefined) => void
    }
    const [reviewStep, setReviewStep] = createSignal<ReviewStepState>()
    // Set when the step opened the pop-up itself, so going back closes it rather than showing the tabs.
    const [reviewOpenedPopup, setReviewOpenedPopup] = createSignal(false)
    const endReviewStep = (target: ReviewTarget | undefined) => {
      const step = reviewStep()
      if (!step) return
      setReviewStep(undefined)
      step.resolve(target)
    }
    const backFromReviewStep = () => {
      if (reviewOpenedPopup()) return dialog?.close()
      endReviewStep(undefined)
    }
    const pickReviewFolder = async (source: string, pr: ReviewPrItem): Promise<ReviewTarget | undefined> => {
      const candidates = reviewCandidates(source, pr)
      const usable = (item: ReviewCandidate) => !item.reason
      const holder = candidates.find((item) => item.onBranch)
      const sourceItem = candidates.find((item) => item.directory === source)
      const remembered = reviewFolderOf(source)?.directory
      const initial =
        holder?.directory ??
        candidates.find((item) => item.directory === remembered && usable(item))?.directory ??
        (sourceItem && usable(sourceItem) ? source : undefined) ??
        candidates.find(usable)?.directory ??
        (holder ? undefined : "new")
      endReviewStep(undefined)
      return new Promise((resolve) => {
        setMoveStep(undefined)
        setAliasFolder(undefined)
        setReviewOpenedPopup(!dialog || prStepOpenedPopup())
        setReviewStep({ pr, candidates, worktreeName: reviewWorktreeName(source, pr), remembered, initial, resolve })
        if (!dialog) openDialog()
      })
    }
    // A review started from a folder stays there without asking, except that git checks a branch out in one folder
    // at a time: when another folder has the PR's branch, the review opens there instead.
    const reviewHere = (source: string, pr: ReviewPrItem, noCheckout: boolean): ReviewTarget => {
      const candidates = reviewCandidates(source, pr)
      const holder = candidates.find((item) => item.onBranch)
      if (holder) {
        if (holder.directory !== source)
          ctx.toast.show({
            variant: "default",
            title: ctx.t("review.heldTitle", { number: pr.number, folder: basename(holder.directory) }),
            description: ctx.t("review.heldDescription", { source: basename(source) }),
          })
        return noCheckout || holder.changes > 0
          ? { kind: "open", directory: holder.directory }
          : { kind: "checkout", directory: holder.directory }
      }
      if (noCheckout) return { kind: "panel", directory: source }
      const changes = candidates.find((item) => item.directory === source)?.changes ?? 0
      return changes > 0 ? { kind: "dirty", directory: source, changes } : { kind: "checkout", directory: source }
    }
    // Uncommitted changes block the checkout. Resolves undefined when the user cancels or dismisses the dialog.
    const askDirtyReview = (directory: string, pr: ReviewPrItem, changes: number) =>
      new Promise<ReviewTarget | undefined>((resolve) => {
        let choice: ReviewTarget | undefined
        ctx.dialogs.open((modal) => {
          onCleanup(() => resolve(choice))
          const choose = (target: ReviewTarget) => {
            choice = target
            modal.close()
          }
          return (
            <ui.Dialog
              title={ctx.plural("review.dirtyAskTitle", changes, { folder: basename(directory) })}
              description={[
                ctx.t("review.dirtyAskDescription", { number: pr.number }),
                runningInside(directory) ? ctx.t("git.runningWarning") : "",
              ]
                .filter(Boolean)
                .join(" ")}
              closable={false}
              footer={
                <>
                  <ui.Button variant="ghost" autofocus onClick={modal.close}>
                    {ctx.t("review.dirtyAskCancel")}
                  </ui.Button>
                  <ui.Button variant="neutral" onClick={() => choose({ kind: "panel", directory })}>
                    {ctx.t("review.dirtyAskNoCheckout")}
                  </ui.Button>
                  <ui.Button variant="danger" onClick={() => choose({ kind: "discard", directory })}>
                    {ctx.t("review.dirtyAskDiscard")}
                  </ui.Button>
                </>
              }
            />
          )
        })
      })

    const NoCheckoutToggle = (props: { pressed: boolean; onToggle: () => void }) => (
      <button
        type="button"
        class="wts-review-mode"
        aria-pressed={props.pressed}
        title={ctx.t("review.noCheckoutToggleTitle")}
        onClick={props.onToggle}
      >
        {ctx.t("review.noCheckoutToggle")}
        <ui.Keybind keys={[isMac ? "⇧" : "Shift"]} />
      </button>
    )

    const ReviewStep = (props: { step: ReviewStepState; end?: JSX.Element }) => {
      const [search, setSearch] = createSignal("")
      const holder = () => props.step.candidates.find((item) => item.onBranch)
      // Holding ⇧/⌥ previews the mode; the header toggle keeps it on for pointer users.
      const [noCheckoutPinned, setNoCheckoutPinned] = createSignal(false)
      // Once the PR's branch is checked out somewhere, that's where it opens; ⇧/⌥ doesn't apply.
      const noCheckout = () => (noCheckoutKey() || noCheckoutPinned()) && !holder()
      const matches = (text: string) => !search().trim() || text.toLowerCase().includes(search().trim().toLowerCase())
      const shown = () =>
        props.step.candidates.filter((item) => matches(`${basename(item.directory)} ${item.branch ?? ""}`))
      const pick = (item: ReviewCandidate, event: MouseEvent) =>
        endReviewStep(
          (noCheckout() || wantsNoCheckout(event)) && !holder()
            ? { kind: "panel", directory: item.directory }
            : // On the PR's branch with local edits, checking out again would be refused; open it as it is.
              item.onBranch && item.changes > 0
              ? { kind: "open", directory: item.directory }
              : { kind: "checkout", directory: item.directory },
        )
      const status = (item: ReviewCandidate) =>
        item.reason ??
        (item.onBranch
          ? item.changes > 0
            ? ctx.t("review.onBranchDirty")
            : ctx.t("review.onBranch")
          : item.running
            ? ctx.t("review.cleanRunning")
            : ctx.t("review.clean"))
      let root: HTMLDivElement | undefined
      onMount(() => requestAnimationFrame(() => root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()))
      return (
        <div class="wts" ref={root}>
          <div class="wla-step-head">
            <ui.IconButton
              icon="chevron-left"
              size="small"
              variant="ghost-muted"
              label={ctx.t("aliases.back")}
              onClick={backFromReviewStep}
            />
            <span class="wla-step-title">
              {ctx.t(noCheckout() ? "review.whereNoCheckout" : "review.whereTitle", { number: props.step.pr.number })}
            </span>
            <span class="wts-tabs-end">{props.end}</span>
          </div>
          <div class="wts-search">
            <div class="wts-search-field">
              <ui.TextInput
                type="search"
                label={ctx.t("review.searchFolders")}
                placeholder={ctx.t("review.searchFolders")}
                value={search()}
                onInput={setSearch}
                autofocus
              />
              <Show when={!holder()}>
                <span class="wts-search-end">
                  <NoCheckoutToggle
                    pressed={noCheckout()}
                    onToggle={() => {
                      setNoCheckoutPinned(!noCheckoutPinned())
                      root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
                    }}
                  />
                </span>
              </Show>
            </div>
          </div>
          <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("review.searchFolders")}>
            <For each={shown()}>
              {(item) => (
                <button
                  type="button"
                  role="option"
                  class="wts-row wla-choice wts-review-choice"
                  disabled={!!item.reason && !noCheckout()}
                  data-review-initial={props.step.initial === item.directory ? "" : undefined}
                  title={item.directory}
                  onClick={(event) => pick(item, event)}
                >
                  <span class="wts-stack">
                    <span class="wts-label">
                      {basename(item.directory)}
                      <Show when={item.directory === props.step.remembered}>
                        <span class="wts-review-badge">{ctx.t("review.lastUsed")}</span>
                      </Show>
                    </span>
                    <span class="wts-subtext wts-review-sub">
                      <Show when={item.branch}>
                        {(name) => (
                          <span class="wts-review-branch">
                            <Show when={branchPr(item.directory)}>
                              {(current) => (
                                <ui.Tooltip value={<PrTooltip pr={current()} directory={item.directory} />}>
                                  <span
                                    class={`wts-branch-pr-${current().state}`}
                                    role="img"
                                    aria-label={prSummary(current(), item.directory)}
                                  >
                                    <PrMark pr={current()} />
                                  </span>
                                </ui.Tooltip>
                              )}
                            </Show>
                            <code>{name()}</code>
                          </span>
                        )}
                      </Show>
                      <Show when={!noCheckout()}>
                        <span data-tone={item.reason ? "bad" : item.onBranch ? "good" : undefined}>{status(item)}</span>
                      </Show>
                    </span>
                  </span>
                </button>
              )}
            </For>
            <Show when={matches(ctx.t("review.newWorktree"))}>
              <button
                type="button"
                role="option"
                class="wts-row wla-choice wts-review-choice"
                disabled={!!holder() || noCheckout()}
                data-review-initial={props.step.initial === "new" ? "" : undefined}
                onClick={() => endReviewStep({ kind: "create" })}
              >
                <span class="wts-stack">
                  <span class="wts-label">{ctx.t("review.newWorktree")}</span>
                  <span class="wts-subtext wts-review-sub">
                    <Show
                      when={holder()}
                      fallback={
                        <span>
                          {noCheckout()
                            ? ctx.t("review.newWorktreeNeedsCheckout")
                            : ctx.t("review.newWorktreeHint", { name: props.step.worktreeName })}
                        </span>
                      }
                    >
                      {(item) => (
                        <span data-tone="bad">
                          {ctx.t("review.reasonHeld", { folder: basename(item().directory) })}
                        </span>
                      )}
                    </Show>
                  </span>
                </span>
              </button>
            </Show>
            <Show when={shown().length === 0 && !matches(ctx.t("review.newWorktree"))}>
              <div class="wts-status wts-empty" role="status">
                <span class="wts-empty-message">{ctx.t("dialog.noFolders")}</span>
                <span class="wts-empty-actions">
                  <ui.Button size="small" variant="ghost" onClick={() => setSearch("")}>
                    {ctx.t("dialog.clearSearch")}
                  </ui.Button>
                </span>
              </div>
            </Show>
          </div>
        </div>
      )
    }

    // Asks which pull request to review, as a step in the pop-up (opening it when needed). The search filters the repo's
    // open PRs on GitHub; a number or PR URL looks that PR up directly. A picked PR stays on screen, disabled, until
    // the folder step replaces it. ⇧/⌥ or the header toggle picks it to open without checkout.
    type PrPick = { pr: ReviewPrItem; noCheckout: boolean }
    type PrStepState = {
      folder: string
      search: (query: string) => Promise<ReviewPrSearch>
      resolve: (pick: PrPick | undefined) => void
      picked?: ReviewPrItem
    }
    const [prStep, setPrStep] = createSignal<PrStepState>()
    // Set when the step opened the pop-up itself, so going back closes it, and so does going back from the folder step.
    const [prStepOpenedPopup, setPrStepOpenedPopup] = createSignal(false)
    const endPrStep = () => {
      const step = prStep()
      if (!step) return
      setPrStep(undefined)
      step.resolve(undefined)
    }
    const backFromPrStep = () => {
      if (prStepOpenedPopup()) return dialog?.close()
      endPrStep()
    }
    const pickReviewPr = (folder: string, search: PrStepState["search"]) => {
      endPrStep()
      endReviewStep(undefined)
      return new Promise<PrPick | undefined>((resolve) => {
        setMoveStep(undefined)
        setAliasFolder(undefined)
        setPrStepOpenedPopup(!dialog)
        setPrStep({ folder, search, resolve })
        if (!dialog) openDialog()
      })
    }

    const PrStep = (props: { step: PrStepState; end?: JSX.Element }) => {
      const [query, setQuery] = createSignal("")
      const [result, setResult] = createSignal<ReviewPrSearch>()
      const [loading, setLoading] = createSignal(true)
      let generation = 0
      // Enter pressed before the search for the latest text returned (say, right after pasting a URL) picks its first
      // reviewable result once it arrives.
      let submitPending = false
      // A merged or closed PR has nothing left to review, so it's listed but can't be checked out.
      const reviewable = (item: ReviewPrItem) => item.state === "open"
      const [noCheckoutPinned, setNoCheckoutPinned] = createSignal(false)
      const noCheckout = () => noCheckoutKey() || noCheckoutPinned()
      const pick = (item: ReviewPrItem | undefined, event?: MouseEvent) => {
        if (!item || !reviewable(item) || props.step.picked) return
        setPrStep({ ...props.step, picked: item })
        props.step.resolve({ pr: item, noCheckout: noCheckout() || wantsNoCheckout(event) })
      }
      createEffect(() => {
        const text = query()
        const current = ++generation
        submitPending = false
        setLoading(true)
        const timer = setTimeout(
          () =>
            void props.step
              .search(text)
              .catch((cause: unknown): ReviewPrSearch => ({
                status: "error",
                message: cause instanceof Error ? cause.message : String(cause),
                items: [],
              }))
              .then((next) => {
                if (current !== generation) return
                setResult(next)
                setLoading(false)
                if (submitPending) pick(next.items.find(reviewable))
                void fillReviews(next, current)
              }),
          text.trim() ? REVIEW_SEARCH_DEBOUNCE_MS : 0,
        )
        onCleanup(() => clearTimeout(timer))
      })
      // Review decisions are GitHub's slowest field, so they're asked for after the rows show, and kept by PR id apart
      // from the results so filling them in doesn't rebuild the rows.
      const [reviews, setReviews] = createSignal<Record<string, string>>({})
      const fillReviews = async (found: ReviewPrSearch, current: number) => {
        const ids = found.items.flatMap((item) => (item.id && reviewable(item) ? [item.id] : []))
        const rpc = gitRpc()
        if (ids.length === 0 || !rpc) return
        const statuses = (await rpc.githubPullRequestStatuses({ ids }).catch(() => undefined)) as
          PullRequestStatuses | undefined
        if (!statuses || current !== generation) return
        const next = { ...reviews() }
        for (const [id, status] of Object.entries(statuses.statuses)) next[id] = status.review
        setReviews(next)
      }
      const status = (): { message: JSX.Element; actions?: JSX.Element } | undefined => {
        const value = result()
        if (!value || (loading() && value.items.length === 0))
          return {
            message: (
              <>
                <ui.Loader size="small" /> {ctx.t("prs.loading")}
              </>
            ),
          }
        if (value.status === "missing") return { message: ctx.t("prs.missing") }
        if (value.status === "logged-out") return { message: ctx.t("prs.loggedOut") }
        if (value.status === "no-repo") return { message: ctx.t("review.noRepo") }
        if (value.status === "mismatch")
          return { message: ctx.t("review.mismatch", { other: value.message ?? "", repo: value.repo ?? "" }) }
        if (value.status === "error")
          return { message: ctx.t("prs.failed", { message: value.message?.split("\n")[0] ?? "" }) }
        if (value.items.length > 0) return undefined
        if (query().trim()) return { message: ctx.t("prs.noMatch"), actions: <ClearSearch set={setQuery} /> }
        return { message: ctx.t("review.none") }
      }
      let root: HTMLDivElement | undefined
      onMount(() => requestAnimationFrame(() => root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()))
      return (
        <div class="wts" ref={root}>
          <div class="wla-step-head">
            <ui.IconButton
              icon="chevron-left"
              size="small"
              variant="ghost-muted"
              label={ctx.t("review.back")}
              onClick={backFromPrStep}
            />
            <span class="wla-step-title">{ctx.t("review.title", { folder: props.step.folder })}</span>
            <span class="wts-tabs-end">
              <Show when={props.step.picked || (loading() && result())}>
                <span class="wts-spinner" aria-hidden="true" />
              </Show>
              {props.end}
            </span>
          </div>
          <div class="wts-search">
            <div class="wts-search-field">
              <ui.TextInput
                type="search"
                label={ctx.t("review.search")}
                placeholder={ctx.t("review.search")}
                value={query()}
                onInput={setQuery}
                onSubmit={() => {
                  if (loading()) submitPending = true
                }}
                autofocus
              />
              <span class="wts-search-end">
                <NoCheckoutToggle
                  pressed={noCheckout()}
                  onToggle={() => {
                    setNoCheckoutPinned(!noCheckoutPinned())
                    root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
                  }}
                />
              </span>
            </div>
          </div>
          <Show when={!status()} fallback={<EmptyState actions={status()?.actions}>{status()?.message}</EmptyState>}>
            <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("review.search")}>
              <For each={result()?.items ?? []}>
                {(item) => (
                  <button
                    type="button"
                    role="option"
                    class="wts-row wts-pr-row"
                    disabled={!reviewable(item) || !!props.step.picked}
                    data-closed={reviewable(item) ? undefined : ""}
                    onClick={(event) => {
                      // Enter while a newer search is still running waits for its results instead of taking a stale row.
                      if (loading() && event.detail === 0) submitPending = true
                      else pick(item, event)
                    }}
                  >
                    <ReviewPrMark pr={item} review={item.id ? reviews()[item.id] : undefined} state={item.state} />
                    <span class="wts-stack">
                      <ScrollingText text={item.title} ellipsis="end" />
                      <span class="wts-subtext wts-pr-line">
                        <span>#{item.number}</span>
                        <Show when={item.state !== "open"}>
                          <span class="wts-pr-state" data-state={item.state}>
                            {ctx.t(item.state === "merged" ? "review.merged" : "review.closed")}
                          </span>
                          <span>{ctx.t(item.state === "merged" ? "review.mergedHint" : "review.closedHint")}</span>
                        </Show>
                        <Show when={item.state === "open"}>
                          <Show when={item.fork}>
                            <span class="wts-pr-fork">{ctx.t("review.fork")}</span>
                          </Show>
                          <span>{ctx.t("prs.by", { author: item.author })}</span>
                        </Show>
                      </span>
                    </span>
                    <PrUpdated updated={item.updated} />
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      )
    }

    // A PR picked again while its review is still choosing a folder would check it out twice; once the checkout runs,
    // the folder's git guard takes over.
    const reviewStarting = new Set<string>()
    const reviewPr = async (source: string, preset?: ReviewPrItem) => {
      const key = preset ? `${preset.repo}#${preset.number}` : undefined
      if (key) {
        if (reviewStarting.has(key)) return
        reviewStarting.add(key)
      }
      try {
        await startReview(source, preset)
      } finally {
        if (key) reviewStarting.delete(key)
      }
    }
    const startReview = async (source: string, preset?: ReviewPrItem) => {
      const rpc = gitRpc()
      if (!rpc) return
      // Without a preset, the review started from a folder's menu, so that folder is where it goes.
      const picked: PrPick | undefined = preset
        ? { pr: preset, noCheckout: false }
        : await pickReviewPr(
            basename(source),
            (query) => rpc.githubSearchReviewPrs({ directory: source, query }) as Promise<ReviewPrSearch>,
          )
      if (!picked) return
      const pr = picked.pr
      let target: ReviewTarget | undefined
      try {
        // Status checks are periodic, so refresh them before deciding which folders can take the checkout.
        const ref = server()
        if (ref) await readGitBatches(ref, withSiblingWorktrees([source]), { fresh: true, urgent: true })
        // Leaving the PR step during the refresh cancels the review.
        if (!preset && prStep()?.picked !== pr) return
        target = preset ? await pickReviewFolder(source, pr) : reviewHere(source, pr, picked.noCheckout)
      } finally {
        if (prStep()?.picked === pr) setPrStep(undefined)
      }
      if (!target) return
      dialog?.close()
      if (target.kind === "dirty") target = await askDirtyReview(target.directory, pr, target.changes)
      if (!target) return
      if (target.kind === "panel") return void openPrPreview(target.directory, pr)
      let directory: string
      if (target.kind === "create") {
        const created = await reviewWorktree(source, pr)
        if (!created) return
        directory = created
      } else {
        directory = target.directory
        if (target.kind === "open") {
          rememberReviewFolder(source, directory)
          void openReview(directory, pr, { ok: true, output: "", branch: gitStates()[directory]?.branch ?? pr.branch })
          return
        }
        // The discard dialog already warned about a running session.
        if (target.kind === "discard") {
          rememberReviewFolder(source, directory)
          return void prepareGit(directory, async () => {
            if (await discardAll(directory, `Loom's Review PR, discarding changes before checking out #${pr.number}`))
              runReviewCheckout(directory, pr)
          })
        }
        if (!(await confirmIfRunning(directory, ctx.t("git.title.review")))) return
      }
      rememberReviewFolder(source, directory)
      runReviewCheckout(directory, pr)
    }
    const runReviewCheckout = (directory: string, pr: ReviewPrItem) => {
      const folder = basename(directory)
      let checkout: ReviewCheckout | undefined
      runGit({
        action: "review",
        directory,
        target: `#${pr.number} ${pr.branch}`,
        start: async (client, runID) => {
          checkout = (await client.githubReviewCheckout({
            directory,
            runID,
            repo: pr.repo,
            number: pr.number,
          })) as ReviewCheckout
          return { ok: checkout.ok, output: checkout.output }
        },
        summary: (done) => {
          if (done.ok) return ctx.t("review.done", { number: pr.number })
          if (checkout?.reason === "dirty") return ctx.t("review.dirtyTitle", { folder })
          if (checkout?.reason === "worktree") {
            return ctx.t("review.worktree", {
              branch: checkout.branch ?? pr.branch,
              folder: basename(checkout.worktree ?? ""),
            })
          }
          if (checkout?.reason === "mismatch") {
            return ctx.t("review.mismatch", { other: pr.repo, repo: checkout.output || folder })
          }
          return undefined
        },
        onDone: (done) => {
          if (done.ok && checkout) void openReview(directory, pr, checkout)
        },
        fix: {
          action: `check out pull request ${pr.repo}#${pr.number} in this folder to review it`,
          command: `gh pr checkout ${pr.number} --repo ${pr.repo} --branch ${pr.fork && pr.author ? `${pr.author}/${pr.branch}` : pr.branch}`,
          source: "Loom's Review PR",
          pr: { repo: pr.repo, number: pr.number, title: pr.title, url: pr.url, branch: pr.branch, base: pr.base },
          details: () => [
            {
              label: "Why Loom stopped",
              text:
                checkout?.reason === "dirty"
                  ? "the folder has uncommitted changes (listed in the output)"
                  : checkout?.reason === "worktree"
                    ? `branch ${checkout.branch ?? pr.branch} is checked out in another worktree: ${checkout.worktree ?? "unknown"}`
                    : checkout?.reason === "mismatch"
                      ? `this folder's origin is ${checkout.output || "not on GitHub"}, not ${pr.repo}`
                      : "",
            },
          ],
        },
      })
    }

    const openReview = async (directory: string, pr: ReviewPrItem, checkout: ReviewCheckout) => {
      const reviewBranch = checkout.branch ?? pr.branch
      const base = checkout.base ?? pr.base
      stores.reviewBases.update((draft) => {
        const index = draft.list.findIndex((item) => item.directory === directory && item.branch === reviewBranch)
        if (index !== -1) draft.list.splice(index, 1)
        draft.list.push({ directory, branch: reviewBranch, base })
        if (draft.list.length > REVIEW_BASES_KEPT) draft.list.splice(0, draft.list.length - REVIEW_BASES_KEPT)
        return undefined
      })
      // Changes picks its base from the checked-out branch, so that has to be known before it loads commits.
      const ref = server()
      if (ref) await readGitBatches(ref, [directory], { fresh: true, urgent: true })
      const sessionID = await newSession(directory)
      if (!sessionID) return
      openPrWithChanges(sessionID, {
        repo: pr.repo,
        number: pr.number,
        branch: pr.branch,
        base: pr.base,
        title: pr.title,
        url: pr.url,
      })
    }

    // The branch Changes compares a folder's commits with: the base of the PR open for the checked-out branch (it can
    // be retargeted), else the base recorded when Review PR checked the branch out (a fork's local branch name matches
    // no PR), else the repo's default branch.
    const commitBase = (directory: string) => {
      const current = branch(directory)
      if (!current) return undefined
      const pr = branchPrs()[directory]
      if (pr && pr.branch === current && pr.state !== "merged" && pr.base) return pr.base
      return stores.reviewBases.value.list.find((item) => item.directory === directory && item.branch === current)?.base
    }

    // The latest commit of the PR open for a fork checkout's branch: the server counts ahead and behind against it,
    // since git status can't.
    const forkHead = (directory: string) => {
      const pr = branchPr(directory)
      if (!gitStates()[directory]?.tracking || !pr?.headSha || pr.state === "merged") return undefined
      return pr.headSha
    }

    function baseHints(directories: string[]) {
      return directories.flatMap((directory) => {
        const base = commitBase(directory)
        const head = forkHead(directory)
        const current = branch(directory)
        return (base || head) && current
          ? [{ directory, branch: current, ...(base ? { base } : {}), ...(head ? { head } : {}) }]
          : []
      })
    }
    createEffect(
      on(
        () => baseHints(gitDirectories()),
        (hints, previous = []) => {
          const old = new Map(previous.map((hint) => [hint.directory, hint]))
          const changed = new Set<string>()
          for (const { directory, branch, base, head } of hints) {
            const hint = old.get(directory)
            if (hint?.branch !== branch || hint.base !== base || hint.head !== head) changed.add(directory)
            old.delete(directory)
          }
          for (const directory of old.keys()) changed.add(directory)
          if (changed.size > 0) void refreshGitFor([...changed])
        },
        { defer: true },
      ),
    )

    const baseState = (directory: string) => {
      const state = gitStates()[directory]
      const preferred = commitBase(directory)
      if (
        state?.branch &&
        state.base &&
        state.baseBehind !== undefined &&
        (state.branch === state.base || branchPr(directory)?.state !== "merged") &&
        (!preferred || preferred === state.base)
      )
        return {
          branch: state.branch,
          base: state.base,
          label: state.branch === state.base ? `origin/${state.base}` : state.base,
          count: state.baseBehind,
        }
    }
    // Reads the folder's status now rather than trusting the sidebar's last periodic check; undefined after a failure,
    // which is reported.
    const freshGitState = async (directory: string) => {
      const rpc = gitRpc()
      if (!rpc) return undefined
      try {
        const seq = ++gitSeq
        const { states, checks } = (await rpc.gitState({
          directories: [directory],
          bases: baseHints([directory]),
          priorities: { [directory]: GIT_STATUS_PRIORITY.current },
          fresh: true,
        })) as {
          states: GitState[]
          checks?: GitCheck[]
        }
        applyGit(seq, [directory], states, checks)
        return states[0]
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("git.statusFailed") })
        return undefined
      }
    }
    const mergeBase = (directory: string, expected: { branch: string; base: string }, rebase = false) =>
      prepareGit(directory, async () => {
        const state = baseState(directory)
        if (!state?.count || state.base !== expected.base || state.branch !== expected.branch) return
        const { base, branch, label } = state
        const action = rebase ? "rebase" : "merge"
        if (!(await confirmIfRunning(directory, ctx.t(`git.title.${action}`)))) return
        // The user may have edited files since the sidebar's last status check.
        const fresh = await freshGitState(directory)
        if (fresh?.branch !== branch || fresh.base !== base || !baseState(directory)?.count) return
        const changes = fresh.changes
        // Rebasing commits already on the upstream means the next push has to replace them. A base branch tracking
        // its own origin only replays commits that aren't pushed yet. A fork checkout's commits came from the fork.
        const pushedTo = !rebase || fresh.upstream === `origin/${base}` ? undefined : (fresh.upstream ?? fresh.tracking)
        if (pushedTo || changes) {
          const ok = await ctx.dialogs.confirm({
            title: ctx.t(rebase ? "git.rebaseBase" : "git.mergeBase", { base: label }),
            description: [
              pushedTo ? ctx.t("git.rebasePushedWarning", { branch, upstream: pushedTo }) : "",
              changes ? ctx.t(rebase ? "git.stashRebaseWarning" : "git.stashWarning", { base: label, branch }) : "",
            ]
              .filter(Boolean)
              .join(" "),
            confirm: changes ? ctx.t(rebase ? "git.stashRebase" : "git.stashMerge") : ctx.t("git.rebaseConfirm"),
          })
          if (!ok) return
        }
        runGit({
          action,
          directory,
          target: label,
          start: (rpc, runID) =>
            rpc.gitMergeBase({ directory, runID, branch, base, stash: changes > 0, rebase }) as Promise<GitResult>,
          fix: {
            action: rebase ? `rebase ${branch} onto origin/${base}` : `merge origin/${base} into ${branch}`,
            command: rebase
              ? `git -c rebase.updateRefs=false rebase --no-autostash origin/${base}`
              : `git merge ${branch === base ? "--ff" : "--no-ff"} --no-edit --no-autostash --no-overwrite-ignore -m "Merge origin/${base} into ${branch}" origin/${base}`,
            source: rebase ? "Loom's Rebase onto base branch" : "Loom's Merge base branch",
            pr: failurePr(directory),
            details: [
              ...(changes
                ? [
                    {
                      label: "How Loom ran it",
                      text: `stashed all ${changes} local changes including untracked files, ran the ${action}, then reapplied the stash with --index`,
                    },
                  ]
                : []),
              ...(pushedTo
                ? [
                    {
                      label: "Note",
                      text: `${branch} was already pushed to ${pushedTo}; I accepted that the next push has to be a force push`,
                    },
                  ]
                : []),
            ],
          },
        })
      })
    const copyText = (text: string, title: string) =>
      void Promise.resolve()
        .then(() => navigator.clipboard.writeText(text))
        .then(
          () => ctx.toast.show({ variant: "success", title }),
          () => ctx.toast.show({ variant: "error", title: ctx.t("folder.copyFailed") }),
        )
    const discardChanges = (directory: string) =>
      prepareGit(directory, async () => {
        const folder = basename(directory)
        const fresh = await freshGitState(directory)
        if (!fresh) return
        if (!fresh.changes)
          return void ctx.toast.show({ variant: "default", title: ctx.t("folder.discardNone", { folder }) })
        const ok = await ctx.dialogs.confirm({
          title: ctx.plural("folder.discardTitle", fresh.changes, { folder }),
          description: [ctx.t("folder.discardDescription"), runningInside(directory) ? ctx.t("git.runningWarning") : ""]
            .filter(Boolean)
            .join(" "),
          confirm: ctx.t("folder.discard"),
          danger: true,
        })
        if (!ok) return
        await discardAll(directory)
      })
    // Stashes everything uncommitted in the folder, reporting how it went. True when nothing was left behind.
    const discardAll = async (directory: string, source = "Loom's Discard changes") => {
      const rpc = gitRpc()
      if (!rpc) return false
      const folder = basename(directory)
      const at = Date.now()
      const state = stateSnapshot(directory)
      const result = (await rpc.gitDiscardAll({ directory }).catch((cause: unknown) => ({
        ok: false,
        output: cause instanceof Error ? cause.message : String(cause),
      }))) as GitResult
      const left = result.remaining?.length
        ? ctx.t("folder.discardRemaining", {
            paths: [...result.remaining.slice(0, 3), ...(result.remaining.length > 3 ? ["…"] : [])].join(", "),
          })
        : ""
      const fixAction = {
        label: ctx.t("git.fixInSession"),
        run: () =>
          void fixFailure({
            action: "move every uncommitted change in this folder into a named stash, leaving it at its last commit",
            source,
            directory,
            at,
            state,
            details: [
              { label: "Paths left in place", text: (result.remaining ?? []).join("\n") },
              { label: "Stash Loom made", text: result.stashBackup ?? "" },
            ],
            command: `git stash push --include-untracked -m "Loom discard in ${folder} (…)" -- . (ignored files stay; nested repositories are left out)`,
            output: terminalText(result.output),
          }),
      }
      // git stashes nothing, and reports success, when the changes it counted are all outside this folder or are
      // things it can't stash, like nested repositories.
      if (result.ok && !/^Saved working directory/m.test(result.output))
        ctx.toast.show(
          left
            ? {
                variant: "error",
                title: ctx.t("folder.discardFailed", { folder }),
                description: left,
                actions: [fixAction],
              }
            : { variant: "default", title: ctx.t("folder.discardNone", { folder }) },
        )
      else if (result.ok)
        ctx.toast.show({
          variant: "success",
          title: ctx.t("folder.discarded", { folder }),
          description: [
            result.stashBackup ? ctx.t("folder.discardedBackup", { stash: result.stashBackup.slice(0, 7) }) : "",
            left,
          ]
            .filter(Boolean)
            .join(" "),
        })
      else
        ctx.toast.show({
          variant: "error",
          title: ctx.t("folder.discardFailed", { folder }),
          description: terminalText(result.output),
          actions: [fixAction],
        })
      return result.ok && !left
    }
    // Holding the menu's alternate key (⌥ on macOS, Shift elsewhere) swaps entries that have an `alt` for it.
    const folderMenu = (directory: string): MenuEntry[] => {
      const base = baseState(directory)
      const app = selectedOpenApp()
      const fileManager = desktopApps.find((item) => item.reveal)
      const pr = branchPr(directory)
      return [
        {
          label: ctx.t("changes"),
          run: () => void showChanges({ directory, working: true }),
          // Enabled whatever the sidebar's last check said; it checks again before discarding anything.
          alt: { label: ctx.t("folder.discard"), run: () => void discardChanges(directory) },
        },
        {
          label: ctx.t("review.menu"),
          run: () => void reviewPr(directory),
          alt: {
            label: ctx.t("folder.copyPrLink"),
            disabled: !pr,
            run: () => pr && copyText(pr.url, ctx.t("folder.copiedPrLink")),
          },
        },
        // With the file manager picked as the Open in app, Reveal already covers it.
        ...(app && !app.reveal && ctx.desktop
          ? [{ label: ctx.t("openIn.menu", { app: app.label }), run: () => void openInApp(directory, app) }]
          : []),
        ...(fileManager && ctx.desktop
          ? [
              {
                label: ctx.t("revealIn.menu", { app: fileManager.label }),
                run: () => void openInApp(directory, fileManager),
                alt: { label: ctx.t("folder.copyPath"), run: () => copyText(directory, ctx.t("folder.copiedPath")) },
              },
            ]
          : []),
        "separator",
        { label: ctx.t("git.pull"), run: () => void pull(directory) },
        { label: ctx.t("git.push"), run: () => push(directory) },
        ...(base
          ? [
              {
                label: ctx.t("git.mergeBase", { base: base.label }),
                count: base.count,
                disabled: !base.count,
                run: () => void mergeBase(directory, base),
                alt: {
                  label: ctx.t("git.rebaseBase", { base: base.label }),
                  count: base.count,
                  disabled: !base.count,
                  run: () => void mergeBase(directory, base, true),
                },
              },
            ]
          : []),
        { label: ctx.t("git.switch"), run: () => void switchBranch(directory) },
        "separator",
        groupFor(directory)
          ? {
              label: ctx.t("group.remove"),
              run: () => setFolderGroups(withoutMembers(folderGroups(), [directory])),
            }
          : { label: ctx.t("group.add"), run: () => void addFolderToGroup(directory) },
        { label: ctx.t("hideFolder"), run: () => setHidden(directory, true) },
        ...(linkedWorktree(directory)
          ? [{ label: ctx.t("worktree.delete"), run: () => void deleteWorktree(directory) }]
          : []),
      ]
    }

    // The repository a folder is a checkout of: its project, as OpenCode groups worktrees.
    const repoOf = (directory: string) =>
      projects().find((project) => project.directories.includes(directory))?.id ??
      (sessions() ?? []).find((session) => session.directory === directory)?.projectID ??
      directory
    // Visible ungrouped folders from different repos on the same non-default branch, by branch, leaving out `dismissed`.
    const sameBranchFolders = (dismissed: readonly string[]) =>
      groupSuggestions(
        gitDirectories().map((directory) => ({
          directory,
          repo: repoOf(directory),
          branch: branch(directory),
          base: gitStates()[directory]?.base,
        })),
        folderGroups(),
        dismissed,
      )
    const suggestedGroups = createMemo(() => sameBranchFolders(stores.groupSuggestions.value.dismissed))
    const dismissGroupSuggestion = (branchName: string) =>
      stores.groupSuggestions.update((draft) => {
        if (!draft.dismissed.includes(branchName)) draft.dismissed.push(branchName)
        return undefined
      })

    // Right-click › Add to group: the folders on the same branch first, then existing groups, then a group of its own.
    const addFolderToGroup = async (directory: string) => {
      const current = branch(directory)
      const sameBranch = current
        ? (sameBranchFolders([]).find((item) => item.branch === current)?.directories ?? []).filter(
            (other) => other !== directory,
          )
        : []
      const choice = await ctx.dialogs.select<string>({
        title: ctx.t("group.addTitle", { folder: basename(directory) }),
        options: [
          ...(sameBranch.length > 0
            ? [
                {
                  title: ctx.t("group.newWith", { folders: sameBranch.map(basename).join(", ") }),
                  description: ctx.t("group.newWithDescription", { branch: current! }),
                  value: "same",
                },
              ]
            : []),
          ...[...folderGroups()]
            .sort((a, b) => b.created - a.created)
            .map((group) => ({
              title: group.name,
              description: ctx.plural("group.folders", group.members.length),
              value: GROUP_KEY_PREFIX + group.id,
            })),
          { title: ctx.t("group.new"), value: "new" },
        ],
      })
      if (!choice) return
      if (choice.startsWith(GROUP_KEY_PREFIX))
        return setFolderGroups(addToGroup(folderGroups(), choice.slice(GROUP_KEY_PREFIX.length), [directory]))
      openGroupDialog({ directories: choice === "same" ? [directory, ...sameBranch] : [directory] })
    }

    const groupMenu = (group: FolderGroup): MenuEntry[] => [
      { label: ctx.t("group.edit"), run: () => openGroupDialog({ group }) },
      { label: ctx.t("group.ungroup"), run: () => setFolderGroups(removeGroup(folderGroups(), group.id)) },
    ]
    // A deleted group's collapsed state goes with it.
    createEffect(() => {
      // Before both stores load, the groups read as none and every saved key would look stale.
      if (!stores.folderGroups.ready() || !stores.tree.ready()) return
      const ids = new Set(folderGroups().map((group) => group.id))
      const stale = stores.tree.value.collapsed.filter(
        (key) => key.startsWith(GROUP_KEY_PREFIX) && !ids.has(key.slice(GROUP_KEY_PREFIX.length)),
      )
      if (stale.length === 0) return
      stores.tree.update((draft) => {
        for (let index = draft.collapsed.length - 1; index >= 0; index--)
          if (stale.includes(draft.collapsed[index])) draft.collapsed.splice(index, 1)
        return undefined
      })
    })

    const GroupIconSvg = (props: { name?: string; class?: string }) => (
      <span class={props.class ?? "wts-group-svg"} aria-hidden="true" innerHTML={groupIconSvg(props.name) ?? ""} />
    )

    // Creates a group of `directories`, or edits `group`: name, colour and an optional icon.
    // Marks a scrolling list with data-fade-start / data-fade-end while there's more to scroll that way.
    const fadeEdges = (axis: "x" | "y") => (el: HTMLElement) => {
      const update = () => {
        const [at, total, shown] =
          axis === "x"
            ? [el.scrollLeft, el.scrollWidth, el.clientWidth]
            : [el.scrollTop, el.scrollHeight, el.clientHeight]
        el.toggleAttribute("data-fade-start", at > 1)
        el.toggleAttribute("data-fade-end", at + shown < total - 1)
      }
      el.addEventListener("scroll", update, { passive: true })
      const resized = new ResizeObserver(update)
      resized.observe(el)
      const changed = new MutationObserver(update)
      changed.observe(el, { childList: true, subtree: true })
      onCleanup(() => {
        resized.disconnect()
        changed.disconnect()
      })
      requestAnimationFrame(update)
    }
    const openGroupDialog = (input: { directories?: readonly string[]; group?: FolderGroup }) => {
      const editing = input.group
      const directories = input.directories ?? []
      const [name, setName] = createSignal(
        editing?.name ??
          defaultGroupName(
            directories.map((directory) => branch(directory)),
            basename(directories[0] ?? ""),
          ),
      )
      const [color, setColor] = createSignal<GroupColor>(editing?.color ?? nextGroupColor(folderGroups()))
      // A new group starts with a random icon, which is quicker to keep or swap than picking from nothing.
      const [icon, setIcon] = createSignal<string | undefined>(
        editing ? editing.icon : GROUP_ICONS[Math.floor(Math.random() * GROUP_ICONS.length)]?.name,
      )
      const [showName, setShowName] = createSignal(!!editing?.showName)
      const [iconQuery, setIconQuery] = createSignal("")
      const [category, setCategory] = createSignal<string>()
      ctx.dialogs.open((handle) => {
        const icons = createMemo(() => searchGroupIcons(iconQuery(), iconQuery().trim() ? undefined : category()))
        const save = () => {
          const title = name().trim()
          if (!title) return
          if (editing)
            setFolderGroups(
              updateGroup(folderGroups(), editing.id, {
                name: title,
                color: color(),
                icon: icon(),
                showName: showName(),
              }),
            )
          else
            setFolderGroups(
              addGroup(folderGroups(), {
                id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
                name: title,
                color: color(),
                icon: icon(),
                showName: showName(),
                members: directories,
                created: Date.now(),
              }),
            )
          handle.close()
        }
        return (
          <ui.Dialog
            title={ctx.t(editing ? "group.editTitle" : "group.createTitle")}
            description={editing ? undefined : directories.map(basename).join(", ")}
            size="normal"
            footer={
              <>
                <ui.Button variant="ghost" onClick={handle.close}>
                  {ctx.t("group.cancel")}
                </ui.Button>
                <ui.Button variant="submit" disabled={!name().trim()} onClick={save}>
                  {ctx.t(editing ? "group.save" : "group.create")}
                </ui.Button>
              </>
            }
          >
            <div class="wts-group-form" data-color={color()}>
              <div class="wts-group-top">
                <span class="wts-group-chip" aria-hidden="true">
                  <Show when={icon()} fallback={<ui.Icon name="folder" size="small" />}>
                    {(name) => <GroupIconSvg name={name()} />}
                  </Show>
                </span>
                <ui.TextInput
                  label={ctx.t("group.name")}
                  value={name()}
                  onInput={setName}
                  onSubmit={save}
                  autofocus
                  class="wts-group-name-input"
                />
                {/* Without an icon the name always shows, so the box reads checked and can't be cleared. */}
                <label class="wts-group-show-name" title={ctx.t("group.showNameHint")}>
                  <input
                    type="checkbox"
                    checked={!icon() || showName()}
                    disabled={!icon()}
                    onChange={(event) => setShowName(event.currentTarget.checked)}
                  />
                  <span>{ctx.t("group.showName")}</span>
                </label>
              </div>
              <div class="wts-group-tools">
                <div class="wts-group-colours" role="radiogroup" aria-label={ctx.t("group.colour")}>
                  <For each={GROUP_COLORS}>
                    {(choice) => (
                      <button
                        type="button"
                        role="radio"
                        class="wts-group-colour"
                        data-color={choice}
                        aria-checked={color() === choice}
                        aria-label={ctx.t(`group.colour.${choice}`)}
                        title={ctx.t(`group.colour.${choice}`)}
                        onClick={() => setColor(choice)}
                      />
                    )}
                  </For>
                </div>
                <span class="wts-group-search" title={ctx.t("group.iconHint")}>
                  <ui.TextInput
                    type="search"
                    label={ctx.t("group.searchIcons")}
                    placeholder={ctx.t("group.searchIcons")}
                    value={iconQuery()}
                    onInput={setIconQuery}
                  />
                </span>
              </div>
              <Show when={!iconQuery().trim()}>
                <div
                  class="wts-group-cats"
                  ref={fadeEdges("x")}
                  onWheel={(event) => {
                    // A mouse wheel only scrolls vertically; turn that into scrolling along the row.
                    if (event.deltaX || !event.deltaY) return
                    event.currentTarget.scrollLeft += event.deltaY
                    event.preventDefault()
                  }}
                >
                  <For each={[undefined, ...GROUP_ICON_CATEGORIES]}>
                    {(item) => (
                      <button
                        type="button"
                        class="wts-group-cat"
                        aria-pressed={category() === item}
                        onClick={() => setCategory(item)}
                      >
                        {item ?? ctx.t("group.allIcons")}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <div
                class="wts-group-grid"
                role="listbox"
                aria-label={ctx.t("group.icon")}
                ref={(el) => {
                  fadeEdges("y")(el)
                  requestAnimationFrame(() => {
                    const picked = el.querySelector<HTMLElement>('[aria-selected="true"]')
                    if (picked)
                      el.scrollTop = picked.offsetTop - el.offsetTop - (el.clientHeight - picked.offsetHeight) / 2
                  })
                }}
              >
                <button
                  type="button"
                  role="option"
                  class="wts-group-pick wts-group-pick-none"
                  aria-selected={!icon()}
                  aria-label={ctx.t("group.noIcon")}
                  title={ctx.t("group.noIcon")}
                  onClick={() => setIcon(undefined)}
                >
                  <ui.Icon name="circle-ban-sign" size="small" />
                </button>
                <For each={icons()}>
                  {(item) => (
                    <button
                      type="button"
                      role="option"
                      class="wts-group-pick"
                      aria-selected={icon() === item.name}
                      aria-label={item.name.replace(/-/g, " ")}
                      title={item.name.replace(/-/g, " ")}
                      onClick={() => setIcon(item.name)}
                    >
                      <GroupIconSvg name={item.name} />
                    </button>
                  )}
                </For>
                <Show when={icons().length === 0}>
                  <span class="wts-group-hint wts-group-empty">{ctx.t("group.noIcons")}</span>
                </Show>
              </div>
            </div>
          </ui.Dialog>
        )
      })
    }

    const deletingWorktrees = new Set<string>()
    const linkedWorktree = (directory: string) =>
      removableWorktrees().has(directory) && !deletingWorktrees.has(directory)
        ? projects().find((item) => item.directories.includes(directory))
        : undefined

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

    // Branches survive `git worktree remove`; commits only a detached HEAD reaches don't. The worktree's sessions are
    // archived so the folder leaves the list with it.
    const removeWorktree = async (client: OpenCodeClient, projectID: string, canonical: string, directory: string) => {
      const folder = basename(directory)
      const inFolder = await worktreeSessions(client, projectID, directory)
      const git = gitStates()[directory]
      const changes = git?.changes ?? 0
      const ok = await ctx.dialogs.confirm({
        title: ctx.t("worktree.deleteTitle", { folder }),
        description: [
          ctx.t("worktree.deleteDescription", { path: directory }),
          git?.branch
            ? ctx.t("worktree.deleteKeepsBranch", { branch: git.branch })
            : git
              ? ctx.t("worktree.deleteDetached")
              : "",
          changes > 0 ? ctx.plural("worktree.deleteChanges", changes) : "",
          inFolder.length > 0 ? ctx.plural("worktree.deleteSessions", inFolder.length) : "",
          inFolder.some((session) => running(session.id)) ? ctx.t("worktree.deleteRunning") : "",
        ]
          .filter(Boolean)
          .join(" "),
        confirm: ctx.t("worktree.deleteConfirm"),
        danger: true,
      })
      if (!ok) return
      const at = Date.now()
      let forcedRun = false
      const attempt = async (force: boolean) => {
        forcedRun = force
        const pending = ctx.toast.show({
          variant: "loading",
          title: ctx.t("worktree.deleting", { folder }),
          persistent: true,
        })
        try {
          await client.worktree.remove({ projectID, directory, force })
          return undefined
        } catch (cause) {
          return serverError(cause)
        } finally {
          pending.dismiss()
        }
      }
      // git refuses a worktree with changes until forced. The count above may be stale, so the server decides; the
      // first confirmation already covered changes it knew of.
      let failure = await attempt(false)
      if (failure?.forceRequired) {
        const forced =
          changes > 0 ||
          (await ctx.dialogs.confirm({
            title: ctx.t("worktree.dirtyTitle", { folder }),
            description: ctx.t("worktree.dirtyDescription"),
            confirm: ctx.t("worktree.deleteAnyway"),
            danger: true,
          }))
        if (!forced) return
        failure = await attempt(true)
      }
      if (failure) {
        const message = failure.message
        ctx.toast.show({
          variant: "error",
          title: ctx.t("worktree.deleteFailed", { folder }),
          description: message,
          actions: [
            {
              label: ctx.t("git.fixInSession"),
              // The worktree may be half gone, so the session starts in the project's main folder.
              run: () =>
                void fixFailure(
                  {
                    action: `remove the linked worktree at ${directory}${forcedRun ? ", discarding its uncommitted changes as I confirmed" : ""}`,
                    source: "Loom's Delete worktree",
                    directory,
                    at,
                    state: git ? toFailureState(git) : undefined,
                    details: [
                      { label: "Main folder of the project", text: canonical },
                      {
                        label: "How Loom runs it",
                        text: `asks OpenCode to remove the worktree${forcedRun ? " with force" : ""}, which runs git worktree remove and unregisters it from OpenCode. The branch is kept. Afterwards Loom archives the worktree's ${inFolder.length} sessions.`,
                      },
                    ],
                    output: message,
                  },
                  { in: canonical },
                ),
            },
          ],
        })
        return
      }
      const wasOpen = inFolder.some((session) => session.id === activeID())
      // The archive event would otherwise move on to a neighbour in the deleted folder.
      for (const session of inFolder) archivingHere.add(session.id)
      const archived = await Promise.allSettled(inFolder.map((session) => setArchived(session.id, true)))
      setTimeout(() => {
        for (const session of inFolder) archivingHere.delete(session.id)
      }, 5_000)
      if (wasOpen) {
        const gone = new Set(inFolder.map((session) => session.id))
        const listed = new Set((sessions() ?? []).map((session) => session.id))
        const previous = [...visited].reverse().find((id) => !gone.has(id) && listed.has(id))
        if (previous) openSession(previous)
        else void newSession(canonical)
      }
      scheduleLoad(true)
      if (archived.some((result) => result.status === "rejected"))
        ctx.toast.show({ variant: "error", title: ctx.t("archive.failed") })
      ctx.toast.show({ variant: "success", title: ctx.t("worktree.deleted", { folder }) })
    }

    const ContextMenu = () => {
      const close = () => setMenu(undefined)
      // While open, the menu takes every key first (capture phase, registered before the pop-up's own handlers), so
      // Escape closes only the menu and arrows, Enter and Tab don't reach the list or tabs behind it.
      const stepIn = (items: MenuEntry[], from: number, by: number) => {
        for (let i = 1; i <= items.length; i++) {
          const next = (from + by * i + items.length * 2) % items.length
          const entry = items[next]
          if (entry && entry !== "separator" && !shownEntry(entry).disabled) return next
        }
        return -1
      }
      // A keyboard highlight that lands on an entry the swap disabled moves to the next one Enter can run. The
      // pointer's highlight follows the pointer instead.
      createEffect(
        on(
          menuAlt,
          () => {
            const state = menu()
            const index = menuIndex()
            const entry = state?.items[index]
            if (!state || !menuKeyboardHighlight || !entry || entry === "separator" || !shownEntry(entry).disabled)
              return
            setMenuIndex(stepIn(state.items, index, 1))
          },
          { defer: true },
        ),
      )
      const onKey = (event: KeyboardEvent) => {
        const state = menu()
        if (!state || event.isComposing) return
        // Only the key itself counts: ⇧F10 opens the menu with Shift already down, which mustn't swap entries.
        if (event.key === menuAltKey) return void setMenuAlt(true)
        const items = state.items
        const step = (from: number, by: number) => {
          menuKeyboardHighlight = true
          return stepIn(items, from, by)
        }
        const consume = () => {
          event.preventDefault()
          event.stopImmediatePropagation()
        }
        if (event.key === "Escape") {
          consume()
          close()
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          consume()
          const current = menuIndex()
          const by = event.key === "ArrowDown" ? 1 : -1
          setMenuIndex(step(current === -1 ? (by === 1 ? -1 : 0) : current, by))
        } else if (event.key === "Home" || event.key === "End") {
          consume()
          setMenuIndex(event.key === "Home" ? step(-1, 1) : step(0, -1))
        } else if (event.key === "Enter" || event.key === " ") {
          consume()
          const entry = items[menuIndex()]
          const shown = entry && entry !== "separator" ? shownEntry(entry) : undefined
          if (shown && !shown.disabled) {
            close()
            shown.run()
          }
        } else if (event.key === "Tab") consume()
      }
      const onKeyUp = (event: KeyboardEvent) => {
        if (menu() && event.key === menuAltKey) setMenuAlt(false)
      }
      const onPointer = (event: PointerEvent) => {
        if (!(event.target instanceof Element) || !event.target.closest(".wts-menu")) close()
      }
      document.addEventListener("keydown", onKey, true)
      document.addEventListener("keyup", onKeyUp, true)
      document.addEventListener("pointerdown", onPointer, true)
      window.addEventListener("blur", close)
      window.addEventListener("resize", close)
      onCleanup(() => {
        document.removeEventListener("keydown", onKey, true)
        document.removeEventListener("keyup", onKeyUp, true)
        document.removeEventListener("pointerdown", onPointer, true)
        window.removeEventListener("blur", close)
        window.removeEventListener("resize", close)
      })
      const item = (entry: MenuAction, index: number) => {
        const shown = () => shownEntry(entry)
        return (
          <button
            type="button"
            role="menuitem"
            disabled={shown().disabled}
            class="wts-menu-item"
            tabIndex={-1}
            classList={{ "wts-menu-item-highlight": menuIndex() === index }}
            onPointerMove={(event) => {
              menuKeyboardHighlight = false
              setMenuAlt(menuAltHeld(event))
              setMenuIndex(index)
            }}
            onClick={(event) => {
              setMenuAlt(menuAltHeld(event))
              const picked = shown()
              if (picked.disabled) return
              close()
              picked.run()
            }}
          >
            <Show when={entry.alt} fallback={entry.label}>
              {(alt) => (
                // Both labels share one grid cell so the menu keeps its width when ⌥ swaps them.
                <span class="wts-menu-label">
                  <span classList={{ "wts-menu-label-hidden": menuAlt() }}>{entry.label}</span>
                  <span classList={{ "wts-menu-label-hidden": !menuAlt() }}>{alt().label}</span>
                </span>
              )}
            </Show>
            <Show when={shown().count !== undefined}>
              <span class="wts-menu-count">{shown().count}</span>
            </Show>
          </button>
        )
      }
      return (
        <Show when={menu()}>
          {(state) => {
            let element: HTMLDivElement | undefined
            const [width, setWidth] = createSignal(200)
            // Effects run after the menu is in the DOM and before it paints, so a long label never shows off-screen.
            createEffect(on(state, () => element && setWidth(element.offsetWidth)))
            return (
              <Portal>
                <div
                  ref={element}
                  class="wts-menu"
                  role="menu"
                  style={{
                    left: `${Math.max(8, Math.min(state().x, window.innerWidth - width() - 8))}px`,
                    top: `${Math.max(8, Math.min(state().y, window.innerHeight - menuHeight(state().items) - 8))}px`,
                  }}
                >
                  <For each={state().items}>
                    {(entry, index) =>
                      entry === "separator" ? <div class="wts-menu-separator" role="separator" /> : item(entry, index())
                    }
                  </For>
                </div>
              </Portal>
            )
          }}
        </Show>
      )
    }
    const openSession = (id: string) => ctx.tabs.open({ server: SERVER, id }, { focus: true })
    // Tracks sessions created solely to open the Git changes panel, so their collapsed folders stay collapsed.
    const changesCreating = new Map<string, number>()
    const changesSessions = new Set<string>()
    createKeyed(
      () => server()?.data,
      (data) => {
        onCleanup(
          data.on("session.created", (event) => {
            if (event.data.parentID) return
            const directory = event.data.location.directory
            if (!directory) return
            if (changesSessions.has(event.data.sessionID) || (changesCreating.get(directory) ?? 0) > 0) return
            expandDirectory(directory)
          }),
        )
      },
    )

    // A draft from ctx.layout.draft runs in the app's default workspace (usually the main checkout), not the
    // directory it was opened from, so the session is created up front in the folder itself. An unused session
    // already in the folder is reopened instead, so repeated clicks don't pile up empty sessions.
    // A create still running for a folder answers repeat requests, since its session isn't listed yet to be reused.
    const sessionCreating = new Map<string, Promise<string | undefined>>()
    const newSession = (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => {
      const running = sessionCreating.get(directory)
      if (running) return running
      const task = startNewSession(directory, options).finally(() => sessionCreating.delete(directory))
      sessionCreating.set(directory, task)
      return task
    }
    const startNewSession = async (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => {
      const ref = server()
      if (!ref) return
      // A saved row may have been used or archived since, so only the server's list offers one to reuse.
      const unused = (sessionsLive() ? (sessions() ?? []) : [])
        .filter((session) => session.directory === directory && session.empty && session.id !== options?.skip)
        .sort((a, b) => b.updated - a.updated)[0]
      if (unused) {
        if (!options?.keepCollapsed) expandDirectory(directory)
        ctx.tabs.open({ server: SERVER, id: unused.id }, { focus: true })
        return unused.id
      }
      if (options?.keepCollapsed) changesCreating.set(directory, (changesCreating.get(directory) ?? 0) + 1)
      try {
        const created = await ref.client.session.create({
          location: { directory },
        })
        if (options?.keepCollapsed) {
          changesSessions.add(created.id)
          setTimeout(() => changesSessions.delete(created.id), 5000)
        } else {
          expandDirectory(directory)
        }
        ctx.tabs.open({ server: SERVER, id: created.id }, { focus: true })
        scheduleLoad(false)
        return created.id
      } catch {
        ctx.toast.show({ variant: "error", title: ctx.t("newSession.failed") })
      } finally {
        if (options?.keepCollapsed) {
          const left = (changesCreating.get(directory) ?? 1) - 1
          if (left > 0) changesCreating.set(directory, left)
          else changesCreating.delete(directory)
        }
      }
    }

    // Quotes `text` into a fresh session in the folder and sends it with `comment` as the prompt. The composer can't
    // send until the model catalog loads, so this waits for it; if it never gets there, the quote stays attached for
    // the user to send.
    const sendToNewSession = async (
      directory: string,
      quote: { text: string; comment: string; label: string; subject: string },
    ) => {
      const sessionID = await newSession(directory)
      if (!sessionID) return
      whenRouted(sessionID, () => {
        const box = ctx.screen.current()?.composer
        if (!box) return
        const commentID = `${ctx.id}:fix-${Date.now()}`
        box.attach({
          type: "quote",
          commentID,
          text: quote.text,
          comment: quote.comment,
          source: { label: quote.label, icon: "console", subject: quote.subject },
        })
        const started = Date.now()
        const timer = setInterval(() => {
          if (ctx.sessions.current()?.id !== sessionID) return clearInterval(timer)
          if (box.delivery()) {
            clearInterval(timer)
            box.send(commentID)
          } else if (Date.now() - started > 10000) {
            clearInterval(timer)
            box.focus(commentID)
          }
        }, 100)
      })
    }

    const toFailureState = (state: GitState): FailureState => {
      const { directory: _, watched: __, ...rest } = state
      return rest
    }
    // What the sidebar last read of the folder, kept with a failure so the agent can tell what changed since.
    const stateSnapshot = (directory: string) => {
      const state = gitStates()[directory]
      return state ? toFailureState(state) : undefined
    }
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
    // Sends a failed action to the agent in a fresh session: the report quoted, with the generic recovery prompt
    // unless `comment` replaces it. The session starts in the folder the action ran in, or `in`.
    const fixFailure = (report: FailureReport, options: { comment?: string; in?: string } = {}) =>
      sendToNewSession(options.in ?? report.directory, {
        text: failureReportText(report),
        comment: options.comment ?? prompt("fix.actionPrompt", { action: report.action }),
        label: report.source.replace(/^Loom's /, ""),
        subject: `Failed: ${report.action}, in ${report.directory}`,
      })

    // Repository maintenance: the server reads each repo's health when due; a repo with findings gets a reminder that
    // stays until acted on, shown again at most once a day after being closed, and never while muted.
    const [repoHealth, setRepoHealth] = createStore<Record<string, RepoHealth | undefined>>({})
    const maintenanceToasts = new Map<string, { dismiss(): void }>()
    const healthSummary = (health: RepoHealth) => {
      const text = health.issues
        .map((issue) =>
          issue.count === undefined
            ? ctx.t(`maintenance.issue.${issue.kind}`)
            : ctx.plural(`maintenance.issue.${issue.kind}`, issue.count),
        )
        .join(" · ")
      return text.charAt(0).toUpperCase() + text.slice(1)
    }
    const repoName = (repo: string) => repoHealth[repo]?.name ?? basename(repo.replace(/\/\.git\/?$/, ""))
    const closeMaintenanceToast = (repo: string) => {
      maintenanceToasts.get(repo)?.dismiss()
      maintenanceToasts.delete(repo)
    }
    const setMaintenanceMuted = (repo: string, muted: boolean) => {
      if (muted) closeMaintenanceToast(repo)
      stores.maintenanceMuted.update((draft) => {
        const at = draft.repos.indexOf(repo)
        if (at !== -1) draft.repos.splice(at, 1)
        if (muted) draft.repos.push(repo)
        return undefined
      })
    }
    const cleanUpRepo = (health: RepoHealth) => {
      closeMaintenanceToast(health.repo)
      void sendToNewSession(health.directory, {
        text: health.details,
        comment: prompt("git.maintenancePrompt", { repo: health.name }),
        label: ctx.t("maintenance.quoteLabel"),
        subject: `Git maintenance check for ${health.directory}`,
      })
    }
    const remindMaintenance = (health: RepoHealth) => {
      if (stores.maintenanceMuted.value.repos.includes(health.repo)) return
      const shown = stores.maintenanceShown.value.list.find((item) => item.repo === health.repo)?.at ?? 0
      if (Date.now() - shown < MAINTENANCE_REMIND_MS) return
      stores.maintenanceShown.update((draft) => {
        const at = draft.list.findIndex((item) => item.repo === health.repo)
        if (at !== -1) draft.list.splice(at, 1)
        draft.list.push({ repo: health.repo, at: Date.now() })
        if (draft.list.length > MAINTENANCE_SHOWN_KEPT) draft.list.splice(0, draft.list.length - MAINTENANCE_SHOWN_KEPT)
        return undefined
      })
      closeMaintenanceToast(health.repo)
      const handle = ctx.toast.show({
        title: ctx.t("maintenance.title", { name: health.name }),
        description: healthSummary(health),
        persistent: true,
        actions: [
          { label: ctx.t("maintenance.cleanUp"), run: () => cleanUpRepo(health) },
          { label: ctx.t("maintenance.mute"), run: () => setMaintenanceMuted(health.repo, true) },
        ],
      })
      maintenanceToasts.set(health.repo, handle)
    }
    let healthChecking = false
    let healthAgain: boolean | undefined
    // Background checks run only in the focused window, like fetches; the server decides which repos are due.
    const checkRepoHealth = async (fresh = false) => {
      const ref = server()
      const settings = stores.maintenance.value
      const directories = gitDirectories()
      if (!ref || disposed || !settings.enabled || directories.length === 0 || document.hidden) return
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
        if (disposed || !stores.maintenance.value.enabled) return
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
        if (healthAgain !== undefined && !disposed) {
          const again = healthAgain
          healthAgain = undefined
          void checkRepoHealth(again)
        }
      }
    }
    const healthInterval = setInterval(() => void checkRepoHealth(), GIT_FETCH_TICK_MS)
    const onHealthFocus = () => void checkRepoHealth()
    window.addEventListener("focus", onHealthFocus)
    onCleanup(() => {
      clearInterval(healthInterval)
      window.removeEventListener("focus", onHealthFocus)
    })
    createEffect(
      on(
        () => [stores.maintenance.value.enabled, stores.maintenance.value.branches, stores.maintenance.value.stashes],
        ([enabled]) => {
          if (enabled) return void checkRepoHealth(true)
          for (const repo of [...maintenanceToasts.keys()]) closeMaintenanceToast(repo)
        },
        { defer: true },
      ),
    )

    const [revealFile, setRevealFile] = createSignal<{ sessionID: string; path: string; seq: number; pr?: string }>()
    let revealSeq = 0
    const [workingTarget, setWorkingTarget] = createSignal<{ sessionID: string; seq: number; mode: WorkMode }>()
    let workingSeq = 0

    // GitHub ignores case in repo names.
    const isPr = (a: PrRef, b: PrRef) => a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase()
    const prDetailsOf = (pr: PrRef): BranchPullRequest | undefined => {
      const item = stores.prDetails.value.list.find((entry) => isPr(entry, pr))
      return item ? { ...item, state: "open" } : undefined
    }
    // Records a PR's details; unchanged details leave the store alone. Commits and the node id missing from `next` are
    // kept from before until GitHub is read again.
    const savePrDetails = (next: PrPreview) => {
      const known = stores.prDetails.value.list.find((entry) => isPr(entry, next))
      const pr = {
        ...next,
        id: next.id ?? known?.id,
        headSha: next.headSha ?? known?.headSha,
        baseSha: next.baseSha ?? known?.baseSha,
      }
      if (
        known &&
        known.branch === pr.branch &&
        known.base === pr.base &&
        known.title === pr.title &&
        known.url === pr.url &&
        (known.headSha ?? "") === (pr.headSha ?? "") &&
        (known.baseSha ?? "") === (pr.baseSha ?? "") &&
        (known.id ?? "") === (pr.id ?? "")
      )
        return
      stores.prDetails.update((draft) => {
        const at = draft.list.findIndex((entry) => isPr(entry, pr))
        if (at !== -1) draft.list.splice(at, 1)
        const { repo, number, branch, base, title, url, id, headSha, baseSha } = pr
        draft.list.push({
          repo,
          number,
          branch,
          base,
          title,
          url,
          ...(id ? { id } : {}),
          ...(headSha ? { headSha } : {}),
          ...(baseSha ? { baseSha } : {}),
        })
        if (draft.list.length > PR_DETAILS_KEPT) draft.list.splice(0, draft.list.length - PR_DETAILS_KEPT)
        return undefined
      })
    }
    // Why a PR's details couldn't be read, by `owner/repo#number`, until a later read succeeds.
    const [prDetailsErrors, setPrDetailsErrors] = createSignal<Record<string, string>>({})
    // Reads of a PR under way, shared by everyone asking for it meanwhile.
    const prDetailsLoading = new Map<string, Promise<PullRequestDetails["pr"]>>()
    /** Reads the PR from GitHub into the details store; resolves to the details, or undefined when it couldn't. */
    // When each PR's details were last read, so a tab opened right after a read doesn't ask GitHub again.
    const prDetailsReadAt = new Map<string, number>()
    const PR_DETAILS_FRESH_MS = 15_000
    // One read of a PR from GitHub at a time, shared by its changes tab and its PR panel. `fresh` asks for a read
    // that starts after the call, as after an action on the PR.
    const pullRequestReads = createShared<PullRequestDetails>()
    const readPullRequest = (
      rpc: NonNullable<ReturnType<typeof gitRpc>>,
      pr: PrRef,
      options?: { fresh?: boolean; lane?: Lane },
    ) =>
      pullRequestReads.run(
        prRefKey(pr).toLowerCase(),
        () =>
          requests.schedule(
            options?.lane ?? "interactive",
            () => rpc.githubPullRequest({ repo: pr.repo, number: pr.number }) as Promise<PullRequestDetails>,
            { label: "githubPullRequest" },
          ),
        { fresh: options?.fresh },
      )
    const refreshPrDetails = (pr: PrRef, options?: { unlessFresh?: boolean }): Promise<PullRequestDetails["pr"]> => {
      const rpc = gitRpc()
      const key = prRefKey(pr).toLowerCase()
      if (!rpc) return Promise.resolve(undefined)
      const pending = prDetailsLoading.get(key)
      if (pending) return pending
      if (options?.unlessFresh && Date.now() - (prDetailsReadAt.get(key) ?? 0) < PR_DETAILS_FRESH_MS)
        return Promise.resolve(undefined)
      const read = readPrDetails(rpc, pr, key, !options?.unlessFresh).finally(() => prDetailsLoading.delete(key))
      prDetailsLoading.set(key, read)
      return read
    }
    const readPrDetails = async (
      rpc: NonNullable<ReturnType<typeof gitRpc>>,
      pr: PrRef,
      key: string,
      fresh: boolean,
    ) => {
      try {
        const result = await readPullRequest(rpc, pr, { fresh })
        const details = result.pr
        if (result.status !== "ok" || !details) throw new Error(result.message || result.status)
        savePrDetails({
          repo: details.repo,
          number: details.number,
          branch: details.branch,
          base: details.base,
          title: details.title,
          url: details.url,
          id: details.id,
          headSha: details.headSha,
          ...(details.baseSha ? { baseSha: details.baseSha } : {}),
        })
        setPrDetailsErrors(({ [key]: _, ...rest }) => rest)
        prDetailsReadAt.set(key, Date.now())
        return details
      } catch (cause) {
        setPrDetailsErrors((known) => ({ ...known, [key]: cause instanceof Error ? cause.message : String(cause) }))
        return undefined
      }
    }
    // The sidebar folders a PR's commits can be read from, best first: those with a remote on the PR's repo (`origin`,
    // or `upstream` in a fork's clone), on its branch first, then the session's own folder. Undefined when unknown.
    const prSources = async (sessionDirectory: string, pr: PrPreview) => {
      const rpc = gitRpc()
      if (!rpc) return undefined
      const candidates = [...new Set([sessionDirectory, ...gitDirectories()])]
      const result = (await rpc.githubFolderRepos({ directories: candidates }).catch(() => undefined)) as
        { repos: Record<string, string>; remotes?: Record<string, string[]> } | undefined
      if (!result) return undefined
      const repo = pr.repo.toLowerCase()
      const matching = candidates.filter((item) =>
        (result.remotes?.[item] ?? [result.repos[item] ?? ""]).some((each) => each.toLowerCase() === repo),
      )
      const onBranch = (item: string) => !!pr.branch && gitStates()[item]?.branch === pr.branch
      const rank = (item: string) => (onBranch(item) ? 0 : 2) + (item === sessionDirectory ? 0 : 1)
      return matching.sort((a, b) => rank(a) - rank(b))
    }
    // The folder each session's tab for a PR reads it from ("" for GitHub's diff), kept so the tab never moves to
    // another folder that suits it better later.
    const prSourceKey = (sessionID: string, pr: PrRef) => `${sessionID}\n${prRefKey(pr).toLowerCase()}`
    const savedPrSource = (key: string) =>
      stores.prChangesSources.value.list.find((entry) => entry.key === key)?.directory
    const savePrSource = (key: string, directory: string) =>
      stores.prChangesSources.update((draft) => {
        const at = draft.list.findIndex((entry) => entry.key === key)
        if (at !== -1) draft.list.splice(at, 1)
        draft.list.push({ key, directory })
        if (draft.list.length > PR_SOURCES_KEPT) draft.list.splice(0, draft.list.length - PR_SOURCES_KEPT)
        return undefined
      })

    const customPrompt = (key: PromptKey) =>
      stores.prompts.value.list.find((item) => item.key === key)?.text.trim() || undefined
    // The built-in text, with placeholders left as {{name}} so the editor shows where values go.
    const defaultPrompt = (key: PromptKey) => {
      if (key === "changes.commitDraftPrompt") return DEFAULT_COMMIT_INSTRUCTIONS
      const spec = EDITABLE_PROMPTS.find((item) => item.key === key)
      return ctx.t(key, Object.fromEntries((spec?.vars ?? []).map((name) => [name, `{{${name}}}`])))
    }
    const prompt = (key: PromptKey, vars?: PromptVars) => fillPrompt(customPrompt(key) ?? defaultPrompt(key), vars)
    const setPrompt = (key: PromptKey, text: string | undefined) =>
      stores.prompts.update((draft) => {
        const index = draft.list.findIndex((item) => item.key === key)
        if (index !== -1) draft.list.splice(index, 1)
        if (text?.trim() && text.trim() !== defaultPrompt(key).trim())
          draft.list.push({ key, text, base: defaultPrompt(key) })
        return undefined
      })
    // Edits saved before `base` was recorded were made against an older default, so they count as outdated.
    const defaultChanged = (key: PromptKey) => {
      const saved = stores.prompts.value.list.find((item) => item.key === key)
      return !!saved?.text.trim() && saved.base?.trim() !== defaultPrompt(key).trim()
    }

    // Kept in memory as it changes and saved a second after the last change, so a value updated on every scroll frame
    // isn't written each time. The most recent MAX_SESSIONS entries are kept.
    const savedMemory = <V extends object>(store: {
      readonly value: { readonly list: readonly (V & { readonly key: string })[] }
      set(value: { list: (V & { key: string })[] }): void
    }) => {
      // Values set in this window since the last save. Other windows save to the same store meanwhile, so a save
      // merges into what's stored rather than replacing it.
      const unsaved = new Map<string, V & { key: string }>()
      let list: readonly (V & { readonly key: string })[] | undefined
      let byKey = new Map<string, V>()
      const stored = () => {
        const current = untrack(() => store.value.list)
        if (current !== list) {
          list = current
          byKey = new Map(current.map((item) => [item.key, item]))
        }
        return byKey
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const save = () => {
        timer = undefined
        const kept = untrack(() => store.value.list).filter((item) => !unsaved.has(item.key))
        store.set({ list: [...kept, ...unsaved.values()].slice(-MAX_SESSIONS) })
        unsaved.clear()
      }
      const flush = () => {
        if (!timer) return
        clearTimeout(timer)
        save()
      }
      onCleanup(flush)
      return {
        flush,
        get: (key: string): V | undefined => unsaved.get(key) ?? stored().get(key),
        set: (key: string, value: V) => {
          unsaved.delete(key)
          unsaved.set(key, { ...value, key })
          clearTimeout(timer)
          timer = setTimeout(save, 1_000)
        },
      }
    }
    const prViews = savedMemory<PrTabView>(stores.prTabViews)
    type QueueView = Omit<(typeof stores.prQueueViews.value.list)[number], "key">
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
        return (await rpc.polishText({ text, kind, instructions: prompt("text.polishPrompt") }, { signal })) as string
      },
      notify: (error) =>
        ctx.toast.show(
          error === undefined
            ? { title: ctx.t("polish.unchanged") }
            : { variant: "error", title: ctx.t("polish.failed"), description: String(error) },
        ),
    })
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
          if (last?.session === session && last.mode === view.mode && last.commit === commit && last.turn === turn)
            return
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
    const showChanges = async (
      target: ({ sessionID: string } | { directory: string }) & {
        path?: string
        /** Shows the working copy as it is now: no commit view or agent turn, and a fresh listing. */
        working?: boolean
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
        setWorkingTarget({ sessionID, seq: ++workingSeq, mode })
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

    const ui = ctx.ui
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
              title={row().title}
              onClick={() => {
                props.onPick?.()
                openSession(row().id)
              }}
              onContextMenu={(event) => openMenu(event, sessionMenu(row()))}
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
    const PrMark = (props: { pr: BranchPullRequest; reviewOnly?: boolean }) => (
      <span class="wts-pr-mark">
        <ui.Icon
          name={props.pr.state === "merged" ? ctx.icons.prMerged : ctx.icons.pr}
          size="small"
          class="wts-git-icon"
        />
        <Show when={props.reviewOnly ? reviewReadiness(props.pr) : prReadiness(props.pr)}>
          {(readiness) => <span class="wts-pr-dot" data-readiness={readiness()} aria-hidden="true" />}
        </Show>
      </span>
    )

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
                            name={folded() || sessions().length === 0 ? "folder" : ctx.icons.folderOpen}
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

    // Dragging one folder onto another groups them; onto a grouped folder adds it to that group. Dropping a grouped
    // folder anywhere else in the list takes it out of its group.
    const [draggedFolder, setDraggedFolder] = createSignal<string>()
    const [dropFolder, setDropFolder] = createSignal<string>()
    const canDropOn = (target: string) => {
      const dragged = draggedFolder()
      if (!dragged || dragged === target) return false
      const group = groupFor(target)
      return !group || group !== groupFor(dragged)
    }
    const dropOnFolder = (target: string) => {
      const dragged = draggedFolder()
      endFolderDrag()
      if (!dragged || dragged === target) return
      const group = groupFor(target)
      if (group) setFolderGroups(addToGroup(folderGroups(), group.id, [dragged]))
      else openGroupDialog({ directories: [target, dragged] })
    }
    const endFolderDrag = () => {
      setDraggedFolder(undefined)
      setDropFolder(undefined)
    }
    const folderDragHandlers = (directory: () => string) => ({
      draggable: true,
      onDragStart: (event: DragEvent) => {
        if (!event.dataTransfer) return
        event.dataTransfer.effectAllowed = "move"
        event.dataTransfer.setData("text/plain", directory())
        setDraggedFolder(directory())
      },
      onDragEnd: endFolderDrag,
      onDragOver: (event: DragEvent) => {
        if (!canDropOn(directory())) return
        event.preventDefault()
        event.stopPropagation()
        setDropFolder(directory())
      },
      onDragLeave: (event: DragEvent) => {
        const next = event.relatedTarget
        if (next instanceof Node && (event.currentTarget as HTMLElement).contains(next)) return
        if (dropFolder() === directory()) setDropFolder(undefined)
      },
      onDrop: (event: DragEvent) => {
        if (!canDropOn(directory())) return
        event.preventDefault()
        event.stopPropagation()
        dropOnFolder(directory())
      },
    })
    // A collapsed group's row takes any folder not already in it.
    const groupDragHandlers = (id: string) => {
      const key = GROUP_KEY_PREFIX + id
      const accepts = () => {
        const dragged = draggedFolder()
        return !!dragged && groupFor(dragged)?.id !== id
      }
      return {
        onDragOver: (event: DragEvent) => {
          if (!accepts()) return
          event.preventDefault()
          event.stopPropagation()
          setDropFolder(key)
        },
        onDragLeave: (event: DragEvent) => {
          const next = event.relatedTarget
          if (next instanceof Node && (event.currentTarget as HTMLElement).contains(next)) return
          if (dropFolder() === key) setDropFolder(undefined)
        },
        onDrop: (event: DragEvent) => {
          if (!accepts()) return
          event.preventDefault()
          event.stopPropagation()
          const dragged = draggedFolder()!
          endFolderDrag()
          setFolderGroups(addToGroup(folderGroups(), id, [dragged]))
        },
      }
    }
    // The list takes a grouped folder dropped outside its own group: onto another group's tag or rail it moves there,
    // anywhere else it leaves its group.
    const listDragHandlers = {
      onDragOver: (event: DragEvent) => {
        const dragged = draggedFolder()
        if (!dragged || !groupFor(dragged)) return
        event.preventDefault()
        setDropFolder(undefined)
      },
      onDrop: (event: DragEvent) => {
        const dragged = draggedFolder()
        endFolderDrag()
        const group = dragged ? groupFor(dragged) : undefined
        if (!dragged || !group) return
        event.preventDefault()
        const inside = event.target instanceof Element && event.target.closest<HTMLElement>(".wts-group")
        const target = inside ? inside.dataset.group : undefined
        if (target === group.id) return
        setFolderGroups(
          target ? addToGroup(folderGroups(), target, [dragged]) : withoutMembers(folderGroups(), [dragged]),
        )
      },
    }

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

    // Alphabetical by folder name, or most recent session activity first (folders without sessions last, alphabetical).
    const flatOf = (list: ProjectGroup[] | undefined) => {
      const recent = stores.folderOrder.value.by === "recent"
      return (list ?? [])
        .flatMap((project) =>
          project.worktrees.map((worktree) => ({ key: `${project.id}\n${worktree.directory}`, project, worktree })),
        )
        .sort(
          (a, b) =>
            (recent ? b.worktree.updated - a.worktree.updated : 0) ||
            FOLDER_NAMES.compare(basename(a.worktree.directory), basename(b.worktree.directory)) ||
            a.worktree.directory.localeCompare(b.worktree.directory),
        )
    }

    // Folder groups first, newest group on top, each with its listed members in folder order; then the other folders.
    // Entries are worktree keys, or GROUP_KEY_PREFIX and a group id.
    const folderEntriesOf = (items: ReturnType<typeof flatOf>) => {
      const byGroup = new Map<string, string[]>()
      const loose: string[] = []
      for (const item of items) {
        const group = groupFor(item.worktree.directory)
        if (!group) loose.push(item.key)
        else byGroup.set(group.id, [...(byGroup.get(group.id) ?? []), item.key])
      }
      const shown = [...folderGroups()].filter((group) => byGroup.has(group.id)).sort((a, b) => b.created - a.created)
      return {
        keys: [...shown.map((group) => GROUP_KEY_PREFIX + group.id), ...loose],
        members: byGroup,
      }
    }

    // Projects in the order the sidebar first lists one of their folders.
    const sidebarProjects = () => {
      const { keys, members } = folderEntriesOf(flatOf(groupsFor("")))
      const byId = new Map(projects().map((project) => [project.id, project]))
      const ids = keys
        .flatMap((key) =>
          key.startsWith(GROUP_KEY_PREFIX) ? (members.get(key.slice(GROUP_KEY_PREFIX.length)) ?? []) : [key],
        )
        .map((key) => key.slice(0, key.indexOf("\n")))
      return [...new Set(ids)].flatMap((id) => byId.get(id) ?? [])
    }

    // The left sidebar and the pop-up each keep their own search; components read theirs from SearchContext.
    // Lists expose stable string keys alongside lookup maps so reloads update rows in place without remounting DOM.
    // `narrow` is the sidebar filter: which sessions and folders to keep (see Narrow).
    const makeSearch = (
      query: () => string,
      set: (value: string) => void,
      sidebar: boolean,
      narrow?: () => Narrow | undefined,
    ) => {
      const needle = createMemo(() => query().trim().toLowerCase())
      const [messages, setMessages] = createSignal(false)
      const groups = createMemo(() => groupsFor(needle(), narrow?.()))
      const keep = () => narrow?.()?.session
      const flatWorktrees = createMemo(() => flatOf(groups()))
      const folderEntries = createMemo(() => folderEntriesOf(flatWorktrees()))
      const recentSessions = createMemo(() =>
        (groups() ?? [])
          .flatMap((project) => project.worktrees.flatMap((worktree) => worktree.sessions))
          .filter((session) => !pinnedGlobally(session.id))
          .sort((a, b) => b.updated - a.updated),
      )
      const globalPins = createMemo(() => {
        const only = keep()
        return only ? pinsFor(needle()).filter(only) : pinsFor(needle())
      })
      return {
        sidebar,
        query,
        set,
        /** The search box looks through what was said in sessions instead of their titles. */
        messages,
        setMessages,
        /** A strip group narrows the sessions, so collapsed folders open to show its matches. */
        narrowed: () => !!narrow?.()?.focus,
        /** A search or a session state filter narrows the list, so folders list every match instead of a first few. */
        filtering: () => !!needle() || !!narrow?.()?.all,
        groups,
        projectIds: createMemo(() => (groups() ?? []).map((project) => project.id)),
        projectById: createMemo(() => new Map((groups() ?? []).map((project) => [project.id, project]))),
        flatWorktreeKeys: createMemo(() => flatWorktrees().map((item) => item.key)),
        flatWorktreeByKey: createMemo(() => new Map(flatWorktrees().map((item) => [item.key, item]))),
        folderEntryKeys: createMemo(() => folderEntries().keys),
        groupMemberKeys: (id: string) => folderEntries().members.get(id) ?? [],
        recentSessionIds: createMemo(() => recentSessions().map((session) => session.id)),
        globalPinIds: createMemo(() => globalPins().map((session) => session.id)),
      }
    }
    const sidebarSearch = makeSearch(query, setQuery, true)
    // Opening a session from the sidebar's search clears it, at once or after a delay, as Settings › Loom chooses.
    let searchClearTimer: ReturnType<typeof setTimeout> | undefined
    const cancelSearchClear = () => {
      clearTimeout(searchClearTimer)
      searchClearTimer = undefined
    }
    const sidebarSearchFocused = () => !!document.activeElement?.closest(".wts-left .wts-search")
    const scheduleSearchClear = (delay: number) => {
      cancelSearchClear()
      searchClearTimer = setTimeout(() => {
        // Still working in the search box: wait another round.
        if (sidebarSearchFocused()) return scheduleSearchClear(delay)
        searchClearTimer = undefined
        sidebarSearch.set("")
      }, delay)
    }
    const rememberSidebarSearch = (text: string) => {
      const queries = stores.sidebarSearchHistory.value.queries
      if (queries[0] === text) return
      stores.sidebarSearchHistory.set({
        queries: [text, ...queries.filter((item) => item !== text)].slice(0, SEARCH_HISTORY_LIMIT),
      })
    }
    // `keep` (⇧ held) leaves the search in place whatever Clear sidebar search says, including a clear already pending.
    const openedFromSidebarSearch = (keep: boolean) => {
      const text = query().trim()
      if (!text) return
      rememberSidebarSearch(text)
      if (keep) return cancelSearchClear()
      const after = stores.sidebarSearchClear.value.after
      const delay = SEARCH_CLEAR_DELAY_MS[after]
      if (after === "open") sidebarSearch.set("")
      else if (delay) scheduleSearchClear(delay)
    }
    // A new search, or clearing it by hand, starts over: the timer runs again from the next session opened.
    createEffect(on(query, cancelSearchClear, { defer: true }))
    onCleanup(cancelSearchClear)
    const SearchContext = createContext(sidebarSearch)

    // A list's empty, loading or error message with the actions that get past it; centered in the pop-up.
    const EmptyState = (props: { children: JSX.Element; actions?: JSX.Element }) => (
      <div class="wts-status wts-empty" role="status">
        <span class="wts-empty-message">{props.children}</span>
        <span class="wts-empty-actions">{props.actions}</span>
      </div>
    )
    // The sidebar's activity strip: what the pop-up's Active tab knows, in one line under the search box, plus the
    // folders' open PRs. Clicking a group shows just those sessions until it's clicked again.
    type StripKind = "waiting" | "running" | "unread"
    // The sidebar filter. Which session states show is reset each run (states change constantly); the folder options
    // are saved. Clicking a strip group shows just that state.
    type ShowKind = StripKind | "other"
    const SHOW_KINDS = ["waiting", "running", "unread", "other"] as const
    const ALL_SHOWN: Record<ShowKind, boolean> = { waiting: true, running: true, unread: true, other: true }
    const [sessionShow, setSessionShow] = createSignal<Record<ShowKind, boolean>>(ALL_SHOWN)
    const sessionFilterOn = () => SHOW_KINDS.some((kind) => !sessionShow()[kind])
    const hideIdle = () => stores.idleSessions.value.hide
    const pinnedSession = (session: SessionRow) => pinnedLocally(session.id) || pinnedGlobally(session.id)
    const idleAfterDays = () => stores.idleAfter.value.days
    // Idle: not open, nothing waiting, running or unread, not pinned, and inactive for at least the chosen time.
    const idleSession = (session: SessionRow) =>
      session.id !== activeID() &&
      !stripKindOf(session) &&
      !pinnedSession(session) &&
      (idleAfterDays() === 0 || session.updated < Date.now() - idleAfterDays() * DAY_MS)
    // Folders with a session listed under them. Globally pinned sessions sit in the Pinned section instead, and
    // while idle sessions are hidden, those don't count either.
    const foldersWithSessions = createMemo(
      () =>
        new Set(
          (sessions() ?? [])
            .filter((row) => !pinnedGlobally(row.id) && (!hideIdle() || !idleSession(row)))
            .map((row) => row.directory),
        ),
    )
    // Idle: no shown sessions, uncommitted changes, commits to push or open/draft PR. Merged PRs and commits to pull
    // don't count as activity, and changes or commits to push stop counting when the filter is told to ignore them.
    const idleFolder = (directory: string) => {
      if (foldersWithSessions().has(directory)) return false
      const git = gitStates()[directory]
      const ignore = stores.idleFolderIgnore.value
      if ((git?.changes && !ignore.changes) || (git?.ahead && !ignore.ahead)) return false
      const pr = branchPr(directory)
      return !pr || pr.state === "merged"
    }
    const hideIdleFolders = () => stores.idleFolders.value.hide
    const idleFoldersHint = () => {
      const { changes, ahead } = stores.idleFolderIgnore.value
      if (changes && ahead) return ctx.t("filter.idleFoldersHint.ignoreBoth")
      if (changes) return ctx.t("filter.idleFoldersHint.ignoreChanges")
      if (ahead) return ctx.t("filter.idleFoldersHint.ignoreAhead")
      return ctx.t("filter.idleFoldersHint")
    }
    const sidebarFiltered = () => sessionFilterOn() || hideIdle() || hideIdleFolders()
    // The strip group the filter currently equals, when it shows exactly one of its states.
    const stripFilter = (): StripKind | undefined => {
      const shown = SHOW_KINDS.filter((kind) => sessionShow()[kind])
      return shown.length === 1 && shown[0] !== "other" ? shown[0] : undefined
    }
    const setStripFilter = (kind?: StripKind) =>
      setSessionShow(kind ? { waiting: false, running: false, unread: false, other: false, [kind]: true } : ALL_SHOWN)
    const resetSidebarFilter = () => {
      setSessionShow(ALL_SHOWN)
      stores.idleSessions.set({ hide: false })
      stores.idleFolders.set({ hide: false })
      stores.idleFolderIgnore.set({ changes: false, ahead: false })
    }
    // OpenCode closes a session's tab only when its own UI archives the session, and never closes tabs of sessions left
    // behind, so the strip keeps every session ever opened, and each one slows startup. Loom closes archived ones once
    // they're off screen and keeps the rest to OPEN_SESSION_LIMIT; the sidebar still lists every unarchived session.
    const [archivedIds, setArchivedIds] = createSignal<ReadonlySet<string>>(new Set())
    const markArchived = (id: string, archived: boolean) =>
      setArchivedIds((ids) => {
        if (ids.has(id) === archived) return ids
        const next = new Set(ids)
        if (archived) next.add(id)
        else next.delete(id)
        return next
      })
    createKeyed(
      () => server()?.data,
      (data) => {
        onCleanup(data.on("session.archived", (event) => markArchived(event.data.sessionID, true)))
        onCleanup(data.on("session.unarchived", (event) => markArchived(event.data.sessionID, false)))
      },
    )
    const sessionTabs = createMemo(() =>
      ctx.tabs
        .list()
        .flatMap((tab) =>
          tab.session?.server.id === SERVER && !tab.session.pending
            ? [{ key: tab.key, id: tab.session.id, active: tab.active, ref: tab.session }]
            : [],
        ),
    )
    // A tab whose session isn't listed (another folder, or older than the list reaches) is asked about once, to learn
    // whether it was archived and, if not, how recent it is. A failed lookup is asked again after UNLISTED_RETRY_MS.
    const UNLISTED_RETRY_MS = 60_000
    const tabsAsked = new Set<string>()
    const [unlistedUpdated, setUnlistedUpdated] = createSignal<ReadonlyMap<string, number>>(new Map())
    let askingTabs = false
    const askUnlistedTabs = async () => {
      if (askingTabs) return
      askingTabs = true
      try {
        while (!disposed) {
          const ref = server()
          const listed = sessionsById()
          const tab = sessionTabs().find((item) => !listed.has(item.id) && !tabsAsked.has(item.id))
          if (!ref || !tab) return
          tabsAsked.add(tab.id)
          const info = await ref.client.session.get({ sessionID: tab.id }).catch(() => undefined)
          if (!info) {
            setTimeout(() => {
              tabsAsked.delete(tab.id)
              void askUnlistedTabs()
            }, UNLISTED_RETRY_MS)
            continue
          }
          if (info.time.archived) markArchived(tab.id, true)
          else setUnlistedUpdated((map) => new Map(map).set(tab.id, info.time.updated))
        }
      } finally {
        askingTabs = false
      }
    }
    // When each session was last on screen, so one just read ranks as recent without new activity.
    const viewedAt = savedMemory<{ at: number }>(stores.viewedAt)
    let onScreen: string | undefined
    createEffect(() => {
      const id = activeID()
      const now = Date.now()
      if (onScreen) viewedAt.set(onScreen, { at: now })
      if (id) viewedAt.set(id, { at: now })
      onScreen = id
    })
    // Hiding the window saves at once, with the session on screen counted as viewed until then. Closing it can't: the
    // app closes storage before a plugin's page-hide listener runs.
    const onHidden = () => {
      if (document.visibilityState !== "hidden") return
      if (onScreen) viewedAt.set(onScreen, { at: Date.now() })
      for (const memory of [viewedAt, prViews, queueViews, scrollEntries]) memory.flush()
    }
    document.addEventListener("visibilitychange", onHidden)
    onCleanup(() => document.removeEventListener("visibilitychange", onHidden))
    // A tab opened after startup counts as just viewed, so one opened in the background isn't closed at once for its old
    // activity. Declared before the limit below so the mark is there when it runs.
    let knownTabs: ReadonlySet<string> | undefined
    createEffect(() => {
      const ids = sessionTabs().map((tab) => tab.id)
      const now = Date.now()
      if (knownTabs) for (const id of ids) if (!knownTabs.has(id)) viewedAt.set(id, { at: now })
      if (knownTabs || ids.length > 0) knownTabs = new Set(ids)
    })
    // OpenCode finds a closed tab's place in the strip at once but removes it a moment later, so a second close before
    // the first lands removes the wrong tab. Tabs close one at a time, each after the previous one has left the list.
    let closingKey: string | undefined
    createEffect(() => {
      // Until the route settles no tab is on screen, and the one about to be restored must stay.
      if (!sessionsLive() || !ctx.tabs.list().some((tab) => tab.active)) return
      if (closingKey && sessionTabs().some((tab) => tab.key === closingKey)) return
      const archived = archivedIds()
      const rows = sessionsById()
      const unlisted = unlistedUpdated()
      // An unlisted tab counts once its session has been asked about; until then it is neither kept nor closed.
      const open = sessionTabs().flatMap((tab) => {
        if (archived.has(tab.id)) return []
        const row = rows.get(tab.id)
        // Unread sessions aren't kept: closing a tab leaves the session unread, and one that just finished ranks as recent.
        // Nor are ones with an unsent message: a session just left ranks as recent, and an old draft isn't worth a tab.
        const kept = tab.active || needsAttention(tab.id) || running(tab.id)
        if (row) return [{ tab, updated: row.updated, kept, pinned: pinnedSession(row) }]
        const updated = unlisted.get(tab.id)
        return updated === undefined ? [] : [{ tab, updated, kept, pinned: false }]
      })
      const kept = open.filter((item) => item.kept).length
      const recent = (item: (typeof open)[number]) => Math.max(item.updated, viewedAt.get(item.tab.id)?.at ?? 0)
      const pinnedSince = Date.now() - PINNED_PRIORITY_DAYS * DAY_MS
      // Only the user's own visits keep a pinned session's priority, not an agent's activity in it.
      const rank = (item: (typeof open)[number]) =>
        item.pinned && (viewedAt.get(item.tab.id)?.at ?? 0) >= pinnedSince ? 1 : 0
      const overflow = open
        .filter((item) => !item.kept)
        .sort((a, b) => rank(b) - rank(a) || recent(b) - recent(a))
        .slice(Math.max(0, OPEN_SESSION_LIMIT - kept))
        .map(({ tab }) => tab)
      const next = [...sessionTabs().filter((tab) => !tab.active && archived.has(tab.id)), ...overflow][0]
      closingKey = next?.key
      untrack(() => {
        if (next) ctx.tabs.close(next.key)
        void askUnlistedTabs()
      })
    })

    // OpenCode forgets a session's side tabs soon after its tab closes, however it closes, so loom keeps a copy of its
    // own for each open session and saves it when the tab goes, to put them back when the session's tab opens again.
    type SidePanels = { ids: readonly string[]; selected?: string }
    const sidePanelsOf = (session: SessionRef): SidePanels => {
      const ids = ctx.layout.stored(session)
      const selected = ids.find((id) => ctx.layout.state(`${ctx.id}:${id}`, session) === "visible")
      return selected ? { ids, selected } : { ids }
    }
    const sidePanels = new Map<string, SidePanels>()
    // A closing tab loses its side region a moment before it leaves the list, which reads as nothing on screen; that
    // change waits to see whether the tab is still open.
    const SIDE_CLOSE_SETTLE_MS = 500
    createEffect(() => {
      const current = new Map(sessionTabs().map((tab) => [tab.id, { ref: tab.ref, panels: sidePanelsOf(tab.ref) }]))
      untrack(() => {
        for (const [id, { ref, panels }] of current) {
          const before = sidePanels.get(id)
          if (!before?.selected || panels.selected || !panels.ids.includes(before.selected)) {
            sidePanels.set(id, panels)
            continue
          }
          setTimeout(() => {
            if (sessionTabs().some((tab) => tab.id === id)) sidePanels.set(id, sidePanelsOf(ref))
          }, SIDE_CLOSE_SETTLE_MS)
        }
        const gone = [...sidePanels].filter(([id]) => !current.has(id))
        if (gone.length === 0) return
        for (const [id] of gone) sidePanels.delete(id)
        const saved = gone.filter(([, panels]) => panels.ids.length > 0)
        if (saved.length === 0) return
        stores.closedPanels.update((draft) => {
          const ids = new Set(saved.map(([id]) => id))
          draft.list = draft.list.filter((item) => !ids.has(item.session))
          for (const [session, panels] of saved) draft.list.push({ session, ...panels, ids: [...panels.ids] })
          if (draft.list.length > MAX_SESSIONS) draft.list.splice(0, draft.list.length - MAX_SESSIONS)
          return undefined
        })
      })
    })
    createEffect(() => {
      if (!ctx.layout.ready()) return
      const open = new Map(sessionTabs().map((tab) => [tab.id, tab.ref]))
      const due = stores.closedPanels.value.list.filter((item) => open.has(item.session))
      if (due.length === 0) return
      untrack(() => {
        for (const item of due) {
          const session = open.get(item.session)
          if (!session) continue
          for (const id of item.ids) ctx.layout.open(`${ctx.id}:${id}`, session, { tab: "append" })
          if (item.selected) ctx.layout.open(`${ctx.id}:${item.selected}`, session, { tab: "select", background: true })
        }
        stores.closedPanels.update((draft) => {
          draft.list = draft.list.filter((item) => !open.has(item.session))
          return undefined
        })
      })
    })

    const stripSessions = (kind: StripKind) => allActiveSessions().filter((session) => stripKindOf(session) === kind)
    // One entry per open or draft PR, at the first folder that has its branch checked out.
    const stripPrs = createMemo(() => {
      const seen = new Set<string>()
      const list: { directory: string; pr: BranchPullRequest }[] = []
      for (const directory of gitDirectories()) {
        const pr = branchPr(directory)
        if (!pr || pr.state === "merged" || seen.has(`${pr.repo}#${pr.number}`)) continue
        seen.add(`${pr.repo}#${pr.number}`)
        list.push({ directory, pr })
      }
      return list
    })
    createEffect(() => {
      const kind = stripFilter()
      if (kind && stripSessions(kind).length === 0) setStripFilter(undefined)
    })

    // Spinners start at different moments; anchoring each animation to the timeline origin keeps them turning in step
    // at any duration, including the reduced-motion one. The animation only exists once the element is attached.
    const syncSpin = (element: HTMLElement) => {
      requestAnimationFrame(() => {
        for (const animation of element.getAnimations()) animation.startTime = 0
      })
    }
    // Groups this small show a mark per session, each opening it; larger groups fold into one mark and a count that
    // narrows the list.
    const STRIP_SEPARATE_MAX = 3
    const STRIP_LABELS = { waiting: "strip.waiting", running: "strip.running", unread: "strip.unread" } as const
    const StripMark = (props: { kind: StripKind }) => (
      <Switch>
        <Match when={props.kind === "waiting"}>
          <ui.Icon name="circle-exclamation" size="small" class="wts-strip-wait" />
        </Match>
        <Match when={props.kind === "running"}>
          <span class="wts-spinner" ref={syncSpin} />
        </Match>
        <Match when={props.kind === "unread"}>
          <span class="wts-dot wts-dot-unread" />
        </Match>
      </Switch>
    )
    // Estimated widths (px) for fitting the line: a mark plus its gap, and a group's padding.
    const STRIP_MARK = { waiting: 15, running: 13, unread: 10, pr: 16 } as const
    const stripGroupWidth = (kind: keyof typeof STRIP_MARK, count: number, folded: boolean) =>
      count === 0 ? 0 : (folded ? STRIP_MARK[kind] + 4 + String(count).length * 7 : count * STRIP_MARK[kind]) + 12

    const ActivityStrip = () => {
      const [width, setWidth] = createSignal(0)
      const bind = (element: HTMLDivElement) => {
        const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
        observer.observe(element)
        onCleanup(() => observer.disconnect())
      }
      const counts = createMemo(() => ({
        waiting: stripSessions("waiting").length,
        running: stripSessions("running").length,
        unread: stripSessions("unread").length,
        pr: stripPrs().length,
      }))
      // Session groups past STRIP_SEPARATE_MAX always fold. The rest fold by importance until the line fits: running
      // first (no action needed), then unread, then PRs. Waiting sessions keep a mark each unless the Counts style
      // folds every group.
      const folded = createMemo(() => {
        const n = counts()
        const set = new Set<keyof typeof STRIP_MARK>(
          (["waiting", "running", "unread"] as const).filter((kind) => n[kind] > STRIP_SEPARATE_MAX),
        )
        const total = () =>
          (["waiting", "running", "unread", "pr"] as const).reduce(
            (sum, kind) => sum + stripGroupWidth(kind, n[kind], set.has(kind)),
            0,
          )
        for (const kind of ["running", "unread", "pr"] as const) {
          if (total() <= width() || width() === 0) break
          if (n[kind] > 1) set.add(kind)
        }
        if (stores.stripStyle.value.by === "counts") {
          for (const kind of ["waiting", "running", "unread", "pr"] as const) set.add(kind)
        }
        return set
      })
      const worstPr = () =>
        (["attention", "unresolved", "running", "waiting", "ready"] as const).find((state) =>
          stripPrs().some((item) => prReadiness(item.pr) === state),
        )
      const visible = () => counts().waiting + counts().running + counts().unread + counts().pr > 0
      return (
        <Show when={visible()}>
          <div class="wts-strip" ref={bind}>
            <For each={["waiting", "running", "unread"] as const}>
              {(kind) => (
                <Show when={counts()[kind] > 0}>
                  {/* A few sessions get a mark each that opens it; more fold into one group that narrows the list. */}
                  <Show
                    when={!folded().has(kind)}
                    fallback={
                      <ui.Tooltip
                        placement="bottom"
                        value={
                          <div class="wts-strip-tip">
                            <b>{ctx.plural(STRIP_LABELS[kind], counts()[kind])}</b>
                            <For each={stripSessions(kind).slice(0, 8)}>
                              {(session) => (
                                <span>
                                  {session.title || ctx.t("untitled")}
                                  <span class="wts-strip-tip-folder"> · {basename(session.directory)}</span>
                                </span>
                              )}
                            </For>
                          </div>
                        }
                      >
                        <button
                          type="button"
                          class="wts-strip-group"
                          aria-pressed={stripFilter() === kind}
                          aria-label={ctx.plural(STRIP_LABELS[kind], counts()[kind])}
                          onClick={() => {
                            // With just one session there's nothing to narrow down; open it directly.
                            const list = stripSessions(kind)
                            if (list.length === 1) {
                              setStripFilter(undefined)
                              return openSession(list[0].id)
                            }
                            setStripFilter(stripFilter() === kind ? undefined : kind)
                          }}
                        >
                          <StripMark kind={kind} />
                          <span class="wts-strip-count">{counts()[kind]}</span>
                        </button>
                      </ui.Tooltip>
                    }
                  >
                    <span class="wts-strip-singles">
                      <For each={stripSessions(kind)}>
                        {(session) => (
                          <ui.Tooltip
                            placement="bottom"
                            value={
                              <div class="wts-strip-tip">
                                <b>{session.title || ctx.t("untitled")}</b>
                                <span class="wts-strip-tip-folder">
                                  {basename(session.directory)} · {ctx.plural(STRIP_LABELS[kind], 1)}
                                </span>
                              </div>
                            }
                          >
                            <button
                              type="button"
                              class="wts-strip-group"
                              aria-label={`${session.title || ctx.t("untitled")} · ${ctx.plural(STRIP_LABELS[kind], 1)}`}
                              onClick={() => {
                                setStripFilter(undefined)
                                openSession(session.id)
                              }}
                            >
                              <StripMark kind={kind} />
                            </button>
                          </ui.Tooltip>
                        )}
                      </For>
                    </span>
                  </Show>
                </Show>
              )}
            </For>
            <Show when={counts().pr > 0}>
              <Show
                when={!folded().has("pr")}
                fallback={
                  <ui.Tooltip
                    placement="bottom"
                    value={
                      <div class="wts-strip-tip">
                        <For each={stripPrs()}>
                          {(item) => (
                            <span>
                              {item.pr.repo.split("/").pop()} #{item.pr.number} {item.pr.title}
                            </span>
                          )}
                        </For>
                      </div>
                    }
                  >
                    <span class="wts-strip-group wts-strip-prs">
                      <span class="wts-pr-mark">
                        <ui.Icon name={ctx.icons.pr} size="small" class="wts-git-icon wts-strip-pr-icon" />
                        <Show when={worstPr()}>
                          {(state) => <span class="wts-pr-dot" data-readiness={state()} aria-hidden="true" />}
                        </Show>
                      </span>
                      <span class="wts-strip-count">{counts().pr}</span>
                    </span>
                  </ui.Tooltip>
                }
              >
                <span class="wts-strip-prs">
                  <For each={stripPrs()}>
                    {(item) => <BranchPrIcon directory={item.directory} placement="bottom" showRepo />}
                  </For>
                </span>
              </Show>
            </Show>
          </div>
        </Show>
      )
    }

    // The funnel at the right of the sidebar's search, styled like the Changes file filter.
    // Matches .wts-filter-menu's width in tree.css; used to keep the portaled menu inside the window.
    const FILTER_MENU_WIDTH = 224
    const SidebarFilter = () => {
      const [open, setOpen] = createSignal(false)
      // The menu is portaled to the body with fixed coordinates, so the narrow sidebar can't clip it.
      const [place, setPlace] = createSignal({ left: 0, top: 0, maxHeight: 0, shield: 0 })
      let root: HTMLDivElement | undefined
      let menu: HTMLDivElement | undefined
      const toggle = () => {
        if (!open() && root) {
          const rect = root.getBoundingClientRect()
          const width = FILTER_MENU_WIDTH
          const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
          setPlace({
            left,
            top: rect.bottom + 4,
            maxHeight: Math.max(160, window.innerHeight - rect.bottom - 12),
            shield: Math.max(0, rect.top - 4),
          })
        }
        setOpen(!open())
      }
      const onPointer = (event: PointerEvent) => {
        if (!open() || !(event.target instanceof Node)) return
        if (!root?.contains(event.target) && !menu?.contains(event.target)) setOpen(false)
      }
      const onResize = () => setOpen(false)
      window.addEventListener("resize", onResize)
      onCleanup(() => window.removeEventListener("resize", onResize))
      const onKey = (event: KeyboardEvent) => {
        if (open() && event.key === "Escape") setOpen(false)
      }
      document.addEventListener("pointerdown", onPointer, true)
      document.addEventListener("keydown", onKey, true)
      onCleanup(() => {
        document.removeEventListener("pointerdown", onPointer, true)
        document.removeEventListener("keydown", onKey, true)
      })
      // How many sessions or folders each option is about, computed only while the menu is open.
      const counts = createMemo(() => {
        if (!open()) return undefined
        const rows = sessions() ?? []
        const idle = rows.filter(idleSession).length
        const folders = flatOf(groupsFor("")).map((item) => item.worktree)
        return { idle, idleFolders: folders.filter((item) => idleFolder(item.directory)).length }
      })
      const Row = (props: { label: string; count?: number; checked: boolean; onToggle: () => void }) => (
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={props.checked}
          class="wcp-filter-row"
          onClick={props.onToggle}
        >
          <span class="wcp-filter-label">{props.label}</span>
          <Show when={(props.count ?? 0) > 0}>
            <span class="wcp-filter-count">{props.count}</span>
          </Show>
          <span class="wcp-check" data-checked={props.checked ? "" : undefined} aria-hidden="true" />
        </button>
      )
      const Head = (props: { label: string; reset?: boolean }) => (
        <div class="wcp-filter-head">
          <span>{props.label}</span>
          <Show when={props.reset && sidebarFiltered()}>
            <button type="button" class="wcp-filter-reset" onClick={resetSidebarFilter}>
              {ctx.t("filter.reset")}
            </button>
          </Show>
        </div>
      )
      return (
        <div class="wcp-filter wts-filter" ref={root}>
          <ui.Tooltip value={ctx.t("filter.title")}>
            <span class="wcp-filter-trigger" data-active={sidebarFiltered() ? "" : undefined}>
              <ui.IconButton
                icon={ctx.icons.filter}
                variant="ghost-muted"
                pressed={open()}
                label={ctx.t("filter.title")}
                onClick={toggle}
              />
            </span>
          </ui.Tooltip>
          <Show when={open()}>
            <Portal>
              {/* Presses on the window's drag region (the title bar above the search) never reach the page, so the
                  outside-press check can't see them; this no-drag strip over it lets them through. */}
              <div class="wts-filter-shield" style={{ height: `${place().shield}px` }} />
              <div
                ref={menu}
                class="wcp-filter-menu wts-filter-menu"
                role="menu"
                aria-label={ctx.t("filter.title")}
                style={{
                  left: `${place().left}px`,
                  top: `${place().top}px`,
                  "max-height": `${Math.min(560, place().maxHeight)}px`,
                }}
              >
                <Head label={ctx.t("filter.head")} reset />
                <Row
                  label={ctx.t("filter.hideIdle")}
                  count={counts()?.idle}
                  checked={hideIdle()}
                  onToggle={() => stores.idleSessions.set({ hide: !hideIdle() })}
                />
                <div class="wts-filter-sub">{ctx.t("filter.idleSessionsHint")}</div>
                <div class="wts-filter-age" role="radiogroup" aria-label={ctx.t("filter.idleAfter")}>
                  <For each={IDLE_AFTER_DAYS}>
                    {(days) => (
                      <ui.Tooltip value={ctx.t(`filter.idleAfterHint.${days}`)}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={idleAfterDays() === days}
                          class="wts-filter-age-chip"
                          onClick={() => {
                            stores.idleAfter.set({ days })
                            stores.idleSessions.set({ hide: true })
                          }}
                        >
                          {ctx.t(`filter.idleAfter.${days}`)}
                        </button>
                      </ui.Tooltip>
                    )}
                  </For>
                </div>
                <div class="wts-filter-sep" />
                <Row
                  label={ctx.t("filter.hideIdleFolders")}
                  count={counts()?.idleFolders}
                  checked={hideIdleFolders()}
                  onToggle={() => stores.idleFolders.set({ hide: !hideIdleFolders() })}
                />
                <div class="wts-filter-sub">{idleFoldersHint()}</div>
                <Row
                  label={ctx.t("filter.ignoreChanges")}
                  checked={stores.idleFolderIgnore.value.changes}
                  onToggle={() => {
                    const on = !stores.idleFolderIgnore.value.changes
                    stores.idleFolderIgnore.update((draft) => {
                      draft.changes = on
                      return undefined
                    })
                    if (on) stores.idleFolders.set({ hide: true })
                  }}
                />
                <Row
                  label={ctx.t("filter.ignoreAhead")}
                  checked={stores.idleFolderIgnore.value.ahead}
                  onToggle={() => {
                    const on = !stores.idleFolderIgnore.value.ahead
                    stores.idleFolderIgnore.update((draft) => {
                      draft.ahead = on
                      return undefined
                    })
                    if (on) stores.idleFolders.set({ hide: true })
                  }}
                />
              </div>
            </Portal>
          </Show>
        </div>
      )
    }

    // The sidebar's own search with the filter applied, so the list keeps its usual folders and rows. Typing a search
    // reaches idle sessions and folders too, so old work stays findable; the session state filter still applies.
    const stripSearch = makeSearch(query, setQuery, true, (): Narrow | undefined => {
      const searching = !!query().trim()
      const idleSessionsHidden = hideIdle() && !searching
      const idleFoldersHidden = hideIdleFolders() && !searching
      if (!sessionFilterOn() && !idleSessionsHidden && !idleFoldersHidden) return undefined
      const shown = sessionShow()
      return {
        ...(sessionFilterOn() || idleSessionsHidden
          ? {
              session: (session: SessionRow) =>
                shown[stripKindOf(session) ?? "other"] && (!idleSessionsHidden || !idleSession(session)),
              focus: sessionFilterOn(),
              all: sessionFilterOn(),
            }
          : {}),
        ...(idleFoldersHidden ? { folder: (directory: string) => !idleFolder(directory) } : {}),
      }
    })
    // One short line for the bar above a narrowed list: names whichever is fewer, the shown or the hidden states.
    const filterSummary = () => {
      const only = stripFilter()
      if (only) return ctx.plural(STRIP_LABELS[only], stripSessions(only).length)
      const label = (kinds: readonly ShowKind[]) => kinds.map((kind) => ctx.t(`filter.${kind}`)).join(", ")
      const shown = SHOW_KINDS.filter((kind) => sessionShow()[kind])
      const hidden = SHOW_KINDS.filter((kind) => !sessionShow()[kind])
      if (shown.length === 0) return ctx.t("filter.none")
      return hidden.length < shown.length
        ? ctx.t("filter.hiding", { states: label(hidden) })
        : ctx.t("filter.showing", { states: label(shown) })
    }
    // The search finds nothing even before the filter narrows it, so showing all states wouldn't help.
    const searchMissed = () =>
      !!query().trim() && (sidebarSearch.groups() ?? []).length === 0 && sidebarSearch.globalPinIds().length === 0
    const StripFilteredList = (props: { flat?: boolean; onPick?: () => void }) => (
      <>
        <Show when={sessionFilterOn()}>
          <div class="wts-strip-filter">
            <span class="wts-strip-filter-text">{filterSummary()}</span>
            <button type="button" class="wts-strip-filter-clear" onClick={() => setSessionShow(ALL_SHOWN)}>
              {ctx.t("strip.showAll")}
            </button>
          </div>
        </Show>
        <Show
          when={(stripSearch.groups() ?? []).length > 0 || stripSearch.globalPinIds().length > 0}
          fallback={
            <EmptyState
              actions={
                <Show when={searchMissed()}>
                  <SearchHistory text={query().trim()} />
                </Show>
              }
            >
              {searchMissed() ? <span class="wts-empty-search">{ctx.t("empty.search")}</span> : ctx.t("filter.none")}
            </EmptyState>
          }
        >
          <SearchContext.Provider value={stripSearch}>
            <SidebarRows flat={props.flat} onPick={props.onPick} />
          </SearchContext.Provider>
        </Show>
      </>
    )

    const ClearSearch = (props: { set: (value: string) => void }) => (
      <ui.Button size="small" variant="ghost" onClick={() => props.set("")}>
        {ctx.t("dialog.clearSearch")}
      </ui.Button>
    )
    const SearchHistory = (props: { text: string }) => (
      <ui.Button size="small" variant="neutral" onClick={() => showMessageSearch(props.text)}>
        {ctx.t("empty.searchHistory")}
      </ui.Button>
    )

    // The list under the search box, from whichever search the context provides (the strip narrows it with its own).
    const SidebarRows = (props: { flat?: boolean; onPick?: () => void }) => {
      const search = useContext(SearchContext)
      const projectFolded = (projectID: string) => collapsed(projectID) && !search.narrowed()
      return (
        <>
          <PinnedSection onPick={props.onPick} />
          <Show
            when={props.flat}
            fallback={
              <For each={search.projectIds()}>
                {(projectID) => (
                  <Show when={search.projectById().get(projectID)}>
                    {(project) => (
                      <div class="wts-project">
                        <button
                          type="button"
                          class="wts-row wts-project-row"
                          onClick={() => toggleCollapsed(projectID)}
                        >
                          <ui.Icon name={projectFolded(projectID) ? "chevron-right" : "chevron-down"} size="small" />
                          <span class="wts-label">{project().name}</span>
                        </button>
                        <Show when={!projectFolded(projectID)}>
                          <For each={project().worktrees.map((worktree) => worktree.directory)}>
                            {(directory) => (
                              <WorktreeNode
                                id={`${projectID}\n${directory}`}
                                item={() => {
                                  const current = project()
                                  const worktree = current.worktrees.find((item) => item.directory === directory)
                                  return worktree ? { project: current, worktree } : undefined
                                }}
                                onPick={props.onPick}
                              />
                            )}
                          </For>
                        </Show>
                      </div>
                    )}
                  </Show>
                )}
              </For>
            }
          >
            <Show
              when={stores.layout.value.by === "sessions"}
              fallback={
                <For each={search.folderEntryKeys()}>
                  {(key) =>
                    key.startsWith(GROUP_KEY_PREFIX) ? (
                      <GroupBlock id={key.slice(GROUP_KEY_PREFIX.length)} onPick={props.onPick} />
                    ) : (
                      <WorktreeNode
                        id={key}
                        item={() => search.flatWorktreeByKey().get(key)}
                        flat
                        onPick={props.onPick}
                      />
                    )
                  }
                </For>
              }
            >
              <div class="wts-recent">
                <For each={search.recentSessionIds()}>
                  {(id) => <SessionItem id={id} context onPick={props.onPick} />}
                </For>
              </div>
            </Show>
          </Show>
        </>
      )
    }

    const isMac = ctx.desktop?.os === "macos" || (typeof navigator !== "undefined" && /Mac/i.test(navigator.platform))
    const Tree = (props: { flat?: boolean; onPick?: () => void }) => {
      const search = useContext(SearchContext)
      let scrollTimer: ReturnType<typeof setTimeout> | undefined
      onCleanup(() => clearTimeout(scrollTimer))
      // The sidebar hides the native scrollbar so row highlights can reach its right edge; this thumb floats over the
      // rows in its place. CSS shows it only in the sidebar.
      let thumb: HTMLDivElement | undefined
      const thumbGeometry = (element: HTMLElement) => {
        const overflow = element.scrollHeight - element.clientHeight
        const size = Math.max(24, (element.clientHeight * element.clientHeight) / element.scrollHeight)
        return { overflow, size, travel: element.clientHeight - size }
      }
      const syncFade = (element: HTMLElement) => {
        element.toggleAttribute("data-fade-top", element.scrollTop > 2)
        element.toggleAttribute("data-fade-bottom", element.scrollTop + element.clientHeight < element.scrollHeight - 2)
        if (!thumb) return
        const { overflow, size, travel } = thumbGeometry(element)
        thumb.toggleAttribute("data-idle", overflow <= 1)
        if (overflow <= 1) return
        thumb.style.height = `${size}px`
        thumb.style.transform = `translateY(${(element.scrollTop / overflow) * travel}px)`
      }
      let list: HTMLDivElement | undefined
      let drag: { pointer: number; y: number; scroll: number } | undefined
      const onThumbDown = (event: PointerEvent) => {
        if (!list || !thumb || event.button !== 0) return
        event.preventDefault()
        thumb.setPointerCapture(event.pointerId)
        thumb.dataset.dragging = ""
        drag = { pointer: event.pointerId, y: event.clientY, scroll: list.scrollTop }
      }
      const onThumbMove = (event: PointerEvent) => {
        if (!list || !drag || event.pointerId !== drag.pointer) return
        const { overflow, travel } = thumbGeometry(list)
        if (travel > 0) list.scrollTop = drag.scroll + ((event.clientY - drag.y) * overflow) / travel
      }
      const onThumbUp = (event: PointerEvent) => {
        if (!drag || event.pointerId !== drag.pointer) return
        drag = undefined
        if (thumb) delete thumb.dataset.dragging
      }
      // While the sidebar is searched, its first match is highlighted, ↑ and ↓ in the search box move the highlight, and
      // Enter opens the highlighted row. With no search nothing is highlighted, so the row of the open session stays
      // the only marked one. The pop-up keeps its own highlight.
      let root: HTMLDivElement | undefined
      let match: HTMLElement | undefined
      // Set once the arrow keys move the highlight, so live list updates keep it there; a new search clears it.
      let picked = false
      let matchFrame = 0
      // Which saved search ↑ and ⌥↑/⌥↓ last put in the box; editing the text drops back to the newest.
      let historyAt = -1
      // ↵ opens a row by clicking it, which loses the modifier keys, so ⇧↵ passes "keep the search" along here.
      let keepSearch = false
      const matchRows = () =>
        search.query().trim()
          ? [...(root?.querySelectorAll<HTMLElement>(".wts-list .wts-row") ?? [])].filter(
              (row) => row.offsetParent !== null && !row.matches(":disabled"),
            )
          : []
      const setMatch = (next: HTMLElement | undefined) => {
        if (next === match) return
        match?.removeAttribute("data-wts-highlight")
        match = next
        match?.setAttribute("data-wts-highlight", "")
      }
      const markFirstMatch = () => {
        if (!search.sidebar) return
        cancelAnimationFrame(matchFrame)
        matchFrame = requestAnimationFrame(() => {
          const rows = matchRows()
          if (picked && match && rows.includes(match)) return
          picked = false
          setMatch(rows.find((row) => row.matches(".wts-session-row")) ?? rows[0])
        })
      }
      createEffect(() => {
        search.query()
        search.messages()
        picked = false
        markFirstMatch()
      })
      onCleanup(() => cancelAnimationFrame(matchFrame))
      // The sidebar is too narrow for excerpts, so its toggle hands the search to the pop-up's History tab; the pop-up
      // switches its own list in place.
      const toggleMessages = () => {
        if (search.sidebar) return showMessageSearch(search.query().trim())
        search.setMessages(!search.messages())
        root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
      }
      const toggleLabel = () =>
        search.sidebar
          ? ctx.t("messages.toggleOpen")
          : search.messages()
            ? ctx.t("messages.toggleOff")
            : ctx.t("messages.toggleOn")
      const searchKeys = (event: KeyboardEvent) => {
        if (event.key === "Enter" && event.altKey && !event.isComposing && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          toggleMessages()
          return
        }
        if (!search.sidebar || event.isComposing || !(event.target instanceof HTMLInputElement)) return
        const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
        const arrow = event.key === "ArrowDown" || event.key === "ArrowUp"
        const altOnly = event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
        if (arrow && (altOnly || (plain && event.key === "ArrowUp" && !search.query()))) {
          const queries = stores.sidebarSearchHistory.value.queries
          const at = queries[historyAt] === search.query() ? historyAt : -1
          const next = event.key === "ArrowUp" ? Math.min(at + 1, queries.length - 1) : at - 1
          if (next === at || (next < 0 && at < 0)) return
          event.preventDefault()
          historyAt = next
          search.set(next < 0 ? "" : queries[next])
          const input = event.target
          requestAnimationFrame(() => input.select())
          return
        }
        if (plain && arrow) {
          const rows = matchRows()
          if (!rows.length) return
          event.preventDefault()
          const index = match ? rows.indexOf(match) : -1
          const by = event.key === "ArrowDown" ? 1 : -1
          const next = rows[index === -1 ? 0 : Math.max(0, Math.min(rows.length - 1, index + by))]
          cancelAnimationFrame(matchFrame)
          picked = true
          setMatch(next)
          next.scrollIntoView({ block: "nearest" })
          return
        }
        if (event.key !== "Enter" || !match?.isConnected) return
        event.preventDefault()
        const target =
          match instanceof HTMLButtonElement ? match : match.querySelector<HTMLElement>(".wts-worktree-toggle")
        keepSearch = event.shiftKey
        target?.click()
        keepSearch = false
      }
      const bindList = (element: HTMLDivElement) => {
        list = element
        let frame = 0
        const schedule = () => {
          markFirstMatch()
          if (frame) return
          frame = requestAnimationFrame(() => {
            frame = 0
            syncFade(element)
          })
        }
        const resize = new ResizeObserver(schedule)
        resize.observe(element)
        const mutations = new MutationObserver(schedule)
        mutations.observe(element, { childList: true, subtree: true })
        schedule()
        onCleanup(() => {
          cancelAnimationFrame(frame)
          resize.disconnect()
          mutations.disconnect()
        })
      }
      const onScroll = (event: Event) => {
        const element = event.currentTarget as HTMLElement
        syncFade(element)
        element.dataset.scrolling = ""
        clearTimeout(scrollTimer)
        scrollTimer = setTimeout(() => delete element.dataset.scrolling, 700)
      }
      return (
        <div
          class="wts"
          ref={root}
          onClick={(event) => {
            if (search.sidebar && event.target instanceof Element && event.target.closest(".wts-session-row"))
              openedFromSidebarSearch(keepSearch || event.shiftKey)
          }}
        >
          <div class="wts-search" data-wts-message-toggle onKeyDown={searchKeys}>
            <div class="wts-search-field">
              <ui.TextInput
                type="search"
                label={search.messages() ? ctx.t("messages.searchShort") : ctx.t("search.titles")}
                placeholder={search.messages() ? ctx.t("messages.searchShort") : ctx.t("search.titles")}
                value={search.query()}
                onInput={search.set}
              />
              <span class="wts-search-end">
                <ui.Tooltip placement="bottom" value={toggleLabel()} keys={[isMac ? "⌥" : "Alt", "↵"]}>
                  <ui.IconButton
                    icon={ctx.icons.textSearch}
                    size="small"
                    variant="ghost-muted"
                    label={toggleLabel()}
                    class="wts-search-mode"
                    pressed={search.sidebar ? undefined : search.messages()}
                    onClick={toggleMessages}
                  />
                </ui.Tooltip>
                <Show when={search.query()}>
                  <ui.IconButton
                    icon="close-small"
                    size="small"
                    variant="ghost-muted"
                    label={ctx.t("dialog.clearSearch")}
                    class="wts-search-clear"
                    onClick={(event) => {
                      search.set("")
                      ;(event.currentTarget as HTMLElement)
                        .closest(".wts-search-field")
                        ?.querySelector("input")
                        ?.focus()
                    }}
                  />
                </Show>
              </span>
            </div>
            <Show when={search.sidebar}>
              <SidebarFilter />
            </Show>
          </div>
          <Show
            when={
              search.sidebar &&
              stores.layout.value.by === "folders" &&
              stores.groupSuggestions.value.enabled &&
              suggestedGroups()[0]
            }
          >
            {(suggestion) => (
              <div class="wts-group-suggest" data-color={nextGroupColor(folderGroups())} role="status">
                <span class="wts-group-suggest-text">
                  {ctx.t("group.suggest", { count: suggestion().directories.length, branch: suggestion().branch })}
                </span>
                <span class="wts-group-suggest-actions">
                  <ui.Button
                    size="small"
                    variant="neutral"
                    onClick={() => openGroupDialog({ directories: suggestion().directories })}
                  >
                    {ctx.t("group.suggestGroup")}
                  </ui.Button>
                  <ui.Button size="small" variant="ghost" onClick={() => dismissGroupSuggestion(suggestion().branch)}>
                    {ctx.t("group.suggestLater")}
                  </ui.Button>
                </span>
              </div>
            )}
          </Show>
          <Show when={search.sidebar && stores.activityStrip.value.shown}>
            <ActivityStrip />
          </Show>
          <Show
            when={!search.messages()}
            fallback={
              <MessageResults
                query={search.query}
                set={search.set}
                onPick={props.onPick}
                listRef={bindList}
                onScroll={onScroll}
              />
            }
          >
            <Show
              when={search.groups()}
              fallback={
                <Show
                  when={error()}
                  fallback={
                    <EmptyState>
                      <ui.Loader size="small" /> {ctx.t("loading")}
                    </EmptyState>
                  }
                >
                  <EmptyState
                    actions={
                      <ui.Button size="small" variant="ghost" onClick={() => void load(true)}>
                        {ctx.t("retry")}
                      </ui.Button>
                    }
                  >
                    {ctx.t("failed")}
                  </EmptyState>
                </Show>
              }
            >
              {(list) => (
                <Show
                  when={list().length > 0 || (search.sidebar && sessionFilterOn())}
                  fallback={
                    <EmptyState
                      actions={
                        <Show when={search.query().trim()}>
                          {search.sidebar ? (
                            <SearchHistory text={search.query().trim()} />
                          ) : (
                            <ClearSearch set={search.set} />
                          )}
                        </Show>
                      }
                    >
                      {search.sidebar && search.query().trim() ? (
                        <span class="wts-empty-search">{ctx.t("empty.search")}</span>
                      ) : (
                        ctx.t("empty")
                      )}
                    </EmptyState>
                  }
                >
                  <div class="wts-list-frame">
                    <div class="wts-list" ref={bindList} onScroll={onScroll} {...listDragHandlers}>
                      <Show
                        when={!(search.sidebar && sidebarFiltered())}
                        fallback={<StripFilteredList flat={props.flat} onPick={props.onPick} />}
                      >
                        <SidebarRows flat={props.flat} onPick={props.onPick} />
                      </Show>
                    </div>
                    <div
                      class="wts-scroll-thumb"
                      ref={thumb}
                      data-idle=""
                      aria-hidden="true"
                      onPointerDown={onThumbDown}
                      onPointerMove={onThumbMove}
                      onPointerUp={onThumbUp}
                      onPointerCancel={onThumbUp}
                    />
                  </div>
                </Show>
              )}
            </Show>
          </Show>
        </div>
      )
    }

    // The host can dispose the stores before the tab unmounts during a plugin reload.
    const [changesActive, setChangesActive] = createSignal(!ctx.signal.aborted)
    const deactivateChanges = () => setChangesActive(false)
    ctx.signal.addEventListener("abort", deactivateChanges, { once: true })
    onCleanup(() => ctx.signal.removeEventListener("abort", deactivateChanges))

    const changesTab: PanelTab = {
      id: "changes",
      group: "changes",
      get title() {
        return ctx.t("changes.title")
      },
      closable: "compact",
    }
    const prChangesTabs = new Map<string, PanelTab>()
    const prChangesTab = (id: string, pr: PrRef) => {
      let tab = prChangesTabs.get(id)
      if (!tab) {
        tab = {
          id,
          get title() {
            return ctx.t("changes.prTitle", { number: pr.number })
          },
          closable: "compact",
        }
        prChangesTabs.set(id, tab)
      }
      return tab
    }
    const ChangesStatus = (props: { text: string; busy?: boolean; retry?: () => void }) => (
      <div class="wcp">
        <div class="wcp-empty wcp-empty-state">
          <Show when={props.busy} fallback={<span class="wcp-preview-error">{props.text}</span>}>
            <span class="wcp-loading">
              <span class="wts-spinner" aria-hidden="true" />
              {props.text}
            </span>
          </Show>
          <Show when={props.retry}>
            {(retry) => (
              <button type="button" class="wcp-empty-action" onClick={() => retry()()}>
                {ctx.t("changes.retry")}
              </button>
            )}
          </Show>
        </div>
      </div>
    )
    // A PR's Changes tab: its details from GitHub, then the folder this session reads it from, or GitHub's patches.
    // The folder is picked once per session and kept: every clone shows the same diff, so moving between them gains
    // nothing. A folder that can no longer read the PR is replaced, and a tab on GitHub's diff moves to a clone once
    // one appears, while it's off screen or when asked, so it never changes under the person reading it.
    const PrChangesTab = (props: { sessionID: string; directory: string; pr: PrRef; tabKey: string }) => {
      const hasDetails = createMemo(() => !!prDetailsOf(props.pr))
      createEffect(() => {
        if (gitRpc()) untrack(() => void refreshPrDetails(props.pr, { unlessFresh: true }))
      })
      const key = () => prSourceKey(props.sessionID, props.pr)
      const saved = createMemo(() => savedPrSource(key()))
      const visible = createMemo(() => {
        const current = ctx.sessions.current()
        return !!current && current.id === props.sessionID && ctx.layout.state(props.tabKey, current) === "visible"
      })
      // A clone found while the tab shows GitHub's diff.
      const [clone, setClone] = createSignal<{ key: string; folder: string }>()
      // Sessions the tab has checked since it opened. Nothing has been read on the first check, so a clone found then is
      // used straight away.
      const opened = new Set<string>()
      createEffect(
        on([key, hasDetails, () => !!gitRpc(), gitDirectories, visible] as const, ([sourceKey, known, connected]) => {
          const pr = untrack(() => prDetailsOf(props.pr))
          if (!known || !connected || !pr) return
          let cancelled = false
          onCleanup(() => (cancelled = true))
          const sessionDirectory = untrack(() => props.directory)
          void prSources(sessionDirectory, pr).then((found) => {
            if (cancelled || !found) return
            const current = savedPrSource(sourceKey)
            const first = !opened.has(sourceKey)
            opened.add(sourceKey)
            if (current === undefined || (current === "" && first && found[0]))
              return savePrSource(sourceKey, found[0] ?? "")
            if (current === "") return setClone(found[0] ? { key: sourceKey, folder: found[0] } : undefined)
            setClone(undefined)
            if (found.includes(current)) return
            const next = found[0] ?? ""
            savePrSource(sourceKey, next)
            ctx.toast.show({
              title: ctx.t("changes.prSourceGone", { number: pr.number, folder: basename(current) }),
              description: next
                ? ctx.t("changes.prSourceNow", { folder: basename(next) })
                : ctx.t("changes.prSourceGitHub"),
            })
          })
        }),
      )
      const offer = () => {
        const found = clone()
        return found && found.key === key() && saved() === "" ? found : undefined
      }
      const useClone = () => {
        const found = offer()
        if (found) savePrSource(found.key, found.folder)
      }
      createEffect(() => {
        if (offer() && !visible()) untrack(useClone)
      })
      const shown = createMemo(
        () => {
          const directory = saved()
          return hasDetails() && directory !== undefined ? { directory, session: props.sessionID } : undefined
        },
        undefined,
        { equals: (a, b) => a?.directory === b?.directory && a?.session === b?.session },
      )
      const error = () => prDetailsErrors()[prRefKey(props.pr).toLowerCase()]
      return (
        <Show
          when={shown()}
          keyed
          fallback={
            <Show
              when={!hasDetails() && error()}
              fallback={<ChangesStatus busy text={ctx.t("changes.previewFetching", { number: props.pr.number })} />}
            >
              {(message) => (
                <ChangesStatus
                  text={ctx.t("pr.failed", { message: message() })}
                  retry={() => void refreshPrDetails(props.pr)}
                />
              )}
            </Show>
          }
        >
          {(found) => (
            <gitChanges.View
              sessionID={found.session}
              directory={found.directory || props.directory}
              pr={props.pr}
              remote={!found.directory}
              offer={offer() && { folder: offer()!.folder, use: useClone }}
            />
          )}
        </Show>
      )
    }
    ctx.add(Panel, {
      id: "changes",
      region: "side",
      list: (input) => {
        const tabs: PanelTab[] = []
        for (const id of input.open) {
          if (id === "changes") tabs.push(changesTab)
          const pr = prOfChangesTab(id)
          if (pr) tabs.push(prChangesTab(id, pr))
        }
        return tabs
      },
      render: (props) => {
        const pr = untrack(() => prOfChangesTab(props.tab.id))
        return (
          <Show when={changesActive()}>
            {pr ? (
              <PrChangesTab
                sessionID={props.session.id}
                directory={props.session.directory}
                pr={pr}
                tabKey={`${ctx.id}:${props.tab.id}`}
              />
            ) : (
              <gitChanges.View sessionID={props.session.id} directory={props.session.directory} />
            )}
          </Show>
        )
      },
    })
    const setPrTarget = (session: string, target: { repo: string; number: number }) =>
      stores.prTabs.update((draft) => {
        const index = draft.list.findIndex((item) => item.session === session)
        if (index !== -1) draft.list.splice(index, 1)
        draft.list.push({ session, ...target })
        if (draft.list.length > PR_TABS_KEPT) draft.list.splice(0, draft.list.length - PR_TABS_KEPT)
        return undefined
      })
    const prTargetOf = (sessionID: string) => stores.prTabs.value.list.find((item) => item.session === sessionID)
    const prPanel = createPrPanel(ctx, {
      PolishField,
      prompt,
      snapshot: stateSnapshot,
      fixFailure: (report) => void fixFailure(report),
      exitFullWidth: (session) => expandedPanels.set(session, false),
      views: prViews,
      rpc: gitRpc,
      readPullRequest: (target, options) => {
        const rpc = gitRpc()
        return rpc ? readPullRequest(rpc, target, options) : Promise.reject(new Error("Not connected"))
      },
      targetOf: prTargetOf,
      branchPrOf: branchPr,
      branchOf: (directory) => branch(directory),
      checkoutBranch: (directory, name) => void checkoutBranch(directory, name),
      gitStateOf: (directory) => gitStates()[directory],
      pull: (directory) => void pull(directory),
      onStatus: (target, waiting) => {
        setBranchPrStatus(target, waiting)
        setListedPrStatus(target, waiting)
      },
      onReviewed: () => void loadPrs(),
      onReopened: () => {
        void loadBranchPrs(true)
        void loadPrs()
        if (sprint()) void loadSprint()
      },
      seenReady: () => stores.prSeen.ready(),
      seenOf: (key) => {
        const item = stores.prSeen.value.list.find((entry) => entry.key === key)
        return item ? { at: item.at, known: item.own } : undefined
      },
      setSeen: (key, seen) =>
        stores.prSeen.update((draft) => {
          const index = draft.list.findIndex((entry) => entry.key === key)
          if (index !== -1) draft.list.splice(index, 1)
          draft.list.push({ key, at: seen.at, own: [...seen.known] })
          if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
          return undefined
        }),
      convoReadOf: (key) => stores.convoRead.value.list.find((entry) => entry.key === key)?.read ?? [],
      convoReady: () => stores.convoRead.ready() && stores.convoUnread.ready() && stores.convoLatest.ready(),
      setConvoLatest: (key, at) => {
        const known = prEntries(stores.convoLatest.value.list, key)
        if (known.length === 1 && known[0]!.key === key && known[0]!.at === at) return
        stores.convoLatest.update((draft) => {
          dropPrEntries(draft.list, key)
          draft.list.push({ key, at })
          if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
          return undefined
        })
      },
      setConvoUnread: (key, count) => {
        const known = prEntries(stores.convoUnread.value.list, key)
        if (known.length === 0 ? count === 0 : known.length === 1 && known[0]!.key === key && known[0]!.count === count)
          return
        stores.convoUnread.update((draft) => {
          dropPrEntries(draft.list, key)
          if (count > 0) draft.list.push({ key, count })
          if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
          return undefined
        })
      },
      // Applied to the stored list rather than replacing it, so two panels on the same PR don't undo each other.
      changeConvoRead: (key, change) =>
        stores.convoRead.update((draft) => {
          const index = draft.list.findIndex((entry) => entry.key === key)
          const before = index === -1 ? [] : draft.list.splice(index, 1)[0]!.read
          const added = change.read ?? []
          const dropped = new Set([...(change.unread ?? []), ...added.map((entry) => entry.id)])
          const read = [...before.filter((entry) => !dropped.has(entry.id)), ...added]
            .map((entry) => ({ id: entry.id, at: entry.at }))
            .slice(-CONVO_READ_KEPT)
          if (read.length > 0) draft.list.push({ key, read })
          if (draft.list.length > PR_SEEN_KEPT) draft.list.splice(0, draft.list.length - PR_SEEN_KEPT)
          return undefined
        }),
      filesRail: {
        shown: () => stores.prFilesRail.value.shown,
        set: (shown) => stores.prFilesRail.set({ shown }),
      },
      mergeMethodOf: (repo) => stores.mergeMethods.value.list.find((item) => item.repo === repo)?.method,
      setMergeMethod: (repo, method) =>
        stores.mergeMethods.update((draft) => {
          const index = draft.list.findIndex((item) => item.repo === repo)
          if (index !== -1) draft.list.splice(index, 1)
          draft.list.push({ repo, method })
          return undefined
        }),
      updateMethodOf: (repo) => stores.updateMethods.value.list.find((item) => item.repo === repo)?.method,
      setUpdateMethod: (repo, method) =>
        stores.updateMethods.update((draft) => {
          const index = draft.list.findIndex((item) => item.repo === repo)
          if (index !== -1) draft.list.splice(index, 1)
          draft.list.push({ repo, method })
          return undefined
        }),
      openChanges: (sessionID, pr, path) => showPrChanges(sessionID, pr, path),
      refreshDetails: (pr) => prDetailsOf(pr) && savePrDetails(pr),
      openIn: openInAction,
      icons: {
        fold: ctx.icons.collapseV,
        pr: ctx.icons.pr,
        prClosed: ctx.icons.prClosed,
        prMerged: ctx.icons.prMerged,
        threads: ctx.icons.threads,
      },
    })
    // Besides the session's own PR tab ("pr"), a session can have a tab for each other PR the agent opened, keyed by
    // that PR, so a session that opened several shows them all.
    const AGENT_TAB = /^pr\/([\w.-]+)\/([\w.-]+)\/(\d+)$/
    // The repo keeps its case, since the PR panel keys read marks and seen comments by it as written.
    const agentTabId = (pr: { repo: string; number: number }) => `pr/${pr.repo}/${pr.number}`
    const agentTabOf = (id: string) => {
      const match = AGENT_TAB.exec(id)
      return match ? { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) } : undefined
    }
    const agentTabs = new Map<string, PanelTab>()
    const agentTab = (id: string, pr: { repo: string; number: number }) => {
      let tab = agentTabs.get(id)
      if (!tab) {
        tab = {
          id,
          get title() {
            return ctx.t("pr.tabTitle", { number: pr.number })
          },
          closable: "compact",
        }
        agentTabs.set(id, tab)
      }
      return tab
    }
    ctx.add(Panel, {
      id: "pr",
      region: "side",
      list: (input) => {
        const tabs: PanelTab[] = []
        for (const id of input.open) {
          if (id === "pr") {
            const pr = prTargetOf(input.session.id) ?? branchPr(input.session.directory)
            tabs.push({
              id: "pr",
              group: "pr",
              title: pr ? ctx.t("pr.tabTitle", { number: pr.number }) : ctx.t("pr.title"),
              closable: "compact",
            })
            continue
          }
          const pr = agentTabOf(id)
          if (pr) tabs.push(agentTab(id, pr))
        }
        return tabs
      },
      render: (props) => {
        const pr = untrack(() => agentTabOf(props.tab.id))
        return pr ? (
          <prPanel.View
            sessionID={props.session.id}
            directory={props.session.directory}
            pr={pr}
            tabKey={`${ctx.id}:${agentTabId(pr)}`}
          />
        ) : (
          <prPanel.View sessionID={props.session.id} directory={props.session.directory} />
        )
      },
    })
    // Pull requests the agent created or showed, by session, oldest first: from the live event or, for what a window
    // missed, from the server. Each offer is pending until a window opens it, the pill is used, or it's dropped.
    const [agentOffers, setAgentOffers] = createSignal<Record<string, AgentPr[]>>({})
    const addAgentOffers = (offers: Record<string, AgentPr[]>) =>
      setAgentOffers((known) => {
        const next = { ...known }
        for (const [sessionID, incoming] of Object.entries(offers)) {
          let list = next[sessionID] ?? []
          for (const offer of incoming) {
            const earlier = list.find((item) => isPr(item, offer))
            if (earlier && earlier.at >= offer.at) continue
            list = [...list.filter((item) => !isPr(item, offer)), offer]
          }
          next[sessionID] = list.sort((a, b) => a.at - b.at)
        }
        return next
      })
    const isHandled = (sessionID: string, at: number) =>
      stores.agentPrsHandled.value.list.some((entry) => entry.session === sessionID && entry.at === at)
    // Entries are kept as long as their offer could still be pending, so a dealt-with PR never comes back.
    const markHandled = (sessionID: string, offers: readonly AgentPr[]) => {
      if (offers.length === 0) return
      stores.agentPrsHandled.update((draft) => {
        const cutoff = Date.now() - AGENT_PR_FRESH_MS
        const kept = draft.list.filter((entry) => entry.at >= cutoff)
        draft.list.splice(0, draft.list.length, ...kept)
        for (const offer of offers) {
          if (!draft.list.some((entry) => entry.session === sessionID && entry.at === offer.at))
            draft.list.push({ session: sessionID, at: offer.at })
        }
        if (draft.list.length > AGENT_PRS_HANDLED_KEPT) draft.list.splice(0, draft.list.length - AGENT_PRS_HANDLED_KEPT)
        return undefined
      })
    }
    const pendingOffers = (sessionID: string) =>
      (agentOffers()[sessionID] ?? []).filter(
        (offer) => !isHandled(sessionID, offer.at) && Date.now() - offer.at < AGENT_PR_FRESH_MS,
      )
    // Shows the PR in a selected tab: the session's own PR tab when that tab is closed or empty, a tab of its own beside
    // it otherwise, or the tab that already has it.
    // Layout writes can land after the next read (a session not mounted yet applies them later), so tabs this window
    // just added count as open for a moment.
    const justAdded = new Map<string, number>()
    const tabOpen = (key: string, session: SessionRef) =>
      ctx.layout.state(key, session) !== "closed" || Date.now() - (justAdded.get(`${session.id}\n${key}`) ?? 0) < 5_000
    const showAgentPr = (session: SessionRef, offer: AgentPr) => {
      markHandled(
        session.id,
        pendingOffers(session.id).filter((item) => isPr(item, offer)),
      )
      showPrTab(session, offer)
    }
    // The queue keeps the branch tab free even if that branch's PR hasn't loaded yet.
    const showPrTab = (session: SessionRef, offer: PrRef, origin: "agent" | "link" | "queue" = "agent") => {
      const directory = sessionsById().get(session.id)?.directory
      const target = prTargetOf(session.id) ?? (directory ? branchPr(directory) : undefined)
      const keepOwn = origin === "link" || tabOpen(prPanel.panelKey, session)
      const ownKey = `${ctx.id}:${agentTabId(offer)}`
      // GitHub ignores case in repo names, so a tab for the PR under other casing counts as its tab.
      const storedId = ctx.layout.stored(session).find((id) => {
        const pr = agentTabOf(id)
        return !!pr && isPr(pr, offer)
      })
      const existing = storedId ? `${ctx.id}:${storedId}` : tabOpen(ownKey, session) ? ownKey : undefined
      let key = keepOwn && target && isPr(target, offer) ? prPanel.panelKey : existing
      if (!key) {
        key = origin === "queue" || (target && keepOwn) ? ownKey : prPanel.panelKey
        if (key === prPanel.panelKey) setPrTarget(session.id, { repo: offer.repo, number: offer.number })
        justAdded.set(`${session.id}\n${key}`, Date.now())
      }
      // Only an explicit request from the panel should move a narrow screen away from the conversation.
      ctx.layout.open(key, session, { tab: "select", background: origin !== "queue" })
    }
    createEffect(() => {
      const rpc = gitRpc()
      if (!rpc) return
      onCleanup(
        rpc.events.on("openPr", (event) => {
          const { sessionID, ...offer } = event.data as AgentPr & { sessionID: string }
          addAgentOffers({ [sessionID]: [offer] })
        }),
      )
    })
    // Offers made while this window was closed, connecting, or without the session's tab; asked once per session for
    // each server connection.
    let offersClient: unknown
    const offersAsked = new Set<string>()
    createEffect(() => {
      const client = server()?.client
      const rpc = gitRpc()
      if (!client || !rpc) return
      if (client !== offersClient) {
        offersClient = client
        offersAsked.clear()
      }
      const ids = ctx.sessions
        .list()
        .filter((session) => session.server.id === SERVER && !offersAsked.has(session.id))
        .map((session) => session.id)
      if (ids.length === 0) return
      for (const id of ids) offersAsked.add(id)
      void (rpc.agentPrs({ sessionIDs: ids }) as Promise<{ prs: Record<string, AgentPr[]> }>)
        .then((result) => addAgentOffers(result.prs))
        .catch(() => ids.forEach((id) => offersAsked.delete(id)))
    })
    // Sessions with a tab here act on their pending offers: a PR the agent was asked to show, or one it created in
    // "open" mode, gets a PR tab; "suggest" leaves it to the pill; "off" drops it. A session without a tab waits until
    // it gets one, which is when the user goes to it.
    createEffect(() => {
      const mode = stores.agentPrs.value.mode
      // Until the layout is mounted and the session's location is known, every tab reads as closed, which would put
      // the PR over whatever the session's PR tab shows.
      if (!ctx.layout.ready()) return
      for (const session of ctx.sessions.list()) {
        if (session.server.id !== SERVER || !session.location) continue
        const pending = pendingOffers(session.id)
        if (pending.length === 0) continue
        untrack(() => {
          for (const offer of pending) {
            if (!offer.auto || mode === "open") showAgentPr(session, offer)
          }
          if (mode === "off") markHandled(session.id, pending)
        })
      }
    })
    ctx.add(ComposerPill, {
      id: "agent-pr",
      show: (input) => {
        if (stores.agentPrs.value.mode !== "suggest") return undefined
        const sessionID = input.session.id
        const offers = pendingOffers(sessionID).filter((offer) => offer.auto)
        const last = offers[offers.length - 1]
        if (!last) return undefined
        const show = (offer: AgentPr) => {
          const session = ctx.sessions
            .list()
            .find((item) => item.id === sessionID && item.server.id === SERVER && item.location)
          if (session && ctx.layout.ready()) showAgentPr(session, offer)
        }
        const single = offers.length === 1
        return {
          label: single
            ? ctx.t("agentPr.label", { number: last.number })
            : ctx.t("agentPr.labelMany", { count: offers.length }),
          icon: ctx.icons.pr,
          title: single
            ? ctx.t("agentPr.title", { repo: last.repo, number: last.number })
            : ctx.t("agentPr.titleMany", { count: offers.length }),
          rows: [
            ...offers.map((offer) => ({
              id: `show:${offer.at}`,
              label: single ? ctx.t("agentPr.show") : ctx.t("agentPr.showOne", { number: offer.number }),
              icon: ctx.icons.pr,
              ...(single ? {} : { detail: offer.repo }),
              run: () => show(offer),
            })),
            ...(single
              ? [
                  {
                    id: "github",
                    label: ctx.t("agentPr.github"),
                    run: () => ctx.system.openExternal(`https://github.com/${last.repo}/pull/${last.number}`),
                  },
                ]
              : [
                  {
                    id: "show-all",
                    label: ctx.t("agentPr.showAll"),
                    run: () => offers.forEach(show),
                  },
                ]),
            { id: "dismiss", label: ctx.t("agentPr.dismiss"), run: () => markHandled(sessionID, offers) },
          ],
        }
      },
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
        if (!dialog) openDialog("prs")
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

    // Opens the History tab, with `text` as its search when given.
    const showMessageSearch = (text?: string) => {
      if (!dialog) openDialog("messages")
      else if (visibleTabs().includes("messages")) setDialogTab("messages")
      else setDialogTabSignal({ tab: "messages", direct: true })
      if (text !== undefined) setMessagesQuery(text)
    }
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
      if (event.isComposing || dialog || stores.left.value.mode === "off") return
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
      if (event.isComposing || dialog || menu() || !stores.shiftTab.value.enabled) return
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

    // Sessions whose text matches `query`, through OpenCode's full-text index. Typing searches after a short pause; an
    // empty query asks once anyway, so a missing index shows its setup note straight away. Answers are kept per text
    // and project choice, so showing the list again draws the last answer at once while a fresh one loads.
    const MessageResults = (props: {
      query: () => string
      set: (value: string) => void
      onPick?: () => void
      listRef?: (element: HTMLDivElement) => void
      onScroll?: (event: Event) => void
    }) => {
      // `scope` is "all" or the ID of the project searched.
      type Searched = { query: string; scope: string; value: SessionTextSearch }
      const [result, setResult] = createSignal<Searched>()
      const [expanded, setExpanded] = createSignal<string>()
      type Place = { id: string; name: string; directory: string; path: string }
      // The project of the session on screen, which the second chip narrows the search to.
      // Compared by value: the open session and the project list update often, and a new object would search again.
      const samePlace = (a: Place | undefined, b: Place | undefined) =>
        a?.id === b?.id && a?.name === b?.name && a?.directory === b?.directory && a?.path === b?.path
      const here = createMemo(
        (): Place | undefined => {
          const directory = ctx.sessions.current()?.directory
          if (!directory) return undefined
          // A session outside every listed project belongs to OpenCode's catch-all project for folders without git,
          // which a folder name would misdescribe, so the chip only shows inside a listed project.
          // Projects can nest (a repo inside a folder that is itself a project), so the deepest folder holding the
          // session names it.
          let best: { row: ProjectRow; depth: number } | undefined
          for (const row of projects() ?? [])
            for (const folder of row.directories)
              if ((directory === folder || directory.startsWith(`${folder}/`)) && folder.length > (best?.depth ?? -1))
                best = { row, depth: folder.length }
          return best ? { id: best.row.id, name: best.row.name, directory, path: best.row.canonical } : undefined
        },
        undefined,
        { equals: samePlace },
      )
      // The other projects, in sidebar order. A search in one of them is located in its main folder.
      const others = createMemo(
        (): Place[] =>
          sidebarProjects()
            .filter((row) => row.id !== here()?.id)
            .map((row) => ({ id: row.id, name: row.name, directory: row.canonical, path: row.canonical })),
        [],
        { equals: (a, b) => a.length === b.length && a.every((place, index) => samePlace(place, b[index])) },
      )
      const places = () => [...(here() ? [here()!] : []), ...others()]
      // A chosen project that's no longer listed falls back to every project.
      const target = (): Place | undefined => {
        const chosen = messageScope()
        if (chosen === "here" || chosen === here()?.id) return here()
        return chosen === "all" ? undefined : others().find((place) => place.id === chosen)
      }
      const scope = () => target()?.id ?? "all"
      const choose = (place: Place | undefined) =>
        setMessageScope(!place ? "all" : place.id === here()?.id ? "here" : place.id)
      const cacheKey = (text: string, scoped: string) => `${scoped}\n${text}`
      let seq = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      const fetchResults = (text: string, place: Place | undefined): Promise<SessionTextSearch> => {
        const rpc = server()?.client.rpc(Loom)
        if (!rpc) return Promise.resolve({ status: "error", results: [] })
        const key = cacheKey(text, place?.id ?? "all")
        return (
          rpc.sessionTextSearch(
            { query: text, scope: place ? "project" : "all" },
            place ? { location: { directory: place.directory } } : undefined,
          ) as Promise<SessionTextSearch>
        )
          .catch((cause: unknown): SessionTextSearch => ({
            status: "error",
            message: cause instanceof Error ? cause.message : String(cause),
            results: [],
          }))
          .then((value) => {
            if (value.status !== "error") {
              messageCache.delete(key)
              messageCache.set(key, value)
              if (messageCache.size > MESSAGE_CACHE_SIZE) messageCache.delete(messageCache.keys().next().value!)
            }
            return value
          })
      }
      const run = (text: string, place: Place | undefined) => {
        const current = ++seq
        void fetchResults(text, place).then((value) => {
          if (current === seq) setResult({ query: text, scope: place?.id ?? "all", value })
        })
      }
      // A trailing space stays, as it tells the search the last word is finished.
      const text = () => {
        const trimmed = props.query().trim()
        return trimmed && /\s$/.test(props.query()) ? `${trimmed} ` : trimmed
      }
      createEffect(
        on([text, target], ([text, place]) => {
          const scoped = place?.id ?? "all"
          clearTimeout(timer)
          setExpanded(undefined)
          const cached = messageCache.get(cacheKey(text, scoped))
          if (cached) setResult({ query: text, scope: scoped, value: cached })
          timer = setTimeout(() => run(text, place), text && !cached ? MESSAGE_SEARCH_DEBOUNCE_MS : 0)
        }),
      )
      onCleanup(() => {
        clearTimeout(timer)
        seq++
      })
      const rerun = () => run(text(), target())
      // Archiving or unarchiving from a result's menu changes its badge, so the results are fetched again.
      createEffect(() => {
        const data = server()?.data
        if (!data) return
        const stops = [data.on("session.archived", rerun), data.on("session.unarchived", rerun)]
        onCleanup(() => stops.forEach((stop) => stop()))
      })
      const settled = () => result()?.query === text() && result()?.scope === scope()
      const status = () => result()?.value.status
      const latest = (item: SessionTextResult) => Math.max(0, ...item.matches.map((match) => match.time ?? 0))
      // Sessions with only some of the words stay after the others in either order.
      const results = () => {
        const list = result()?.query ? (result()?.value.results ?? []) : []
        if (messageSort() !== "newest") return list
        const newest = (items: SessionTextResult[]) => items.sort((a, b) => latest(b) - latest(a))
        return [...newest(list.filter((item) => !item.partial)), ...newest(list.filter((item) => item.partial))]
      }
      const complete = (value: SessionTextSearch | undefined) =>
        value?.results.filter((item) => !item.partial).length ?? 0

      // When this project has few sessions with every word, all projects are searched too, both to offer them and to
      // make switching instant.
      const [wider, setWider] = createSignal<Searched>()
      createEffect(() => {
        const current = result()
        if (!settled() || !current?.query || current.scope === "all" || current.value.status !== "ok") return
        if (complete(current.value) >= MESSAGE_WIDEN_BELOW) return
        const { query } = current
        const cached = messageCache.get(cacheKey(query, "all"))
        if (cached) return setWider({ query, scope: "all", value: cached })
        // An answer for text that has since changed would replace the one for the text shown.
        void fetchResults(query, undefined).then((value) => {
          if (text() === query) setWider({ query, scope: "all", value })
        })
      })
      const elsewhere = () => {
        const current = result()
        const other = wider()
        if (!settled() || !current || current.scope === "all" || other?.query !== current.query) return undefined
        const count = complete(other.value)
        if (other.value.status !== "ok" || count <= complete(current.value)) return undefined
        return other.value.limited ? ctx.t("messages.widerMany", { count }) : ctx.plural("messages.wider", count)
      }
      const Wider = () => (
        <Show when={elsewhere()}>
          {(label) => (
            <div class="wts-more wts-text-wider">
              <button type="button" class="wts-more-button" onClick={() => setMessageScope("all")}>
                {label()}
              </button>
            </div>
          )}
        </Show>
      )
      const copySetting = () =>
        void navigator.clipboard
          .writeText(MESSAGE_SEARCH_SETTING)
          .then(() => ctx.toast.show({ variant: "success", title: ctx.t("messages.copied") }))
      const titleOf = (item: SessionTextResult) => item.title || ctx.t("untitled")
      const anchorOf = (item: SessionTextResult) => item.matches.find((match) => match.messageID && match.session)

      // Puts a pointer to the match in the open session's prompt; with the index on, the agent can read around it.
      const reference = (item: SessionTextResult): MenuAction | undefined => {
        const screen = ctx.screen.current()
        if (!screen || ctx.sessions.current()?.id === item.sessionID) return undefined
        const anchor = anchorOf(item)
        return {
          label: ctx.t("messages.reference"),
          run: () => {
            props.onPick?.()
            screen.composer.insert(
              anchor
                ? ctx.t("messages.referenceMessage", {
                    title: titleOf(item),
                    id: anchor.session!,
                    message: anchor.messageID!,
                  })
                : ctx.t("messages.referenceText", { title: titleOf(item), id: item.sessionID }),
            )
            screen.composer.focus()
          },
        }
      }
      const resultMenu = (item: SessionTextResult): MenuEntry[] => {
        const row = sessionsById().get(item.sessionID)
        const open: MenuAction = {
          label: ctx.t("messages.open"),
          run: () => {
            props.onPick?.()
            openSession(item.sessionID)
          },
        }
        const preview: MenuAction | undefined = anchorOf(item)
          ? {
              label: expanded() === item.sessionID ? ctx.t("messages.hidePreview") : ctx.t("messages.preview"),
              run: () => togglePreview(item.sessionID),
            }
          : undefined
        const rest: MenuEntry[] = row
          ? sessionMenu(row)
          : item.archived
            ? [
                {
                  label: ctx.t("messages.unarchive"),
                  run: () => void setArchived(item.sessionID, false),
                },
              ]
            : []
        const linked = reference(item)
        return [
          open,
          ...(preview ? [preview] : []),
          ...(linked ? [linked] : []),
          ...(rest.length ? ["separator" as const, ...rest] : []),
        ]
      }
      const who = (match: Pick<SessionTextMatch, "kind" | "time" | "subagent">) =>
        [
          match.subagent ? ctx.t("messages.kind.subagent") : ctx.t(`messages.kind.${match.kind}`),
          match.time ? relativeTime(match.time, labelNow()) : undefined,
        ]
          .filter(Boolean)
          .join(" · ")

      // One result at a time shows the messages around its first match, read from the session's history.
      const [previews, setPreviews] = createSignal<Record<string, SessionTextPreview | "loading">>({})
      const togglePreview = (sessionID: string) => {
        if (expanded() === sessionID) return setExpanded(undefined)
        setExpanded(sessionID)
        const item = results().find((entry) => entry.sessionID === sessionID)
        const anchor = item && anchorOf(item)
        if (!anchor) return
        const key = `${anchor.session}\n${anchor.messageID}`
        revealPreview(sessionID)
        // A failed read is tried again the next time the preview opens.
        const existing = previews()[key]
        if (existing === "loading" || existing?.status === "ok") return
        setPreviews((all) => ({ ...all, [key]: "loading" }))
        const rpc = server()?.client.rpc(Loom)
        ;(
          (rpc?.sessionTextRead({ sessionID: anchor.session!, messageID: anchor.messageID! }) ??
            Promise.reject(new Error(ctx.t("messages.failed")))) as Promise<SessionTextPreview>
        )
          .catch((cause: unknown): SessionTextPreview => ({
            status: "error",
            message: cause instanceof Error ? cause.message : String(cause),
            messages: [],
          }))
          .then((value) => {
            setPreviews((all) => ({ ...all, [key]: value }))
            if (expanded() === sessionID) revealPreview(sessionID)
          })
      }
      // Scrolls the result and its preview into view once drawn, so a preview opened at the bottom isn't hidden.
      const revealPreview = (sessionID: string) =>
        requestAnimationFrame(() =>
          list
            ?.querySelector(`[data-result="${CSS.escape(sessionID)}"]`)
            ?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
        )
      const previewOf = (item: SessionTextResult) => {
        const anchor = anchorOf(item)
        return anchor ? previews()[`${anchor.session}\n${anchor.messageID}`] : undefined
      }

      let list: HTMLDivElement | undefined
      // ⌥P and ⇧⌥P move to the next and previous place to search; → and ← open and close the highlighted row's preview.
      const keys = (event: KeyboardEvent) => {
        // Keys the pop-up already acted on (switching tabs), and keys aimed at a menu or a dialog stacked on top.
        if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || menu()) return
        const owner = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
        if (owner && list && !owner.contains(list)) return
        // Swallowed even with no project to switch to, so the key doesn't type a character (⌥P is π on a Mac).
        if (event.altKey && event.code === "KeyP") {
          event.preventDefault()
          event.stopPropagation()
          const options = [undefined, ...places()]
          const at = options.findIndex((place) => (place?.id ?? "all") === scope())
          choose(options[(at + (event.shiftKey ? options.length - 1 : 1)) % options.length])
          return
        }
        if (event.altKey || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return
        // In the search box the arrows keep moving the caret until it reaches the end of the text.
        const field = event.target instanceof HTMLInputElement ? event.target : undefined
        if (field && (field.selectionStart !== field.value.length || field.selectionEnd !== field.value.length)) return
        const row = list?.querySelector<HTMLElement>(".wts-text-row[data-wts-highlight]")
        const sessionID = row?.dataset.sessionId
        if (!sessionID || !list?.closest("[data-wts-keys]")) return
        const open = expanded() === sessionID
        if (event.key === "ArrowRight" ? open : !open) return
        event.preventDefault()
        event.stopPropagation()
        togglePreview(sessionID)
      }
      document.addEventListener("keydown", keys, true)
      onCleanup(() => document.removeEventListener("keydown", keys, true))
      // Escape closes an open preview before it clears the search. The pop-up handles Escape on the document, so this
      // listens on the window, which sees the key first.
      const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.isComposing || !expanded() || menu()) return
        const owner = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
        if (owner && list && !owner.contains(list)) return
        event.preventDefault()
        event.stopPropagation()
        setExpanded(undefined)
      }
      window.addEventListener("keydown", escape, true)
      onCleanup(() => window.removeEventListener("keydown", escape, true))

      // The chips scroll sideways; an edge with more chips past it fades out.
      let chips: HTMLDivElement | undefined
      const fadeChips = () => {
        if (!chips) return
        const { scrollLeft, scrollWidth, clientWidth } = chips
        chips.toggleAttribute("data-fade-start", scrollLeft > 1)
        chips.toggleAttribute("data-fade-end", scrollLeft + clientWidth < scrollWidth - 1)
      }
      // A mouse wheel only scrolls up and down, so that moves the chips sideways too.
      const scrollChips = (event: WheelEvent) => {
        if (!chips || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
        event.preventDefault()
        chips.scrollLeft += event.deltaY
      }
      const resize = new ResizeObserver(fadeChips)
      onCleanup(() => resize.disconnect())
      // Keeps the chosen chip in view, including after ⌥P.
      createEffect(
        on([scope, places], () =>
          requestAnimationFrame(() => {
            if (!chips) return
            resize.disconnect()
            resize.observe(chips)
            chips.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" })
            fadeChips()
          }),
        ),
      )

      return (
        <>
          <Show when={places().length > 0 && status() !== "unavailable" && status() !== "unsupported"}>
            <ui.Tooltip placement="bottom" value={ctx.t("messages.scope")} keys={[isMac ? "⌥" : "Alt", "P"]}>
              <div
                class="wts-text-scope"
                role="radiogroup"
                aria-label={ctx.t("messages.scope")}
                ref={(element) => (chips = element)}
                onScroll={fadeChips}
                onWheel={scrollChips}
              >
                <button
                  type="button"
                  role="radio"
                  class="wts-text-chip"
                  aria-checked={scope() === "all"}
                  onClick={() => choose(undefined)}
                >
                  {ctx.t("messages.scope.all")}
                </button>
                <For each={places()}>
                  {(place) => (
                    <button
                      type="button"
                      role="radio"
                      class="wts-text-chip"
                      aria-checked={scope() === place.id}
                      title={place.path}
                      onClick={() => choose(place)}
                    >
                      {place.name}
                    </button>
                  )}
                </For>
              </div>
            </ui.Tooltip>
          </Show>
          <Switch
            fallback={
              <div class="wts-list-frame">
                <div class="wts-text-status">
                  <span aria-live="polite" title={result()?.value.limited ? ctx.t("messages.limitedHint") : undefined}>
                    {result()?.value.limited
                      ? ctx.t("messages.limited")
                      : ctx.plural("messages.count", results().length)}
                  </span>
                  <Show when={!settled()}>
                    <span class="wts-spinner" title={ctx.t("messages.searching")} />
                  </Show>
                  <Show when={results().length > 1}>
                    <span class="wts-text-sort" role="radiogroup" aria-label={ctx.t("messages.sort")}>
                      <For each={["best", "newest"] as const}>
                        {(value) => (
                          <button
                            type="button"
                            role="radio"
                            aria-checked={messageSort() === value}
                            onClick={() => setMessageSort(value)}
                          >
                            {ctx.t(`messages.sort.${value}`)}
                          </button>
                        )}
                      </For>
                    </span>
                  </Show>
                </div>
                <div
                  class="wts-list wts-active-list wts-text-list"
                  role="listbox"
                  aria-label={ctx.t("dialog.messages")}
                  aria-busy={!settled()}
                  ref={(element) => {
                    list = element
                    props.listRef?.(element)
                  }}
                  onScroll={props.onScroll}
                >
                  <For each={results()}>
                    {(item, index) => (
                      <>
                        {/* A list box holds only options and groups, so each result's group names its section. */}
                        <Show when={item.partial && !results()[index() - 1]?.partial}>
                          <div class="wts-text-divider" aria-hidden="true" title={ctx.t("messages.partialHint")}>
                            {ctx.t("messages.partial")}
                          </div>
                        </Show>
                        <div
                          role="group"
                          aria-label={item.partial ? `${titleOf(item)}, ${ctx.t("messages.partial")}` : titleOf(item)}
                          data-result={item.sessionID}
                        >
                          <button
                            type="button"
                            role="option"
                            class="wts-row wts-session-row wts-text-row"
                            classList={{ "wts-active": activeID() === item.sessionID }}
                            data-session-id={item.sessionID}
                            aria-expanded={anchorOf(item) ? expanded() === item.sessionID : undefined}
                            title={titleOf(item)}
                            onClick={() => {
                              props.onPick?.()
                              openSession(item.sessionID)
                            }}
                            onContextMenu={(event) => openMenu(event, resultMenu(item))}
                          >
                            <span class="wts-stack">
                              <span class="wts-text-head">
                                <span class="wts-label">{titleOf(item)}</span>
                                <Show when={item.fork}>
                                  <span class="wts-badge">{ctx.t("messages.fork")}</span>
                                </Show>
                                <Show when={item.archived}>
                                  <span class="wts-badge">{ctx.t("messages.archived")}</span>
                                </Show>
                                <span class="wts-muted wts-context" title={item.directory}>
                                  {basename(item.directory)}
                                </span>
                                <Show when={anchorOf(item)}>
                                  <span
                                    class="wts-add wts-text-expand"
                                    role="button"
                                    tabIndex={0}
                                    aria-label={
                                      expanded() === item.sessionID
                                        ? ctx.t("messages.hidePreview")
                                        : ctx.t("messages.preview")
                                    }
                                    title={`${expanded() === item.sessionID ? ctx.t("messages.hidePreview") : ctx.t("messages.preview")} (→)`}
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      togglePreview(item.sessionID)
                                    }}
                                    onKeyDown={(event) => {
                                      if (event.key !== "Enter" && event.key !== " ") return
                                      event.preventDefault()
                                      event.stopPropagation()
                                      togglePreview(item.sessionID)
                                    }}
                                  >
                                    <ui.Icon
                                      name={expanded() === item.sessionID ? "chevron-down" : "chevron-right"}
                                      size="small"
                                    />
                                  </span>
                                </Show>
                              </span>
                              <For each={item.matches}>
                                {(match) => (
                                  <Show
                                    when={match.kind !== "title"}
                                    fallback={<span class="wts-text-snippet">{ctx.t("messages.titleMatch")}</span>}
                                  >
                                    <span class="wts-text-snippet">
                                      <span class="wts-text-who">{who(match)}</span>
                                      {markTerms(plainText(match.text), result()?.query ?? "")}
                                    </span>
                                  </Show>
                                )}
                              </For>
                            </span>
                          </button>
                          <Show when={expanded() === item.sessionID}>
                            <div class="wts-text-preview">
                              <Switch>
                                <Match when={previewOf(item) === "loading" || !previewOf(item)}>
                                  <span class="wts-text-preview-note">
                                    <span class="wts-spinner" /> {ctx.t("messages.previewLoading")}
                                  </span>
                                </Match>
                                <Match when={(previewOf(item) as SessionTextPreview).status !== "ok"}>
                                  <span class="wts-text-preview-note">
                                    {(previewOf(item) as SessionTextPreview).message || ctx.t("messages.previewFailed")}
                                  </span>
                                </Match>
                                <Match when={(previewOf(item) as SessionTextPreview).messages.length === 0}>
                                  <span class="wts-text-preview-note">{ctx.t("messages.previewEmpty")}</span>
                                </Match>
                                <Match when={true}>
                                  <For each={(previewOf(item) as SessionTextPreview).messages}>
                                    {(message) => (
                                      <div
                                        class="wts-text-preview-message"
                                        classList={{
                                          "wts-text-preview-anchor": message.messageID === anchorOf(item)?.messageID,
                                        }}
                                      >
                                        <span class="wts-text-who">
                                          {who({ ...message, subagent: anchorOf(item)?.subagent })}
                                        </span>
                                        {markTerms(plainText(message.text), result()?.query ?? "")}
                                      </div>
                                    )}
                                  </For>
                                </Match>
                              </Switch>
                            </div>
                          </Show>
                        </div>
                      </>
                    )}
                  </For>
                  <Wider />
                </div>
              </div>
            }
          >
            <Match when={status() === "unavailable"}>
              <EmptyState
                actions={
                  <ui.Button size="small" variant="ghost" onClick={copySetting}>
                    {ctx.t("messages.copySetting")}
                  </ui.Button>
                }
              >
                <span class="wts-text-setup wts-text-unavailable">
                  {ctx.t("messages.unavailable")}
                  <code>{MESSAGE_SEARCH_SETTING}</code>
                  <span>{ctx.t("messages.unavailableNote")}</span>
                </span>
              </EmptyState>
            </Match>
            <Match when={status() === "unsupported"}>
              <EmptyState>{ctx.t("messages.unsupported")}</EmptyState>
            </Match>
            <Match when={!text()}>
              <EmptyState>
                <span class="wts-text-setup">
                  {ctx.t("messages.intro")}
                  <span>{ctx.t("messages.syntax")}</span>
                </span>
              </EmptyState>
            </Match>
            <Match when={!settled() && results().length === 0}>
              <EmptyState>
                <ui.Loader size="small" /> {ctx.t("messages.searching")}
              </EmptyState>
            </Match>
            <Match when={settled() && status() === "error"}>
              <EmptyState
                actions={
                  <ui.Button size="small" variant="ghost" onClick={rerun}>
                    {ctx.t("retry")}
                  </ui.Button>
                }
              >
                {result()?.value.message || ctx.t("messages.failed")}
              </EmptyState>
            </Match>
            <Match when={settled() && results().length === 0}>
              <EmptyState
                actions={
                  <>
                    <Show when={elsewhere()}>
                      {(label) => (
                        <ui.Button size="small" variant="ghost" onClick={() => setMessageScope("all")}>
                          {label()}
                        </ui.Button>
                      )}
                    </Show>
                    <ClearSearch set={props.set} />
                  </>
                }
              >
                {ctx.t("messages.none")}
              </EmptyState>
            </Match>
          </Switch>
        </>
      )
    }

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
    const aliases = createAliases(ctx, {
      data: () => server()?.data,
      list: () => stores.aliases.value.list,
      // The distinct models of the most recently active sessions, newest first.
      recent: () => {
        const seen = new Set<string>()
        return [...(sessions() ?? [])]
          .sort((a, b) => b.updated - a.updated)
          .flatMap((row) => {
            if (!row.model) return []
            const key = `${row.model.providerID}:${row.model.modelID}`
            if (seen.has(key)) return []
            seen.add(key)
            return [row.model]
          })
          .slice(0, RECENT_MODELS)
      },
      set: (list) => {
        stores.aliases.set({ list })
        // A deleted alias stops being remembered, so the step asks again.
        stores.rememberAlias.update((draft) => {
          for (const source of ["sidebar", "popup"] as const) {
            const value = draft[source]
            if (value.startsWith("alias:") && !list.some((alias) => `alias:${alias.id}` === value)) draft[source] = ""
          }
        })
      },
    })
    // With aliases to offer, picking a folder shows them in the pop-up before the session is created.
    const [aliasFolder, setAliasFolder] = createSignal<string>()
    // Set when the step opened the pop-up itself (from the sidebar), so Escape closes it rather than showing the tabs.
    const [aliasOpenedPopup, setAliasOpenedPopup] = createSignal(false)
    const wantsAliasStep = () => stores.afterCreate.value.do === "alias" && stores.aliases.value.list.length > 0
    // The sidebar's + and the pop-up each keep their own "don't ask again" choice.
    const aliasSource = (): AliasSource => (aliasOpenedPopup() ? "sidebar" : "popup")
    const rememberedChoice = (source: AliasSource) => {
      const value = stores.rememberAlias.value[source]
      return value ? aliases.decode(value) : undefined
    }

    // The app's own prompt autofocus yields to any element that took focus while the session loaded, so the prompt is
    // focused here too once the session shows and the pop-up has let go.
    const focusPrompt = (sessionID: string) =>
      whenRouted(sessionID, () =>
        requestAnimationFrame(() => {
          if (ctx.sessions.current()?.id === sessionID) ctx.screen.current()?.composer.focus()
        }),
      )
    // The pop-up returns focus to what had it before only while nothing outside it has focus, so parking focus on an
    // invisible element right after closing keeps the old row from ringing until the new session's prompt takes over.
    let focusSink: HTMLElement | undefined
    onCleanup(() => focusSink?.remove())
    const closeForSession = (close: (() => void) | undefined) => {
      if (!close) return
      close()
      if (!focusSink?.isConnected) {
        focusSink = document.createElement("div")
        focusSink.tabIndex = -1
        focusSink.className = "wts-focus-sink"
        document.body.append(focusSink)
      }
      focusSink.focus({ preventScroll: true })
    }
    const startSession = async (directory: string) => {
      const id = await newSession(directory)
      if (!id) return
      if (stores.afterCreate.value.do === "picker") openModelPicker(id)
      else focusPrompt(id)
    }
    // Whether `ask` would change anything for this source: the step is on and a choice skips it.
    const canAskAlias = (source: AliasSource) => wantsAliasStep() && !!rememberedChoice(source)
    // `close` closes whatever the folder was picked from, when the session is created straight away. `ask` shows the
    // alias step even when a choice has been remembered.
    const pickFolder = (directory: string, close?: () => void, options?: { ask?: boolean }) => {
      if (!wantsAliasStep()) {
        closeForSession(close)
        void startSession(directory)
        return
      }
      const remembered = options?.ask ? undefined : rememberedChoice(dialog ? "popup" : "sidebar")
      if (remembered) {
        closeForSession(close)
        void finishWithAlias(directory, remembered)
        return
      }
      endReviewStep(undefined)
      setMoveStep(undefined)
      setAliasOpenedPopup(!dialog)
      if (!dialog) openDialog()
      setAliasFolder(directory)
    }
    const finishWithAlias = async (directory: string, choice: AliasChoice) => {
      closeForSession(dialog && (() => dialog?.close()))
      const id = await newSession(directory)
      if (!id) return
      if (choice.type === "picker") return openModelPicker(id)
      if (choice.type === "alias") whenRouted(id, () => aliases.apply(choice.alias))
      focusPrompt(id)
    }

    const NewList = (props: { onPick?: () => void }) => (
      <div class="wts">
        <div class="wts-search">
          <ui.TextInput
            type="search"
            label={ctx.t("search")}
            placeholder={ctx.t("dialog.searchFolders")}
            value={newQuery()}
            onInput={setNewQuery}
          />
        </div>
        <Show
          when={newFolders().length > 0}
          fallback={
            <EmptyState actions={<Show when={newQuery().trim()}>{<ClearSearch set={setNewQuery} />}</Show>}>
              {ctx.t("dialog.noFolders")}
            </EmptyState>
          }
        >
          <div
            class="wts-list wts-active-list"
            role="listbox"
            aria-label={ctx.t("dialog.new")}
            data-wts-ask={askAliasKey() && canAskAlias("popup") ? "" : undefined}
          >
            <For each={newFolders()}>
              {(directory) => {
                const activity = () => folderActivity().get(directory)
                return (
                  <button
                    type="button"
                    role="option"
                    class="wts-row wts-new-row"
                    data-color={groupFor(directory)?.color}
                    title={directory}
                    onClick={(event) => {
                      pickFolder(directory, props.onPick, { ask: event.altKey || askAliasKey() })
                    }}
                  >
                    <ui.Icon name="folder" size="small" class="wts-folder-icon" />
                    <span class="wts-stack">
                      <ScrollingText text={basename(directory)} />
                      <Show when={stores.branchLine.value.shown && branch(directory)}>
                        {(current) => (
                          <span class="wts-meta">
                            <BranchPrIcon directory={directory} onPick={props.onPick} />
                            <ScrollingText text={current()} class="wts-subtext wts-branch" />
                          </span>
                        )}
                      </Show>
                    </span>
                    <span
                      class="wts-muted wts-new-meta"
                      title={
                        activity()
                          ? ctx.plural("dialog.folderSessions", activity()!.count, {
                              time: relativeTime(activity()!.latest, labelNow()),
                            })
                          : ctx.t("dialog.noSessionsYet")
                      }
                    >
                      {activity() ? `${activity()!.count} · ${relativeTime(activity()!.latest, labelNow())}` : "—"}
                    </span>
                    <ui.Icon name="plus" size="small" class="wts-new-plus" />
                    <span class="wts-muted wts-new-ask">{ctx.t("dialog.askAlias")}</span>
                  </button>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    )

    // Lists folders like the New tab: the session's own folder first (disabled), then its project's, then the rest.
    const MoveStep = (props: { session: SessionRow; end?: JSX.Element }) => {
      const [search, setSearch] = createSignal("")
      const folders = createMemo(() => {
        const needle = search().trim().toLowerCase()
        const activity = folderActivity()
        const source = props.session.directory
        const own = new Set([
          ...(projects().find((project) => project.id === props.session.projectID)?.directories ?? []),
          ...(sessions() ?? []).flatMap((row) => (row.projectID === props.session.projectID ? [row.directory] : [])),
        ])
        return gitDirectories()
          .filter((directory) => !needle || folderMatches(directory, needle))
          .sort(
            (a, b) =>
              Number(b === source) - Number(a === source) ||
              Number(own.has(b)) - Number(own.has(a)) ||
              (activity.get(b)?.latest ?? 0) - (activity.get(a)?.latest ?? 0) ||
              FOLDER_NAMES.compare(basename(a), basename(b)) ||
              a.localeCompare(b),
          )
      })
      let root: HTMLDivElement | undefined
      onMount(() => requestAnimationFrame(() => root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()))
      return (
        <div class="wts" ref={root}>
          <div class="wla-step-head">
            <ui.IconButton
              icon="chevron-left"
              size="small"
              variant="ghost-muted"
              label={ctx.t("aliases.back")}
              onClick={backFromMoveStep}
            />
            <span class="wla-step-title">{ctx.t("move.title", { title: props.session.title })}</span>
            <span class="wts-tabs-end">{props.end}</span>
          </div>
          <div class="wts-search">
            <ui.TextInput
              type="search"
              label={ctx.t("dialog.searchFolders")}
              placeholder={ctx.t("dialog.searchFolders")}
              value={search()}
              onInput={setSearch}
              autofocus
            />
          </div>
          <Show
            when={folders().length > 0}
            fallback={
              <EmptyState actions={<Show when={search().trim()}>{<ClearSearch set={setSearch} />}</Show>}>
                {ctx.t("dialog.noFolders")}
              </EmptyState>
            }
          >
            <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.searchFolders")}>
              <For each={folders()}>
                {(directory) => {
                  const activity = () => folderActivity().get(directory)
                  const current = () => directory === props.session.directory
                  return (
                    <button
                      type="button"
                      role="option"
                      class="wts-row wts-new-row wts-move-row"
                      data-color={groupFor(directory)?.color}
                      disabled={current()}
                      title={directory}
                      onClick={() => void finishMove(props.session, directory)}
                    >
                      <ui.Icon name="folder" size="small" class="wts-folder-icon" />
                      <span class="wts-stack">
                        <ScrollingText text={basename(directory)} />
                        <Show when={stores.branchLine.value.shown && branch(directory)}>
                          {(name) => (
                            <span class="wts-meta">
                              <BranchPrIcon directory={directory} />
                              <ScrollingText text={name()} class="wts-subtext wts-branch" />
                            </span>
                          )}
                        </Show>
                      </span>
                      <span
                        class="wts-muted wts-move-meta"
                        title={
                          current()
                            ? undefined
                            : activity()
                              ? ctx.plural("dialog.folderSessions", activity()!.count, {
                                  time: relativeTime(activity()!.latest, labelNow()),
                                })
                              : ctx.t("dialog.noSessionsYet")
                        }
                      >
                        {current()
                          ? ctx.t("move.current")
                          : activity()
                            ? `${activity()!.count} · ${relativeTime(activity()!.latest, labelNow())}`
                            : "—"}
                      </span>
                    </button>
                  )
                }}
              </For>
            </div>
          </Show>
        </div>
      )
    }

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
    const [linearReady, setLinearReady] = createSignal<boolean>()
    let linearCheckedAt = 0
    const checkLinear = () => {
      const rpc = gitRpc()
      if (!rpc || !stores.sprintPrs.value.shown || linearReady()) return
      if (Date.now() - linearCheckedAt < LINEAR_RECHECK_MS) return
      linearCheckedAt = Date.now()
      ;(rpc.linearAvailable({}) as Promise<{ available: boolean }>)
        .then((result) => setLinearReady(result.available))
        // A server from before the Sprint list has no such method.
        .catch(() => setLinearReady(false))
    }
    const prSegments = createMemo((): PrView[] => [
      "mine",
      ...(prs()?.status === "ok" && stores.sprintPrs.value.shown && linearReady() ? (["sprint"] as const) : []),
      ...(prsHaveRequested() ? (["requested"] as const) : []),
    ])
    const prView = () => (prSegments().includes(prFilter()) ? prFilter() : "mine")
    // The user's Linear teams, once Settings has listed them; until then hidden teams drop out on the next load.
    const [linearTeamList, setLinearTeamList] = createSignal<LinearTeamInfo[]>()
    const hiddenTeamsKey = () => stores.sprintTeams.value.hidden.join(",")
    const hiddenTeamKeys = createMemo(() => {
      const hidden = new Set(stores.sprintTeams.value.hidden)
      return new Set((linearTeamList() ?? []).filter((team) => hidden.has(team.id)).map((team) => team.key))
    })
    // A changed choice of teams makes the list due, so it reloads while shown.
    let lastHiddenTeams = hiddenTeamsKey()
    createEffect(() => {
      const key = hiddenTeamsKey()
      if (key === lastHiddenTeams) return
      lastHiddenTeams = key
      setSprintTriedAt(0)
    })
    // How Loom reaches Linear, for Settings; loaded when Settings shows it and after each sign-in.
    const [linearAuthInfo, setLinearAuthInfo] = createSignal<LinearAuth>()
    // Bumped after a sign-in, so open views load Linear's teams and status again.
    const [linearAuthVersion, setLinearAuthVersion] = createSignal(0)
    const loadLinearAuth = async () => {
      const rpc = gitRpc()
      if (!rpc) return
      const auth = (await rpc.linearAuth({}).catch(() => undefined)) as LinearAuth | undefined
      if (auth) setLinearAuthInfo(auth)
    }
    // The MCP server's own OAuth sign-in, as OpenCode runs it for MCP servers: the browser asks the user to grant
    // access, and OpenCode reconnects the server once it has the new credential.
    type SignInState = {
      attemptID: string
      url: string
      deadline: number
      code: boolean
      error?: string
      busy?: boolean
    }
    const [linearSignIn, setLinearSignIn] = createSignal<SignInState>()
    let signInTimer: ReturnType<typeof setTimeout> | undefined
    const SIGN_IN_POLL_MS = 1_000
    const SIGN_IN_FALLBACK_MS = 10 * 60_000
    // OpenCode reconnects the server in the background, so its tools and status are looked at again a few times.
    const SIGN_IN_RECHECKS_MS = [1_500, 4_000, 10_000]
    const afterLinearSignIn = () => {
      setLinearReady(undefined)
      linearCheckedAt = 0
      setSprintTriedAt(0)
      setLinearAuthVersion((version) => version + 1)
      for (const delay of SIGN_IN_RECHECKS_MS)
        setTimeout(() => {
          linearCheckedAt = 0
          checkLinear()
          void loadLinearAuth()
          setSprintTriedAt(0)
        }, delay)
    }
    const finishLinearSignIn = (status: { status: string; message?: string }) => {
      clearTimeout(signInTimer)
      setLinearSignIn(undefined)
      if (status.status === "complete") {
        ctx.toast.show({ variant: "success", title: ctx.t("linear.signedIn") })
        return afterLinearSignIn()
      }
      ctx.toast.show({
        variant: "error",
        title: ctx.t(status.status === "expired" ? "linear.signInExpired" : "linear.signInFailed"),
        ...(status.message ? { description: status.message } : {}),
      })
    }
    const pollLinearSignIn = (attemptID: string) => {
      clearTimeout(signInTimer)
      signInTimer = setTimeout(async () => {
        const current = linearSignIn()
        const rpc = gitRpc()
        if (!rpc || current?.attemptID !== attemptID) return
        const status = (await rpc.linearSignInStatus({ attemptID }).catch(() => ({ status: "pending" }))) as {
          status: string
          message?: string
        }
        if (linearSignIn()?.attemptID !== attemptID) return
        if (status.status !== "pending") return finishLinearSignIn(status)
        if (Date.now() > current.deadline) return finishLinearSignIn({ status: "expired" })
        pollLinearSignIn(attemptID)
      }, SIGN_IN_POLL_MS)
    }
    const startLinearSignIn = async () => {
      const rpc = gitRpc()
      if (!rpc || linearSignIn()) return
      try {
        const attempt = (await rpc.linearSignIn({})) as LinearSignIn
        if (attempt.status !== "ok")
          return ctx.toast.show({ variant: "error", title: ctx.t("linear.signInUnavailable") })
        setLinearSignIn({
          attemptID: attempt.attemptID,
          url: attempt.url,
          // Some servers report expiry in seconds; anything that isn't a plausible epoch in ms gets a fixed window.
          deadline: attempt.expires > 1e12 ? attempt.expires : Date.now() + SIGN_IN_FALLBACK_MS,
          code: attempt.mode === "code" || attempt.paste,
        })
        ctx.system.openExternal(attempt.url)
        pollLinearSignIn(attempt.attemptID)
      } catch (cause) {
        ctx.toast.show({ variant: "error", title: ctx.t("linear.signInFailed"), description: String(cause) })
      }
    }
    const submitLinearCode = async (code: string) => {
      const rpc = gitRpc()
      const current = linearSignIn()
      if (!rpc || !current || !code.trim()) return
      setLinearSignIn({ ...current, busy: true, error: undefined })
      const result = (await rpc
        .linearSignInComplete({ attemptID: current.attemptID, code })
        .catch((cause: unknown) => ({ ok: false, output: String(cause) }))) as GitResult
      if (linearSignIn()?.attemptID !== current.attemptID) return
      // Success shows through the status check, which then finishes the sign-in.
      setLinearSignIn({ ...current, busy: false, error: result.ok ? undefined : result.output })
    }
    const cancelLinearSignIn = () => {
      const current = linearSignIn()
      clearTimeout(signInTimer)
      setLinearSignIn(undefined)
      if (current) void gitRpc()?.linearSignInCancel({ attemptID: current.attemptID })
    }
    onCleanup(() => clearTimeout(signInTimer))
    // Sign in, or while a sign-in runs: where it stands, with a field for a pasted code when the browser shows one.
    const LinearSignInControl = (props: { again?: boolean }) => {
      const [code, setCode] = createSignal("")
      return (
        <Show
          when={linearSignIn()}
          fallback={
            <ui.Button size="small" variant="ghost" onClick={() => void startLinearSignIn()}>
              {ctx.t(props.again ? "linear.reconnect" : "linear.signIn")}
            </ui.Button>
          }
        >
          {(current) => (
            <span class="wts-linear-signin">
              <span class="wts-linear-signin-row">
                <span class="wts-spinner" aria-hidden="true" />
                <span class="wts-muted">{ctx.t("linear.signInWaiting")}</span>
              </span>
              <span class="wts-linear-signin-row">
                <ui.Button size="small" variant="ghost" onClick={() => ctx.system.openExternal(current().url)}>
                  {ctx.t("linear.signInOpen")}
                </ui.Button>
                <ui.Button size="small" variant="ghost" onClick={cancelLinearSignIn}>
                  {ctx.t("linear.signInCancel")}
                </ui.Button>
              </span>
              <Show when={current().code}>
                <form
                  class="wts-linear-signin-row"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void submitLinearCode(code())
                  }}
                >
                  <ui.TextInput
                    label={ctx.t("linear.signInCode")}
                    placeholder={ctx.t("linear.signInCode")}
                    value={code()}
                    onInput={setCode}
                  />
                  <ui.Button size="small" type="submit" disabled={!code().trim() || current().busy}>
                    {ctx.t("linear.signInSubmit")}
                  </ui.Button>
                </form>
                <span class="wts-muted wts-linear-signin-hint">
                  {current().error ?? ctx.t("linear.signInCodeHint")}
                </span>
              </Show>
            </span>
          )}
        </Show>
      )
    }
    // While the server refreshes behind a result it already had, the list asks again every SPRINT_POLL_MS (without
    // starting another refresh) until it's done, but only while the Sprint list is on screen.
    const SPRINT_POLL_MS = 1_500
    let sprintPoll: ReturnType<typeof setTimeout> | undefined
    let sprintWatchers = 0
    onCleanup(() => clearTimeout(sprintPoll))
    // PRs whose review decision and checks were asked for since the last full load; polls only ask for new ones.
    let statusAsked = new Set<string>()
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
    // Your listed PR as the sidebar knows it: the sidebar's own entry where a folder has its branch checked out, so the
    // two always agree, else one built from the list, which has no approvals count or other people's comment times.
    const listedBranchPr = (pr: PullRequest): { pr: BranchPullRequest; directory?: string } => {
      const directory = prCheckedOut(pr)
      const known = directory ? branchPr(directory) : undefined
      if (known && known.repo.toLowerCase() === pr.repo.toLowerCase() && known.number === pr.number)
        return { pr: known, directory }
      return { directory, pr: asBranchPr(pr) }
    }
    // Other people's PRs lead with the same mark as yours, its dot showing only the review decision. A closed PR,
    // which the sidebar never shows, gets the icon in grey.
    const ReviewPrMark = (props: {
      pr: { repo: string; number: number; title: string; url: string; branch: string; base?: string; draft: boolean }
      review?: string
      state?: "open" | "merged" | "closed"
    }) => {
      const listed = (): BranchPullRequest => ({
        repo: props.pr.repo,
        branch: props.pr.branch,
        base: props.pr.base ?? "",
        number: props.pr.number,
        title: props.pr.title,
        url: props.pr.url,
        state: props.state === "merged" ? "merged" : props.pr.draft ? "draft" : "open",
        review: props.review,
        byOthers: true,
      })
      return (
        <Show
          when={props.state !== "closed"}
          fallback={
            <span class="wts-pr-lead wts-branch-pr-closed" role="img" aria-label={ctx.t("review.closed")}>
              <PrMark pr={{ ...listed(), state: "open", review: "" }} reviewOnly />
            </span>
          }
        >
          <ui.Tooltip value={<PrTooltip pr={listed()} />}>
            <span class={`wts-pr-lead wts-branch-pr-${listed().state}`} role="img" aria-label={prSummary(listed())}>
              <PrMark pr={listed()} reviewOnly />
            </span>
          </ui.Tooltip>
        </Show>
      )
    }
    // GitHub's last update to the PR: pushes, comments, reviews and edits all count.
    const PrUpdated = (props: { updated: number }) => (
      <Show when={props.updated > 0}>
        <ui.Tooltip
          value={
            relativeTime(props.updated, labelNow()) === "now"
              ? ctx.t("prs.lastUpdatedNow")
              : ctx.t("prs.lastUpdated", { time: relativeTime(props.updated, labelNow()) })
          }
        >
          <span class="wts-muted wts-pr-time">{relativeTime(props.updated, labelNow())}</span>
        </ui.Tooltip>
      </Show>
    )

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
      dialog?.close()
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
      dialog?.close()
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
      dialog?.close()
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
      dialog?.close()
      const sessionID = directory ? await newSession(directory) : ctx.sessions.current()?.id
      if (!sessionID) return
      setPrTarget(sessionID, { repo: pr.repo, number: pr.number })
      if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
      whenRouted(sessionID, () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(prPanel.panelKey, session)
      })
    }
    // Opens a PR for review in `directory` without checking it out: the PR panel, with the PR's Changes tab beside it.
    const openPrPreview = async (
      directory: string,
      pr: Pick<PullRequest, "repo" | "number" | "title" | "url" | "branch" | "base" | "id">,
    ) => {
      dialog?.close()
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
      dialog?.close()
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
    const PrQueue = (props: { sessionID: string; directory: string }) => {
      const sessionID = props.sessionID
      const saved = queueViews.get(sessionID)
      const [query, setQuery] = createSignal(saved?.query ?? "")
      const [selected, setSelected] = createSignal<PrRef | undefined>(saved?.selected)
      const [sources, setSources] = createSignal<readonly PrSource[]>(saved?.sources ?? [])
      const [sort, setSort] = createSignal<QueueView["sort"]>(saved?.sort ?? "priority")
      const sortIcons = { priority: ctx.icons.sortPriority, latest: ctx.icons.sortNewest, oldest: ctx.icons.sortOldest }
      const sortLabels = () => ({
        priority: ctx.t("prs.priority"),
        latest: ctx.t("messages.sort.newest"),
        oldest: ctx.t("prs.oldest"),
      })
      const [sortOpen, setSortOpen] = createSignal(false)
      let sortTrigger!: HTMLButtonElement
      const closeSort = () => {
        sortTrigger.focus({ preventScroll: true })
        setSortOpen(false)
      }
      const sortKeys = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
        if (event.key === "Tab" && sortOpen()) return closeSort()
        if (event.key === "Escape" && sortOpen()) {
          event.stopPropagation()
          event.preventDefault()
          return closeSort()
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        event.preventDefault()
        event.stopPropagation()
        if (!sortOpen()) return setSortOpen(true)
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
      }
      const [collapsed, setCollapsed] = createSignal<readonly string[]>(saved?.collapsed ?? [])
      const [width, setWidth] = createSignal(saved?.width)
      let top = saved?.top ?? 0
      const remember = () =>
        queueViews.set(sessionID, {
          query: query(),
          sources: sources(),
          sort: sort(),
          collapsed: collapsed(),
          width: width(),
          selected: selected(),
          top,
        })
      createEffect(on([query, sources, sort, collapsed, selected, width], remember, { defer: true }))
      const minList = 232
      const minPreview = 320
      let listPane!: HTMLDivElement
      const [listWidth, setListWidth] = createSignal(0)
      const [maxList, setMaxList] = createSignal(0)
      onMount(() => {
        const panel = listPane.parentElement!
        const observer = new ResizeObserver(() => {
          setListWidth(listPane.offsetWidth)
          setMaxList(Math.max(minList, panel.clientWidth - minPreview))
        })
        observer.observe(panel)
        observer.observe(listPane)
        onCleanup(() => observer.disconnect())
      })
      const resizeList = (size: number) => setWidth(Math.max(minList, Math.min(maxList(), Math.round(size))))
      let dragOffset = 0
      const preview = (pr: PrRef) =>
        setSelected((current) => (current && isPr(current, pr) ? current : { repo: pr.repo, number: pr.number }))
      // The lists arrive separately, and the list is hidden while a narrow panel shows its preview.
      let pendingTop = top
      const restoreList = (list: HTMLDivElement) => {
        if (!pendingTop) return
        const observer = new ResizeObserver(() => {
          if (!pendingTop) return observer.disconnect()
          if (!list.clientHeight) return
          list.scrollTop = pendingTop
          if (Math.abs(list.scrollTop - pendingTop) < 1) {
            pendingTop = 0
            observer.disconnect()
          }
        })
        onMount(() => {
          observer.observe(list)
          observer.observe(list.firstElementChild!)
        })
        onCleanup(() => observer.disconnect())
      }
      const cancelRestore = () => {
        pendingTop = 0
      }
      const available = createMemo<PrSource[]>(() => [...prSegments(), "activity"])
      const active = createMemo<PrSource[]>(() => {
        const selected = sources().filter((source) => available().includes(source))
        return selected.length ? selected : [available().includes("sprint") ? "sprint" : "mine"]
      })
      const includeSprint = createMemo(() => active().includes("sprint"))
      const sessionOfPanel = () => {
        const session = ctx.sessions.current()
        return session?.id === props.sessionID ? session : undefined
      }
      createEffect(() => {
        const session = sessionOfPanel()
        if (session && ctx.layout.state(queueKey, session) === "visible" && gitRpc()) watchPrLists(includeSprint)
      })
      const open = (pr: PrRef) => {
        const session = sessionOfPanel()
        if (session) showPrTab(session, pr, "queue")
      }
      const refresh = () => {
        void loadPrs()
        if (includeSprint()) void loadSprint(true)
      }
      const busy = () => prsLoading() || (includeSprint() && (sprintLoading() || !!sprint()?.refreshing))
      const error = () => {
        const result = prs()
        if (result?.status === "missing") return ctx.t("prs.missing")
        if (result?.status === "logged-out") return ctx.t("prs.loggedOut")
        if (result?.status === "error") return ctx.t("prs.failed", { message: result.message?.split("\n")[0] ?? "" })
        if (prsRefreshError() !== undefined) return ctx.t("prs.refreshFailed", { message: prsRefreshError() ?? "" })
        if (!includeSprint()) return
        const linked = sprint()
        if (linked?.status === "needs-auth") return ctx.t("prs.sprintNeedsAuth")
        if (linked?.status === "error" || sprintRefreshError() !== undefined)
          return ctx.t("prs.sprintFailed", { message: sprintRefreshError() ?? linked?.message ?? "" })
      }
      const rows = createMemo(() => prQueue(prs(), stripPrs(), available().includes("sprint") ? sprintTickets() : []))
      const selectedKey = createMemo(() => {
        const pr = selected()
        return pr && prKey(pr)
      })
      const matches = createMemo(() => rows().filter((row) => matchesQueue(row, query())))
      const link = createMemo(() => prLink(query()))
      const labels = () => ({
        mine: ctx.t("prs.mine"),
        requested: ctx.t("prs.requested"),
        sprint: ctx.t("prs.sprint"),
        activity: ctx.t("prs.activity"),
      })
      const toggle = (source: PrSource) => {
        const current = active()
        if (!current.includes(source)) setSources([...current, source])
        else if (current.length > 1) setSources(current.filter((s) => s !== source))
      }
      const groups = ["needs", "ready", "waiting", "draft"] as const
      const groupLabel = () => ({
        needs: ctx.t("prs.needs"),
        ready: ctx.t("pr.readyToMerge"),
        waiting: ctx.t("prs.waiting"),
        draft: ctx.t("prs.draft"),
      })
      const lane = (row: QueueItem) => {
        const status = prReadiness(row.pr)
        if (
          row.sources.has("requested") ||
          row.pr.waiting ||
          (!row.pr.byOthers && (status === "attention" || status === "unresolved" || row.pr.mergeState === "BEHIND"))
        )
          return "needs"
        if (row.pr.state === "draft") return "draft"
        return !row.pr.byOthers && status === "ready" ? "ready" : "waiting"
      }
      const listed = createMemo(() => {
        const items = matches().filter((row) => active().some((source) => row.sources.has(source)))
        if (sort() === "oldest") items.sort((a, b) => (a.updated || Infinity) - (b.updated || Infinity))
        return items
      })
      const Card = (card: { row: QueueItem }) => {
        const { pr, directory, author, tickets, sources, updated } = card.row
        const facts = createMemo(() => prFacts(pr, directory))
        return (
          <button
            type="button"
            class="wpq-card"
            aria-pressed={selectedKey() === card.row.key}
            onClick={() => preview(pr)}
            onContextMenu={(event) =>
              openMenu(event, [
                { label: ctx.t("prs.openTab"), run: () => open(pr) },
                { label: ctx.t("agentPr.github"), run: () => ctx.system.openExternal(pr.url) },
                ...tickets.map((ticket) => ({
                  label: ctx.t("prs.openTicket", { id: ticket.id }),
                  run: () => ctx.system.openExternal(ticket.url),
                })),
              ])
            }
          >
            <span class="wpq-line">
              <span class={`wts-pr-lead wts-branch-pr-${pr.state}`}>
                <PrMark pr={pr} reviewOnly={pr.byOthers} />
              </span>
              <span class="wpq-repo" title={pr.repo}>
                {pr.repo.split("/").pop()} #{pr.number}
              </span>
              <Show when={directory}>
                <ui.Icon name="folder" size="small" />
              </Show>
              <span class="wts-spacer" />
              <PrUpdated updated={updated} />
            </span>
            <span class="wpq-title">{pr.title}</span>
            <span class="wpq-meta">
              {[
                author ? `@${author}` : sources.has("mine") ? ctx.t("prs.mine") : "",
                ...tickets.map((ticket) => ticket.id),
                pr.branch,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span class="wpq-facts">
              <Show when={sources.has("requested")}>
                <span data-tone="new">{ctx.t("prs.requested")}</span>
              </Show>
              <Show when={pr.state === "draft"}>
                <span>{ctx.t("prs.draft")}</span>
              </Show>
              <For each={facts()}>{(fact) => <span data-tone={fact.tone}>{fact.label}</span>}</For>
            </span>
          </button>
        )
      }
      const Group = (props: { name: (typeof groups)[number] }) => {
        const items = createMemo(() => listed().filter((item) => lane(item) === props.name))
        return (
          <Show when={items().length}>
            <details
              open={!collapsed().includes(props.name)}
              onToggle={(event) => {
                const closed = !event.currentTarget.open
                if (closed === collapsed().includes(props.name)) return
                setCollapsed((current) =>
                  closed ? [...current, props.name] : current.filter((name) => name !== props.name),
                )
              }}
            >
              <summary>
                {groupLabel()[props.name]} · {items().length}
              </summary>
              <For each={items()}>{(row) => <Card row={row} />}</For>
            </details>
          </Show>
        )
      }
      return (
        <div
          class="wpq"
          data-preview={selected() ? "" : undefined}
          style={{
            "--wpq-width": width() ? `${width()}px` : undefined,
            "--wpq-min-list": `${minList}px`,
            "--wpq-min-preview": `${minPreview}px`,
          }}
        >
          <div
            ref={listPane}
            class="wpq-list"
            onPointerDown={cancelRestore}
            onKeyDown={cancelRestore}
            onWheel={cancelRestore}
          >
            <div
              class="wcp-resize"
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={ctx.t("prs.panel")}
              aria-valuemin={minList}
              aria-valuemax={maxList()}
              aria-valuenow={listWidth()}
              title={ctx.t("changes.resize")}
              onPointerDown={(event) => {
                if (event.button !== 0 || !event.isPrimary) return
                event.preventDefault()
                dragOffset = event.clientX - listPane.offsetWidth
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeList(event.clientX - dragOffset)
              }}
              onDblClick={() => setWidth(undefined)}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") resizeList(listPane.offsetWidth - 16)
                else if (event.key === "ArrowRight") resizeList(listPane.offsetWidth + 16)
                else if (event.key === "Enter") setWidth(undefined)
                else return
                event.preventDefault()
                event.stopPropagation()
              }}
            />
            <div class="wpq-controls">
              <div
                class="wpq-search"
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.isComposing || !(event.target instanceof HTMLInputElement)) return
                  const first = Array.from(
                    event.currentTarget.closest(".wpq-list")!.querySelectorAll<HTMLButtonElement>(".wpq-card"),
                  ).find((card) => card.checkVisibility())
                  if (!first) return
                  event.preventDefault()
                  first.click()
                }}
              >
                <ui.TextInput
                  type="search"
                  label={ctx.t("search")}
                  placeholder={ctx.t("prs.search")}
                  value={query()}
                  onInput={setQuery}
                />
                <div
                  class="wpq-sort"
                  onKeyDown={sortKeys}
                  onFocusOut={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSortOpen(false)
                  }}
                >
                  <button
                    ref={sortTrigger}
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={sortOpen()}
                    aria-label={`${ctx.t("messages.sort")}: ${sortLabels()[sort()]}`}
                    title={`${ctx.t("messages.sort")}: ${sortLabels()[sort()]}`}
                    onClick={() => setSortOpen((open) => !open)}
                  >
                    <ui.Icon name={sortIcons[sort()]} size="small" />
                  </button>
                  <Show when={sortOpen()}>
                    <div
                      class="wpr-menu"
                      role="menu"
                      aria-label={ctx.t("messages.sort")}
                      ref={(menu) =>
                        queueMicrotask(() =>
                          menu
                            .querySelector<HTMLButtonElement>('[aria-checked="true"]')
                            ?.focus({ preventScroll: true }),
                        )
                      }
                    >
                      <For each={["priority", "latest", "oldest"] as const}>
                        {(value) => (
                          <button
                            type="button"
                            class="wpr-merge-option"
                            role="menuitemradio"
                            tabIndex={-1}
                            aria-checked={sort() === value}
                            onClick={() => {
                              setSort(value)
                              closeSort()
                            }}
                          >
                            <ui.Icon name={sortIcons[value]} size="small" />
                            {sortLabels()[value]}
                            <span class="wts-spacer" />
                            <Show when={sort() === value}>
                              <ui.Icon name="check-small" size="small" />
                            </Show>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
                <ui.IconButton
                  icon="refresh"
                  size="small"
                  variant="ghost-muted"
                  busy={busy()}
                  label={ctx.t("prs.refresh")}
                  onClick={refresh}
                />
              </div>
              <div class="wpq-chips">
                <For each={available()}>
                  {(source) => {
                    const count = () => matches().filter((row) => row.sources.has(source)).length
                    return (
                      <button
                        type="button"
                        class="wpr-chip"
                        data-group={source === "requested" ? "you" : undefined}
                        data-empty={!count() ? "" : undefined}
                        aria-pressed={active().includes(source)}
                        onClick={() => toggle(source)}
                      >
                        <Show when={source === "requested"}>
                          <span class="wpr-chip-mark" />
                        </Show>
                        {labels()[source]}
                        <Show when={source !== "sprint" || sprint()?.status === "ok"}>
                          <span class="wpr-chip-count">{count()}</span>
                        </Show>
                      </button>
                    )
                  }}
                </For>
              </div>
            </div>
            <div
              class="wpq-scroll"
              ref={restoreList}
              onScroll={(event) => {
                const list = event.currentTarget
                if (pendingTop || !list.clientHeight || list.scrollTop === top) return
                top = list.scrollTop
                remember()
              }}
              onKeyDown={(event) => {
                if (
                  !["ArrowUp", "ArrowDown", "j", "k"].includes(event.key) ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.altKey
                )
                  return
                const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".wpq-card")).filter(
                  (card) => card.checkVisibility(),
                )
                const index = cards.indexOf(event.target as HTMLButtonElement)
                if (index < 0) return
                event.preventDefault()
                cards[index + (event.key === "ArrowUp" || event.key === "k" ? -1 : 1)]?.focus()
              }}
            >
              <div>
                <Show when={error()}>
                  {(message) => (
                    <div class="wts-pr-banner" role="alert">
                      <span class="wts-pr-banner-text">{message()}</span>
                      <Show when={includeSprint() && sprint()?.status === "needs-auth"}>
                        <LinearSignInControl />
                      </Show>
                    </div>
                  )}
                </Show>
                <Show
                  when={link()}
                  fallback={
                    <Show
                      when={listed().length}
                      fallback={
                        <Show when={!error()}>
                          <div class="wpq-empty">{busy() || !prs() ? ctx.t("prs.loading") : ctx.t("prs.noMatch")}</div>
                        </Show>
                      }
                    >
                      <Show
                        when={sort() === "priority"}
                        fallback={<For each={listed()}>{(row) => <Card row={row} />}</For>}
                      >
                        <For each={groups}>{(name) => <Group name={name} />}</For>
                      </Show>
                    </Show>
                  }
                >
                  {(target) => (
                    <button type="button" class="wpq-card" onClick={() => preview(target())}>
                      {target().repo} #{target().number}
                    </button>
                  )}
                </Show>
              </div>
            </div>
          </div>
          <div class="wpq-preview">
            <Show when={selected()} keyed fallback={<div class="wpq-empty">{ctx.t("prs.select")}</div>}>
              {(pr) => (
                <>
                  <div class="wpq-bar">
                    <button class="wpq-back" type="button" onClick={() => setSelected(undefined)}>
                      ‹ {ctx.t("prs.back")}
                    </button>
                    <span class="wts-spacer" />
                    <ui.Button variant="ghost" size="small" onClick={() => open(pr)}>
                      {ctx.t("prs.openTab")} ↗
                    </ui.Button>
                  </div>
                  <prPanel.View sessionID={props.sessionID} directory={props.directory} pr={pr} tabKey={queueKey} />
                </>
              )}
            </Show>
          </div>
        </div>
      )
    }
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
    const PrList = () => {
      const filter = prView
      watchPrLists(() => filter() === "sprint")
      const listed = () => (filter() === "requested" ? prs()?.requested : filter() === "mine" ? prs()?.prs : []) ?? []
      // One row per open linked PR, most recently updated first.
      const sprintRows = createMemo(() =>
        sprintTickets()
          .flatMap((ticket) => ticket.prs.map((pr) => ({ ticket, pr })))
          .sort((a, b) => b.pr.updated - a.pr.updated),
      )
      const visibleSprint = createMemo(() => {
        const needle = prQuery().trim().toLowerCase()
        if (!needle) return sprintRows()
        return sprintRows().filter(({ ticket, pr }) =>
          `${ticket.id} ${ticket.title} ${ticket.status} ${ticket.assignee ?? ""} ${pr.repo} #${pr.number} ${pr.title} ${pr.branch} ${pr.author ?? ""}`
            .toLowerCase()
            .includes(needle),
        )
      })
      const refresh = () => (filter() === "sprint" ? loadSprint(true) : loadPrs())
      const refreshing = () =>
        filter() === "sprint" ? sprintLoading() || (sprint()?.status === "ok" && !!sprint()?.refreshing) : prsLoading()
      const refreshError = () => (filter() === "sprint" ? sprintRefreshError() : prsRefreshError())
      const visible = createMemo(() => {
        const needle = prQuery().trim().toLowerCase()
        return listed().filter(
          (pr) =>
            !needle ||
            `${pr.repo} #${pr.number} ${pr.title} ${pr.branch} ${pr.author ?? ""}`.toLowerCase().includes(needle),
        )
      })
      const retry = () => (
        <ui.Button size="small" variant="ghost" disabled={refreshing()} onClick={() => void refresh()}>
          <Show when={refreshing()}>
            <span class="wts-spinner" aria-hidden="true" />
          </Show>
          {ctx.t("prs.retry")}
        </ui.Button>
      )
      const copyLogin = () => (
        <ui.Button
          size="small"
          variant="ghost"
          onClick={() =>
            void navigator.clipboard
              .writeText("gh auth login")
              .then(() => ctx.toast.show({ variant: "success", title: ctx.t("prs.copied") }))
          }
        >
          {ctx.t("prs.copyLogin")}
        </ui.Button>
      )
      const status = (): { message: JSX.Element; actions?: JSX.Element } | undefined => {
        const result = prs()
        if (!result)
          return {
            message: (
              <>
                <ui.Loader size="small" /> {ctx.t("prs.loading")}
              </>
            ),
          }
        if (result.status === "missing") return { message: ctx.t("prs.missing"), actions: retry() }
        if (result.status === "logged-out")
          return {
            message: ctx.t("prs.loggedOut"),
            actions: (
              <>
                {copyLogin()}
                {retry()}
              </>
            ),
          }
        if (result.status === "error")
          return {
            message: ctx.t("prs.failed", { message: result.message?.split("\n")[0] ?? "" }),
            actions: retry(),
          }
        if (filter() === "sprint") return sprintStatus()
        if (result.repos.length === 0) return { message: ctx.t("prs.noRepos") }
        if (listed().length === 0)
          return { message: ctx.t(filter() === "requested" ? "prs.noneRequested" : "prs.none") }
        if (visible().length === 0) return { message: ctx.t("prs.noMatch"), actions: <ClearSearch set={setPrQuery} /> }
        return undefined
      }
      const sprintStatus = (): { message: JSX.Element; actions?: JSX.Element } | undefined => {
        const result = sprint()
        if (!result)
          return {
            message: (
              <>
                <ui.Loader size="small" /> {ctx.t("prs.sprintLoading")}
              </>
            ),
          }
        if (result.status === "unavailable") return { message: ctx.t("prs.sprintUnavailable"), actions: retry() }
        if (result.status === "needs-auth")
          return {
            message: ctx.t("prs.sprintNeedsAuth"),
            actions: (
              <Show
                when={linearSignIn()}
                fallback={
                  <>
                    {<LinearSignInControl />}
                    {retry()}
                  </>
                }
              >
                <LinearSignInControl />
              </Show>
            ),
          }
        if (result.status === "missing") return { message: ctx.t("prs.missing"), actions: retry() }
        if (result.status === "logged-out")
          return {
            message: ctx.t("prs.loggedOut"),
            actions: (
              <>
                {copyLogin()}
                {retry()}
              </>
            ),
          }
        if (result.status === "error")
          return {
            message: ctx.t("prs.sprintFailed", { message: result.message?.split("\n")[0] ?? "" }),
            actions: retry(),
          }
        if (result.cycles.length === 0) return { message: ctx.t("prs.sprintNoCycles") }
        if (sprintRows().length === 0) return { message: ctx.t("prs.sprintNone") }
        if (visibleSprint().length === 0)
          return { message: ctx.t("prs.noMatch"), actions: <ClearSearch set={setPrQuery} /> }
        return undefined
      }
      const sprintCycles = () => {
        const cycles = (sprint()?.cycles ?? []).filter((cycle) => !hiddenTeamKeys().has(cycle.team))
        if (cycles.length === 0) return ""
        const ends = Math.min(...cycles.map((cycle) => cycle.endsAt))
        return ctx.t("prs.sprintCycles", {
          cycles: cycles.map((cycle) => `${cycle.team} ${cycle.name}`.trim()).join(", "),
          date: new Date(ends).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        })
      }
      const updated = () => {
        const at = filter() === "sprint" ? sprintLoadedAt() : prsLoadedAt()
        if (!at) return ""
        const time = relativeTime(at, labelNow())
        return time === "now" ? ctx.t("prs.updatedNow") : ctx.t("prs.updated", { time })
      }
      // Your own PR leads with the sidebar's PR mark; the tooltip is the sidebar's card.
      const MinePrMark = (props: { pr: PullRequest }) => {
        const listed = () => listedBranchPr(props.pr)
        return (
          <ui.Tooltip value={<PrTooltip pr={listed().pr} directory={listed().directory} />}>
            <span
              class={`wts-pr-lead wts-branch-pr-${listed().pr.state}`}
              role="img"
              aria-label={prSummary(listed().pr, listed().directory)}
            >
              <PrMark pr={listed().pr} />
            </span>
          </ui.Tooltip>
        )
      }
      // The user's own PR opens as in Mine and anyone else's as in Review requested.
      const openSprintPr = (pr: SprintPullRequest) => {
        if ((prs()?.prs ?? []).some((mine) => prKey(mine) === prKey(pr))) return void openPr(pr)
        openRequestedPr(pr)
      }
      const SprintRow = (props: { ticket: SprintTicket; pr: SprintPullRequest }) => {
        const pr = () => props.pr
        return (
          <button
            type="button"
            role="option"
            class="wts-row wts-pr-row wts-sprint-row"
            title={`${props.ticket.id} · ${pr().repo} #${pr().number}`}
            onClick={() => openSprintPr(pr())}
            onContextMenu={(event) =>
              openMenu(event, [
                {
                  label: ctx.t("prs.openTicket", { id: props.ticket.id }),
                  run: () => ctx.system.openExternal(props.ticket.url),
                },
                { label: ctx.t("agentPr.github"), run: () => ctx.system.openExternal(pr().url) },
              ])
            }
          >
            <ReviewPrMark pr={pr()} review={pr().review} />
            <span class="wts-stack">
              <ScrollingText text={props.ticket.title} ellipsis="end" />
              <span class="wts-subtext wts-pr-line">
                <span class="wts-sprint-ticket">{props.ticket.id}</span>
                <span class="wts-sprint-status" data-state={props.ticket.statusType}>
                  {props.ticket.status}
                </span>
                <span>
                  {pr().repo.split("/").pop()} #{pr().number}
                </span>
                <Show when={props.ticket.assignee}>{(assignee) => <span>{assignee()}</span>}</Show>
              </span>
            </span>
            <PrUpdated updated={pr().updated} />
          </button>
        )
      }
      return (
        <div class="wts">
          <div class="wts-search">
            <ui.TextInput
              type="search"
              label={ctx.t("search")}
              placeholder={ctx.t("prs.search")}
              value={prQuery()}
              onInput={setPrQuery}
            />
          </div>
          {/* Until a list has loaded, the empty state's spinner or Retry stands in for the bar. */}
          <Show when={prs()?.status === "ok"}>
            <div class="wts-pr-bar">
              <Show when={prSegments().length > 1}>
                <span class="wts-pr-seg" role="radiogroup" aria-label={ctx.t("dialog.prs")}>
                  <For each={prSegments()}>
                    {(value) => (
                      <button
                        type="button"
                        role="radio"
                        class="wts-pr-seg-item"
                        aria-checked={filter() === value}
                        onClick={() => setPrFilter(value)}
                      >
                        {ctx.t(value === "mine" ? "prs.mine" : value === "requested" ? "prs.requested" : "prs.sprint")}
                        {/* The Sprint list isn't loaded until it's picked, so it has no count before then. */}
                        <Show when={value !== "sprint" || sprint()?.status === "ok"}>
                          <span class="wts-pr-seg-count">
                            {value === "sprint"
                              ? sprintRows().length
                              : ((value === "mine" ? prs()?.prs : prs()?.requested)?.length ?? 0)}
                          </span>
                        </Show>
                      </button>
                    )}
                  </For>
                </span>
              </Show>
              <span class="wts-spacer" />
              <Show when={ctx.sessions.current()}>
                <ui.Tooltip value={ctx.t("prs.openPanel")}>
                  <ui.IconButton
                    icon={ctx.icons.expandH}
                    size="small"
                    variant="ghost-muted"
                    label={ctx.t("prs.openPanel")}
                    onClick={openQueue}
                  />
                </ui.Tooltip>
              </Show>
              <span
                class="wts-muted wts-pr-updated"
                title={filter() === "sprint" ? sprintCycles() : ctx.plural("prs.repos", prs()?.repos.length ?? 0)}
              >
                {updated()}
              </span>
              <ui.Tooltip value={ctx.t("prs.refresh")}>
                <ui.IconButton
                  icon="refresh"
                  size="small"
                  variant="ghost-muted"
                  busy={refreshing()}
                  label={ctx.t("prs.refresh")}
                  onClick={() => void refresh()}
                />
              </ui.Tooltip>
            </div>
          </Show>
          <Show when={refreshError() !== undefined && prs()?.status === "ok"}>
            <div class="wts-pr-banner" role="alert">
              <span class="wts-pr-banner-text">{ctx.t("prs.refreshFailed", { message: refreshError() ?? "" })}</span>
              {retry()}
            </div>
          </Show>
          <Show when={pastedLink()}>
            {(link) => (
              <Show when={link().known !== false} fallback={<RemoteLinkRow link={link()} />}>
                <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.prs")}>
                  <button
                    type="button"
                    role="option"
                    class="wts-row wts-pr-row"
                    disabled={
                      linkBusy() ||
                      link().known === undefined ||
                      (!!linkItem(link().url) && linkItem(link().url)?.state !== "open")
                    }
                    data-closed={linkItem(link().url) && linkItem(link().url)?.state !== "open" ? "" : undefined}
                    onClick={() => void reviewLink(link())}
                  >
                    <span class="wts-stack">
                      <span class="wts-label">
                        {ctx.t(linkBusy() ? "prs.linkOpening" : "prs.linkReview", { number: link().number })}
                        <Show when={linkItem(link().url)}>
                          {(item) => <span class="wts-pr-link-title">{item().title}</span>}
                        </Show>
                        <Show when={linkLoading(link())}>
                          <span class="wts-spinner wts-pr-link-spinner" aria-label={ctx.t("prs.linkChecking")} />
                        </Show>
                      </span>
                      <span class="wts-subtext wts-pr-line">
                        <span>{link().repo}</span>
                        <Show when={linkItem(link().url)?.state !== "open" && linkItem(link().url)}>
                          {(item) => (
                            <span class="wts-pr-state" data-state={item().state}>
                              {ctx.t(item().state === "merged" ? "review.merged" : "review.closed")}
                            </span>
                          )}
                        </Show>
                        <Show when={linkItem(link().url)?.state !== "open" && linkItem(link().url)}>
                          {(item) => (
                            <span>{ctx.t(item().state === "merged" ? "review.mergedHint" : "review.closedHint")}</span>
                          )}
                        </Show>
                      </span>
                    </span>
                  </button>
                </div>
              </Show>
            )}
          </Show>
          <Show
            when={!status() && !pastedLink()}
            fallback={
              <Show when={!pastedLink()}>
                <EmptyState actions={status()?.actions}>{status()?.message}</EmptyState>
              </Show>
            }
          >
            <Show
              when={filter() !== "sprint"}
              fallback={
                <div class="wts-list wts-active-list wts-pr-list" role="listbox" aria-label={ctx.t("prs.sprint")}>
                  <For each={visibleSprint()}>{(row) => <SprintRow ticket={row.ticket} pr={row.pr} />}</For>
                </div>
              }
            >
              <div class="wts-list wts-active-list wts-pr-list" role="listbox" aria-label={ctx.t("dialog.prs")}>
                <For each={visible()}>
                  {(pr) => (
                    <button
                      type="button"
                      role="option"
                      class="wts-row wts-pr-row"
                      title={`${pr.repo} #${pr.number}`}
                      onClick={() => {
                        if (filter() === "requested") return openRequestedPr(pr)
                        void openPr(pr)
                      }}
                    >
                      <Show when={filter() === "mine"} fallback={<ReviewPrMark pr={pr} review={pr.review} />}>
                        <MinePrMark pr={pr} />
                      </Show>
                      <span class="wts-stack">
                        <ScrollingText text={pr.title} ellipsis="end" />
                        <span class="wts-subtext wts-pr-line">
                          <span>
                            {pr.repo.split("/").pop()} #{pr.number}
                          </span>
                          <Show when={filter() === "requested" && pr.author}>
                            {(author) => <span>{ctx.t("prs.by", { author: author() })}</span>}
                          </Show>
                        </span>
                      </span>
                      <PrUpdated updated={pr.updated} />
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      )
    }

    type HintLabel =
      | "hints.messages"
      | "hints.preview"
      | "hints.scope"
      | "hints.tabs"
      | "hints.tabVisibility"
      | "hints.jump"
      | "hints.move"
      | "hints.open"
      | "hints.create"
      | "hints.menu"
      | "hints.search"
      | "hints.close"
      | "hints.back"
      | "hints.review"
      | "hints.moveHere"
      | "hints.choosePr"
      | "hints.prFilter"
      | "hints.noCheckout"
      | "hints.askAlias"
    // An optional second set of keys does the same thing, shown as "keys / other keys".
    type Hint = [readonly string[], HintLabel, (readonly string[])?]
    const noCheckoutHint = (): Hint => [[isMac ? "⇧" : "Shift", "↵"], "hints.noCheckout", [isMac ? "⌥" : "Alt", "↵"]]
    // The pop-up's keyboard shortcuts: all of them in the keyboard button's tooltip, the essentials in the footer.
    const hintList = (essentials = false): Hint[] => {
      if (moveStep())
        return [
          [["↑", "↓"], "hints.move"],
          [["↵"], "hints.moveHere"],
          [["esc"], moveOpenedPopup() ? "hints.close" : "hints.back"],
        ]
      const step = reviewStep()
      if (step)
        return [
          [["↑", "↓"], "hints.move"],
          [["↵"], "hints.review"],
          ...(step.candidates.some((item) => item.onBranch) ? [] : [noCheckoutHint()]),
          [["esc"], reviewOpenedPopup() ? "hints.close" : "hints.back"],
        ]
      if (prStep())
        return [
          [["↑", "↓"], "hints.move"],
          [["↵"], "hints.choosePr"],
          [["esc"], prStepOpenedPopup() ? "hints.close" : "hints.back"],
        ]
      if (aliasFolder())
        return [
          [["↑", "↓"], "hints.move"],
          [["↵"], "hints.create"],
          [["esc"], aliasOpenedPopup() ? "hints.close" : "hints.back"],
        ]
      const tabs: Hint = [["⇥"], "hints.tabs"]
      const move: Hint = [["↑", "↓"], "hints.move"]
      const open: Hint = [["↵"], "hints.open"]
      const actions: Hint = [ctx.keybinds.keys("mod+."), "hints.menu"]
      const prFilterKeys: Hint[] =
        dialogTab() === "prs" && prSegments().length > 1 ? [[["←", "→"], "hints.prFilter"]] : []
      const askAlias: Hint[] =
        dialogTab() === "new" && canAskAlias("popup") ? [[[isMac ? "⌥" : "Alt", "↵"], "hints.askAlias"]] : []
      if (essentials) return [tabs, ...prFilterKeys, move, open, ...askAlias, actions]
      return [
        tabs,
        [[...ctx.keybinds.keys("mod+1").slice(0, -1), `1–${DIALOG_TABS.length}`], "hints.jump"],
        [["F6"], "hints.tabVisibility"],
        ...prFilterKeys,
        move,
        open,
        ...askAlias,
        actions,
        [ctx.keybinds.keys("mod+f"), "hints.search"],
        ...(dialogTab() === "all" ? [[[isMac ? "⌥" : "Alt", "↵"], "hints.messages"] as Hint] : []),
        ...(dialogTab() === "messages"
          ? ([
              [["→", "←"], "hints.preview"],
              [[isMac ? "⌥" : "Alt", "P"], "hints.scope"],
            ] as Hint[])
          : []),
        [["esc"], "hints.back"],
        [ctx.keybinds.keys("mod+w"), "hints.close"],
      ]
    }
    const HintItems = (props: { essentials?: boolean }) => (
      <For each={hintList(props.essentials)}>
        {([keys, label, other]) => (
          <span class="wts-hint">
            <ui.Keybind keys={[...keys]} />
            <Show when={other}>
              {(alternative) => (
                <>
                  /<ui.Keybind keys={[...alternative()]} />
                </>
              )}
            </Show>
            {ctx.t(label)}
          </span>
        )}
      </For>
    )
    const KeyHints = () => (
      <ui.Tooltip
        placement="bottom"
        value={
          <div class="wts-hints">
            <HintItems />
          </div>
        }
      >
        <ui.IconButton icon={ctx.icons.keyboard} size="small" variant="ghost-muted" label={ctx.t("hints.title")} />
      </ui.Tooltip>
    )
    // Shown until the keyboard has been used in the pop-up POPUP_HINT_USES times, then only the tooltip remains.
    const HintFooter = () => (
      <Show when={stores.popupHints.value.uses < POPUP_HINT_USES}>
        <div class="wts-hint-footer">
          <HintItems essentials />
          <button type="button" class="wts-hint-hide" onClick={() => stores.popupHints.set({ uses: POPUP_HINT_USES })}>
            {ctx.t("hints.hide")}
          </button>
        </div>
      </Show>
    )

    const [dialogSelection, setDialogTabSignal] = createSignal<{ tab: DialogTab; direct?: boolean }>({ tab: "all" })
    const dialogTab = () => dialogSelection().tab
    const setDialogTab = (tab: DialogTab) => {
      if (!visibleTabs().includes(tab)) return
      setDialogTabSignal({ tab })
      if (stores.popupLast.value.tab !== tab) stores.popupLast.set({ tab })
    }
    const TabVisibility = () => (
      <ui.Dialog title={ctx.t("dialog.tabVisibility")} description={ctx.t("dialog.tabVisibilityDescription")}>
        <div class="wts-tab-visibility">
          <For each={DIALOG_TABS}>
            {(tab) => (
              <ui.Switch
                label={ctx.t(`dialog.${tab}`)}
                checked={visibleTabs().includes(tab)}
                disabled={visibleTabs().length === 1 && visibleTabs()[0] === tab}
                onChange={(shown) => {
                  const tabs = visibleTabs()
                  if (!shown && tabs.length === 1 && tabs[0] === tab) return
                  stores.popupTabVisibility.set({
                    hidden: DIALOG_TABS.filter((item) => (item === tab ? !shown : !tabs.includes(item))),
                  })
                }}
              />
            )}
          </For>
        </div>
      </ui.Dialog>
    )
    const tabQuery = (tab: DialogTab): [() => string, (value: string) => void] =>
      tab === "all"
        ? [dialogQuery, setDialogQuery]
        : tab === "active"
          ? [activeQuery, setActiveQuery]
          : tab === "new"
            ? [newQuery, setNewQuery]
            : tab === "prs"
              ? [prQuery, setPrQuery]
              : [messagesQuery, setMessagesQuery]
    let dialog: { close(): void } | undefined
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
      const ghWorks = prs()?.status === "ok" || (prs() === undefined && !branchPrsDisabled)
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
            menuFromKeyboard = true
            highlighted.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: rect.left + 24,
                clientY: rect.bottom,
              }),
            )
            menuFromKeyboard = false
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

    ctx.add(Slot, { at: "window.bottom", render: () => <ContextMenu /> })

    const PROMPT_NAMES = {
      "changes.explainPrompt": "prompts.name.explain",
      "changes.commitDraftPrompt": "prompts.name.commitDraft",
      "text.polishPrompt": "prompts.name.polish",
      "pr.askPrompt": "prompts.name.askReview",
      "pr.fixPrompt": "prompts.name.fixReview",
      "pr.fixCiPrompt": "prompts.name.fixCi",
      "pr.updateBasePrompt": "prompts.name.updateBase",
      "fix.actionPrompt": "prompts.name.fixAction",
      "fix.stashedPrompt": "prompts.name.fixStashed",
      "fix.reapplyPrompt": "prompts.name.fixReapply",
      "git.maintenancePrompt": "prompts.name.maintenance",
    } as const satisfies Record<PromptKey, string>
    const PROMPT_WHERE = {
      "changes.explainPrompt": "prompts.where.explain",
      "changes.commitDraftPrompt": "prompts.where.commitDraft",
      "text.polishPrompt": "prompts.where.polish",
      "pr.askPrompt": "prompts.where.askReview",
      "pr.fixPrompt": "prompts.where.fixReview",
      "pr.fixCiPrompt": "prompts.where.fixCi",
      "pr.updateBasePrompt": "prompts.where.updateBase",
      "fix.actionPrompt": "prompts.where.fixAction",
      "fix.stashedPrompt": "prompts.where.fixStashed",
      "fix.reapplyPrompt": "prompts.where.fixReapply",
      "git.maintenancePrompt": "prompts.where.maintenance",
    } as const satisfies Record<PromptKey, string>

    // Starts from the user's version or the default; saving the default text (or nothing) goes back to the default.
    const editPrompt = (key: PromptKey) => {
      const spec = EDITABLE_PROMPTS.find((item) => item.key === key)
      const [text, setText] = createSignal(customPrompt(key) ?? defaultPrompt(key))
      ctx.dialogs.open((handle) => (
        <ui.Dialog
          title={ctx.t("prompts.editTitle", { name: ctx.t(PROMPT_NAMES[key]) })}
          size="large"
          footer={
            <>
              <ui.Button variant="ghost" onClick={() => setText(defaultPrompt(key))}>
                {ctx.t("prompts.reset")}
              </ui.Button>
              <span class="wts-spacer-flex" />
              <ui.Button variant="ghost" onClick={handle.close}>
                {ctx.t("prompts.cancel")}
              </ui.Button>
              <ui.Button
                variant="submit"
                onClick={() => {
                  setPrompt(key, text())
                  handle.close()
                }}
              >
                {ctx.t("prompts.save")}
              </ui.Button>
            </>
          }
        >
          <div class="wts-prompt-editor">
            <p class="wts-prompt-note">{ctx.t(PROMPT_WHERE[key])}</p>
            <Show when={defaultChanged(key)}>
              <p class="wts-prompt-note wts-prompt-outdated">{ctx.t("prompts.defaultChangedNote")}</p>
            </Show>
            <textarea
              class="wts-prompt-input"
              aria-label={ctx.t(PROMPT_NAMES[key])}
              value={text()}
              rows={10}
              autofocus
              onInput={(event) => setText(event.currentTarget.value)}
            />
            <p class="wts-prompt-note">
              {spec?.vars.length
                ? ctx.t("prompts.vars", { vars: spec.vars.map((name) => `{{${name}}}`).join(", ") })
                : ctx.t("prompts.noVars")}{" "}
              {ctx.t(
                key === "text.polishPrompt"
                  ? "polish.context"
                  : key === "changes.commitDraftPrompt"
                    ? "prompts.commitContext"
                    : key.startsWith("fix.")
                      ? "prompts.fixContext"
                      : "prompts.context",
              )}
            </p>
          </div>
        </ui.Dialog>
      ))
    }

    // Which MCP server and sign-in Loom reaches Linear through, and who that is in Linear.
    const LinearAccountRow = () => {
      createEffect(() => {
        linearAuthVersion()
        void loadLinearAuth()
      })
      const method = (auth: LinearAuth) =>
        auth.method === "env"
          ? ctx.t("settings.linearMethod.env", { name: auth.account ?? "" })
          : auth.method
            ? ctx.t(`settings.linearMethod.${auth.method}`)
            : ctx.t("settings.linearMethod.none")
      const description = () => {
        const auth = linearAuthInfo()
        if (!auth) return ctx.t("settings.linearAuthLoading")
        const server = auth.server ?? ""
        if (auth.status === "none") return ctx.t("settings.linearUnavailable")
        if (auth.status === "needs_auth") return ctx.t("settings.linearAuth.needsAuth", { server })
        if (auth.status === "pending") return ctx.t("settings.linearAuth.pending", { server })
        if (auth.status === "disabled") return ctx.t("settings.linearAuth.disabled", { server })
        if (auth.status === "failed")
          return ctx.t("settings.linearAuth.failed", { server, message: auth.message?.split("\n")[0] ?? "" })
        const viewer = auth.viewer
          ? ctx.t("settings.linearAuth.viewer", {
              viewer: auth.viewer.email ? `${auth.viewer.name} (${auth.viewer.email})` : auth.viewer.name,
            })
          : ""
        // A credential label that only repeats the server's name says nothing new.
        const credential =
          auth.account && auth.method !== "env" && auth.account !== server
            ? ctx.t("settings.linearAuth.credential", { account: auth.account })
            : ""
        return [viewer, ctx.t("settings.linearAuth.connected", { server, method: method(auth) }), credential]
          .filter(Boolean)
          .join(" ")
      }
      return (
        <ui.SettingsRow id="linear-account" title={ctx.t("settings.linearAccount")} description={description()}>
          <Show when={linearAuthInfo()?.canSignIn || linearSignIn()}>
            <LinearSignInControl again={linearAuthInfo()?.status === "connected"} />
          </Show>
        </ui.SettingsRow>
      )
    }

    // The user's Linear teams, listed afresh when Settings or the teams dialog opens, showing the last list meanwhile.
    type TeamsState = { status: "loading" | "ok" | "unavailable" } | { status: "error"; message: string }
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

    const LinearTeamsDialog = () => (
      <ui.Dialog title={ctx.t("settings.linearTeams")} description={ctx.t("settings.linearTeamsDescription")}>
        <div class="wts-linear-teams">
          <Show when={teamsMessage()}>{(message) => <p class="wts-muted">{message()}</p>}</Show>
          <Show when={teamsState().status !== "unavailable"}>
            <For each={sortedTeams()}>
              {(team) => (
                // A <label> here would hand the switch's click back to it, toggling it twice.
                <div class="wts-linear-team">
                  <span class="wts-stack">
                    <span class="wts-label">{team.name}</span>
                    <span class="wts-subtext">
                      {team.cycle
                        ? ctx.t("settings.linearTeamCycle", { key: team.key, cycle: team.cycle })
                        : ctx.t("settings.linearTeamNoCycle", { key: team.key })}
                    </span>
                  </span>
                  <ui.Switch
                    label={team.name}
                    hideLabel
                    checked={!stores.sprintTeams.value.hidden.includes(team.id)}
                    onChange={(shown) => setTeamShown(team.id, shown)}
                  />
                </div>
              )}
            </For>
          </Show>
          <div class="wts-linear-teams-foot">
            <ui.Button
              size="small"
              variant="ghost"
              disabled={teamsState().status === "loading"}
              onClick={() => void loadLinearTeams(true)}
            >
              <Show when={teamsState().status === "loading"}>
                <span class="wts-spinner" aria-hidden="true" />
              </Show>
              {ctx.t("settings.linearTeamsRefresh")}
            </ui.Button>
          </div>
        </div>
      </ui.Dialog>
    )
    let teamsDialog: { close(): void } | undefined
    const openLinearTeams = () => {
      teamsDialog ??= ctx.dialogs.open(() => {
        onCleanup(() => (teamsDialog = undefined))
        return <LinearTeamsDialog />
      })
    }

    // One row in Settings: how many teams are shown, with the choice in a dialog.
    const LinearTeamsRow = () => {
      createEffect(() => {
        linearAuthVersion()
        void loadLinearTeams(true)
      })
      const summary = () => {
        const teams = sortedTeams()
        const hidden = new Set(stores.sprintTeams.value.hidden)
        return ctx.t("settings.linearTeamsSummary", {
          shown: teams.filter((team) => !hidden.has(team.id)).length,
          total: teams.length,
        })
      }
      return (
        <ui.SettingsRow
          id="linear-teams"
          title={ctx.t("settings.linearTeams")}
          description={teamsMessage() ?? summary()}
        >
          <ui.Button
            size="small"
            variant="ghost"
            disabled={teamsState().status === "unavailable" || !linearTeamList()?.length}
            onClick={openLinearTeams}
          >
            {ctx.t("settings.linearTeamsChoose")}
          </ui.Button>
        </ui.SettingsRow>
      )
    }

    // Installs the macOS Quick Action behind Services › Review PR in Loom; hidden when the server isn't on macOS.
    const QuickActionRow = () => {
      const [status, setStatus] = createSignal<{ supported: boolean; installed: boolean }>()
      const [busy, setBusy] = createSignal(false)
      createEffect(() => {
        const rpc = gitRpc()
        if (!rpc) return
        void rpc
          .quickActionStatus({})
          .then((value) => setStatus(value as { supported: boolean; installed: boolean }))
          .catch(() => setStatus(undefined))
      })
      const install = async () => {
        const rpc = gitRpc()
        if (!rpc || busy()) return
        setBusy(true)
        try {
          const result = (await rpc.installQuickAction({})) as { ok: boolean; output: string }
          if (!result.ok) throw new Error(result.output)
          setStatus({ supported: true, installed: true })
          ctx.toast.show({
            variant: "success",
            title: ctx.t("settings.quickActionDone"),
            description: ctx.t("settings.quickActionDoneDescription"),
          })
        } catch (cause) {
          ctx.toast.show({
            variant: "error",
            title: ctx.t("settings.quickActionFailed"),
            description: cause instanceof Error ? cause.message : String(cause),
          })
        } finally {
          setBusy(false)
        }
      }
      return (
        <Show when={status()?.supported}>
          <ui.SettingsRow
            id="quick-action"
            title={ctx.t("settings.quickAction")}
            description={ctx.t("settings.quickActionDescription")}
          >
            <ui.Button size="small" variant="ghost" disabled={busy()} onClick={() => void install()}>
              <Show when={busy()}>
                <span class="wts-spinner" aria-hidden="true" />
              </Show>
              {ctx.t(status()?.installed ? "settings.quickActionReinstall" : "settings.quickActionInstall")}
            </ui.Button>
          </ui.SettingsRow>
        </Show>
      )
    }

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
    const showGitWatcherSetup = () =>
      ctx.dialogs.open(() => {
        const [info, setInfo] = createSignal<GitInfo>()
        const [refreshInfo, setRefreshInfo] = createSignal(0)
        const [refreshing, setRefreshing] = createSignal(false)
        const [query, setQuery] = createSignal("")
        const activity = createMemo(() => {
          now()
          return gitActivity()
        })
        const activityOf = (directory: string) => activity().get(directory) ?? "idle"
        const folderSummary = () => {
          const active = activity().size
          return ctx.t("settings.gitWatcherSummary", { active, idle: gitDirectories().length - active })
        }
        const folders = createMemo(() => {
          const needle = query().trim().toLowerCase()
          const priority = (directory: string) => GIT_FOLDER_PRIORITY[activityOf(directory)]
          return gitDirectories()
            .filter((directory) => directory.toLowerCase().includes(needle))
            .sort((a, b) => priority(b) - priority(a))
        })
        createEffect(
          on([() => server()?.client, refreshInfo], ([client]) => {
            if (!client) {
              setInfo({})
              return
            }
            const request = new AbortController()
            onCleanup(() => request.abort())
            void client
              .rpc(Loom)
              .gitInfo({}, { signal: request.signal })
              .then(
                (result) => !request.signal.aborted && setInfo(result as GitInfo),
                () => !request.signal.aborted && setInfo({}),
              )
          }),
        )
        const unavailable = () => ctx.t("settings.gitWatcherUnavailable")
        const missingInfo = () => (info() ? unavailable() : ctx.t("settings.gitWatcherChecking"))
        const refresh = async () => {
          const ref = server()
          if (!ref || refreshing()) return
          setRefreshInfo((value) => value + 1)
          const directories = gitDirectories()
          if (directories.length === 0) return
          setRefreshing(true)
          try {
            const succeeded = await readGitBatches(ref, directories, {
              fresh: true,
              urgent: true,
              refreshWatcher: true,
            })
            if (!succeeded) ctx.toast.show({ variant: "error", title: ctx.t("settings.gitWatcherRefreshFailed") })
          } finally {
            setRefreshing(false)
          }
        }
        const copy = async (command: string) => {
          try {
            await ctx.system.copy(command)
            ctx.toast.show({ title: ctx.t("changes.copied") })
          } catch {
            ctx.toast.show({ variant: "error", title: ctx.t("settings.gitWatcherCopyFailed") })
          }
        }
        const duration = (check: GitCheck) => ctx.t("settings.gitWatcherDuration", { duration: check.durationMs })
        const support = () => info()?.watcherSupported
        return (
          <ui.Dialog
            size="large"
            title={ctx.t("settings.gitWatcher")}
            description={ctx.t("settings.gitWatcherDescription")}
          >
            <div class="wts-git-watcher">
              <div class="wts-git-diagnostics">
                <div class="wts-git-runtime">
                  <span class="wts-git-runtime-icon" aria-hidden="true">
                    <ui.Icon name="branch" size="small" />
                  </span>
                  <dl>
                    <div>
                      <dt>{ctx.t("settings.gitWatcherGit")}</dt>
                      <dd>
                        <strong>
                          <Show when={info()?.version} fallback={missingInfo()}>
                            {(version) => ctx.t("settings.gitWatcherVersion", { version: version() })}
                          </Show>
                        </strong>
                        <Show when={info()?.executable}>
                          {(executable) => <code class="wts-git-detail">{executable()}</code>}
                        </Show>
                      </dd>
                    </div>
                    <div>
                      <dt>{ctx.t("settings.gitWatcherSupport")}</dt>
                      <dd>
                        <span class="wts-git-badge" data-tone={support() ? "good" : "muted"}>
                          {support() === undefined
                            ? missingInfo()
                            : ctx.t(support() ? "settings.gitWatcherSupported" : "settings.gitWatcherUnsupported")}
                        </span>
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>
              <section class="wts-git-folders">
                <div class="wts-git-toolbar">
                  <div>
                    <h3>{ctx.t("settings.gitWatcherFolders")}</h3>
                    <span class="wts-git-detail">{folderSummary()}</span>
                  </div>
                  <div class="wts-git-actions">
                    <Show when={gitDirectories().length > 1}>
                      <ui.TextInput
                        type="search"
                        label={ctx.t("settings.gitWatcherFilter")}
                        placeholder={ctx.t("settings.gitWatcherFilter")}
                        value={query()}
                        onInput={setQuery}
                      />
                    </Show>
                    <ui.Button size="small" variant="neutral" disabled={refreshing() || !server()} onClick={refresh}>
                      <span aria-live="polite">
                        {ctx.t(refreshing() ? "settings.gitWatcherRefreshing" : "settings.gitWatcherRefresh")}
                      </span>
                    </ui.Button>
                  </div>
                </div>
                <Show
                  when={folders().length > 0}
                  fallback={
                    <p class="wts-git-empty" role="status">
                      {ctx.t(gitDirectories().length ? "settings.gitWatcherNoMatch" : "settings.gitWatcherEmpty")}
                    </p>
                  }
                >
                  <div class="wts-git-checks">
                    <table aria-label={ctx.t("settings.gitWatcher")}>
                      <thead>
                        <tr>
                          <th scope="col">{ctx.t("settings.gitWatcherFolder")}</th>
                          <th scope="col">{ctx.t("settings.gitWatcherInterval")}</th>
                          <th scope="col">{ctx.t("settings.gitWatcherLastCheck")}</th>
                          <th scope="col">{ctx.t("settings.gitWatcherColumn")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={folders()}>
                          {(directory) => (
                            <tr data-current={activityOf(directory) === "current"}>
                              <th scope="row" title={directory}>
                                {basename(directory)}
                              </th>
                              <td>
                                <strong>
                                  {ctx.t("settings.gitWatcherSeconds", {
                                    seconds: gitRefreshInterval(directory, activityOf(directory)) / 1000,
                                  })}
                                </strong>
                                <span class="wts-git-detail">
                                  {gitCheckFailed(directory) && activityOf(directory) !== "idle"
                                    ? ctx.t("settings.gitWatcherRetry", {
                                        activity: ctx.t(`settings.gitWatcher.activity.${activityOf(directory)}`),
                                      })
                                    : ctx.t(`settings.gitWatcher.activity.${activityOf(directory)}`)}
                                </span>
                              </td>
                              <td>
                                <Show
                                  when={gitChecks[directory]}
                                  fallback={
                                    <span class="wts-git-detail">{ctx.t("settings.gitWatcherNotChecked")}</span>
                                  }
                                >
                                  {(check) => (
                                    <>
                                      <Show
                                        when={gitCheckFailed(directory)}
                                        fallback={<strong>{duration(check())}</strong>}
                                      >
                                        <span class="wts-git-badge" data-tone="attention">
                                          {ctx.t("settings.gitWatcherCheckFailed")}
                                        </span>
                                      </Show>
                                      <span class="wts-git-detail">
                                        {gitCheckFailed(directory) ? `${duration(check())} · ` : ""}
                                        {gitCheckAge(check().checkedAt)}
                                      </span>
                                    </>
                                  )}
                                </Show>
                              </td>
                              <td>
                                <Show
                                  when={gitChecks[directory]?.watcher}
                                  fallback={
                                    <Show when={gitChecks[directory]} fallback={<span class="wts-git-detail">—</span>}>
                                      <span class="wts-git-badge">{unavailable()}</span>
                                    </Show>
                                  }
                                >
                                  {(watcher) => <WatcherState watcher={watcher()} />}
                                </Show>
                              </td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                </Show>
                <details class="wts-git-policy">
                  <summary>{ctx.t("settings.gitWatcherPolicy")}</summary>
                  <p>{ctx.t("settings.gitWatcherPolling")}</p>
                </details>
              </section>
              <details class="wts-git-setup">
                <summary>{ctx.t("settings.gitWatcherOptional")}</summary>
                <section>
                  <h4>{ctx.t("settings.gitWatcherSetupTitle")}</h4>
                  <p>{ctx.t("settings.gitWatcherCommands")}</p>
                  <div class="wts-git-command">
                    <pre class="wts-git-log">{GIT_WATCHER_SETUP}</pre>
                    <ui.Button size="small" variant="ghost" onClick={() => void copy(GIT_WATCHER_SETUP)}>
                      {ctx.t("settings.gitWatcherCopy")}
                    </ui.Button>
                  </div>
                  <p>{ctx.t("settings.gitWatcherStart", { command: "git status" })}</p>
                </section>
                <section>
                  <h4>{ctx.t("settings.gitWatcherCacheTitle")}</h4>
                  <p>{ctx.t("settings.gitWatcherCache")}</p>
                  <div class="wts-git-command">
                    <pre class="wts-git-log">{GIT_UNTRACKED_CACHE_SETUP}</pre>
                    <ui.Button size="small" variant="ghost" onClick={() => void copy(GIT_UNTRACKED_CACHE_SETUP)}>
                      {ctx.t("settings.gitWatcherCopyCache")}
                    </ui.Button>
                  </div>
                </section>
              </details>
            </div>
          </ui.Dialog>
        )
      })

    ctx.add(SettingsPage, {
      id: "settings",
      title: ctx.t("settings.title"),
      icon: "sessions-stack",
      entries: [
        {
          id: "changelog",
          title: ctx.t("settings.changelog"),
          description: changelogUpdated(),
          keywords: "changelog what's new release notes updates version history loom",
        },
        {
          id: "left-mode",
          title: ctx.t("settings.leftMode"),
          description: ctx.t("settings.leftModeDescription"),
          keywords: "left sidebar show hide replace session list loom",
        },
        {
          id: "popup-shortcut",
          title: ctx.t("settings.shortcut"),
          description: ctx.t("settings.shortcutDescription"),
          keywords: "sessions pop-up hotkey keybind cmd shift e loom",
        },
        {
          id: "popup-tab",
          title: ctx.t("settings.popupTab"),
          description: ctx.t("settings.popupTabDescription"),
          keywords: "sessions pop-up tab opens all active last loom",
        },
        {
          id: "shift-tab",
          title: ctx.t("settings.shiftTab"),
          description: ctx.t("settings.shiftTabDescription"),
          keywords: "shift tab hotkey keybind sessions pop-up loom",
        },
        ...(ctx.desktop?.os === "macos"
          ? [
              {
                id: "quick-action",
                title: ctx.t("settings.quickAction"),
                description: ctx.t("settings.quickActionDescription"),
                keywords: "quick action services menu right-click slack browser pull request pr link review macos loom",
              },
            ]
          : []),
        {
          id: "background-fetch",
          title: ctx.t("settings.fetch"),
          description: ctx.t("settings.fetchDescription"),
          keywords: "git fetch background remote pull incoming ssh loom",
        },
        {
          id: "git-file-watcher",
          title: ctx.t("settings.gitWatcher"),
          description: ctx.t("settings.gitWatcherDescription"),
          keywords: "git fsmonitor file watcher status refresh interval untracked cache",
        },
        {
          id: "repo-maintenance",
          title: ctx.t("maintenance.setting"),
          description: ctx.t("maintenance.settingDescription"),
          keywords: "git maintenance gc prune cleanup branches stashes performance warning mute reminder loom",
        },
        {
          id: "agent-prs",
          title: ctx.t("settings.agentPrs"),
          description: ctx.t("settings.agentPrsDescription"),
          keywords: "pull request pr panel agent create open automatic suggest pill gh loom",
        },
        {
          id: "sprint-prs",
          title: ctx.t("settings.sprintPrs"),
          description: ctx.t("settings.sprintPrsDescription"),
          keywords: "linear sprint cycle tickets issues pull request pr mcp team loom",
        },
        {
          id: "linear-account",
          title: ctx.t("settings.linearAccount"),
          description: ctx.t("settings.linearAccountDescription"),
          keywords: "linear account sign in login oauth mcp auth credential api key loom",
        },
        {
          id: "linear-teams",
          title: ctx.t("settings.linearTeams"),
          description: ctx.t("settings.linearTeamsDescription"),
          keywords: "linear teams sprint cycle hide show filter tickets loom",
        },
        {
          id: "polish-button",
          title: ctx.t("settings.polish"),
          description: ctx.t("settings.polishDescription"),
          keywords: "polish writing grammar wand undo",
        },
        {
          id: "marquee",
          title: ctx.t("settings.marquee"),
          description: ctx.t("settings.marqueeDescription"),
          keywords: "scroll marquee long names tooltip hover animation loom",
        },
        {
          id: "layout",
          title: ctx.t("settings.layout"),
          description: ctx.t("settings.layoutDescription"),
          keywords: "session list flat folders grouped recent layout loom",
        },
        {
          id: "branch-line",
          title: ctx.t("settings.branchLine"),
          description: ctx.t("settings.branchLineDescription"),
          keywords: "git branch folder show hide loom",
        },
        {
          id: "git-line",
          title: ctx.t("settings.gitLine"),
          description: ctx.t("settings.gitLineDescription"),
          keywords: "git counts pull push changes ahead behind base dot folder loom",
        },
        {
          id: "strip-style",
          title: ctx.t("settings.stripStyle"),
          description: ctx.t("settings.stripStyleDescription"),
          keywords:
            "activity strip style marks counts numbers off show hide waiting running unread pr status sidebar loom",
        },
        {
          id: "search-clear",
          title: ctx.t("settings.searchClear"),
          description: ctx.t("settings.searchClearDescription"),
          keywords: "sidebar search clear reset filter query delay seconds keep loom",
        },
        {
          id: "activity-time",
          title: ctx.t("settings.activityTime"),
          description: ctx.t("settings.activityTimeDescription"),
          keywords: "last activity time age updated timestamp sidebar show hide loom",
        },
        {
          id: "folder-size",
          title: ctx.t("settings.folderSize"),
          description: ctx.t("settings.folderSizeDescription"),
          keywords: "folder name font size text larger smaller sidebar loom",
        },
        {
          id: "folder-order",
          title: ctx.t("settings.folderOrder"),
          description: ctx.t("settings.folderOrderDescription"),
          keywords: "folder order sort alphabetical recent activity loom",
        },
        {
          id: "group-suggestions",
          title: ctx.t("settings.groupSuggestions"),
          description: ctx.t("settings.groupSuggestionsDescription"),
          keywords: "folder group suggest branch worktree repo loom",
        },
        {
          id: "session-order",
          title: ctx.t("settings.sessionOrder"),
          description: ctx.t("settings.sessionOrderDescription"),
          keywords: "session order sort status waiting running unread recent activity within folder loom",
        },
        {
          id: "per-folder",
          title: ctx.t("settings.perFolder"),
          description: ctx.t("settings.perFolderDescription"),
          keywords: "sessions per folder show more count limit loom",
        },
        ...(ctx.desktop
          ? [
              {
                id: "open-in",
                title: ctx.t("settings.openIn"),
                description: ctx.t("settings.openInDescription"),
                keywords: "open in cursor vscode webstorm zed sublime editor terminal finder explorer folder loom",
              },
            ]
          : []),
        {
          id: "after-archive",
          title: ctx.t("settings.afterArchive"),
          description: ctx.t("settings.afterArchiveDescription"),
          keywords: "archive next previous stay session loom",
        },
        {
          id: "model-picker",
          title: ctx.t("settings.modelPicker"),
          description: ctx.t("settings.modelPickerDescription"),
          keywords: "model picker new session alias loom",
        },
        {
          id: "model-aliases",
          title: ctx.t("aliases.title"),
          description: ctx.t("aliases.description"),
          keywords: "model alias review coding reasoning variant loom",
        },
        {
          id: "hidden-folders",
          title: ctx.t("hidden.title"),
          description: ctx.t("hidden.description"),
          keywords: "hide show folder worktree loom",
        },
        {
          id: "agent-prompts",
          title: ctx.t("prompts.title"),
          description: ctx.t("prompts.description"),
          keywords: "agent prompt instructions explain fix ask ci conflicts commit message draft customize loom",
        },
      ],
      render: () => (
        <ui.SettingsLayout title={ctx.t("settings.title")}>
          <ui.SettingsSection title={ctx.t("settings.about")}>
            <ui.SettingsRow id="changelog" title={ctx.t("settings.changelog")} description={changelogUpdated()}>
              <ui.Button size="small" variant="ghost" onClick={showChangelog}>
                {ctx.t("settings.changelogOpen")}
              </ui.Button>
            </ui.SettingsRow>
          </ui.SettingsSection>
          <ui.SettingsSection title={ctx.t("settings.sidebar")}>
            <ui.SettingsRow
              id="left-mode"
              title={ctx.t("settings.leftMode")}
              description={ctx.t("settings.leftModeDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.leftMode")}
                hideLabel
                checked={stores.left.value.mode !== "off"}
                onChange={(on) => stores.left.set({ mode: on ? "replace" : "off" })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="polish-button"
              title={ctx.t("settings.polish")}
              description={ctx.t("settings.polishDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.polish")}
                hideLabel
                checked={stores.polishButton.value.enabled}
                onChange={(enabled) => stores.polishButton.set({ enabled })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="marquee"
              title={ctx.t("settings.marquee")}
              description={ctx.t("settings.marqueeDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.marquee")}
                hideLabel
                checked={stores.marquee.value.enabled}
                onChange={(enabled) => stores.marquee.set({ enabled })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="layout"
              title={ctx.t("settings.layout")}
              description={ctx.t("settings.layoutDescription")}
            >
              <ui.Select
                label={ctx.t("settings.layout")}
                options={(["folders", "sessions"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.layout.${value}`),
                }))}
                value={stores.layout.value.by}
                onChange={(by) => stores.layout.set({ by })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="branch-line"
              title={ctx.t("settings.branchLine")}
              description={ctx.t("settings.branchLineDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.branchLine")}
                hideLabel
                checked={stores.branchLine.value.shown}
                onChange={(shown) => stores.branchLine.set({ shown })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="git-line"
              title={ctx.t("settings.gitLine")}
              description={ctx.t("settings.gitLineDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.gitLine")}
                hideLabel
                checked={stores.gitLine.value.shown}
                onChange={(shown) => stores.gitLine.set({ shown })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="activity-time"
              title={ctx.t("settings.activityTime")}
              description={ctx.t("settings.activityTimeDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.activityTime")}
                hideLabel
                checked={stores.activityTime.value.shown}
                onChange={(shown) => stores.activityTime.set({ shown })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="strip-style"
              title={ctx.t("settings.stripStyle")}
              description={ctx.t("settings.stripStyleDescription")}
            >
              <ui.Select
                label={ctx.t("settings.stripStyle")}
                options={(["marks", "counts", "off"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.stripStyle.${value}`),
                }))}
                value={stores.activityStrip.value.shown ? stores.stripStyle.value.by : "off"}
                onChange={(value) => {
                  if (value === "off") {
                    stores.activityStrip.set({ shown: false })
                    setStripFilter(undefined)
                    return
                  }
                  stores.activityStrip.set({ shown: true })
                  stores.stripStyle.set({ by: value })
                }}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="search-clear"
              title={ctx.t("settings.searchClear")}
              description={ctx.t("settings.searchClearDescription")}
            >
              <ui.Select
                label={ctx.t("settings.searchClear")}
                options={SEARCH_CLEAR_CHOICES.map((value) => ({
                  value,
                  label: ctx.t(`settings.searchClear.${value}`),
                }))}
                value={stores.sidebarSearchClear.value.after}
                onChange={(after) => {
                  stores.sidebarSearchClear.set({ after })
                  cancelSearchClear()
                }}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="folder-size"
              title={ctx.t("settings.folderSize")}
              description={ctx.t("settings.folderSizeDescription")}
            >
              <ui.Select
                label={ctx.t("settings.folderSize")}
                options={FOLDER_SIZES.map((px) => ({
                  value: String(px),
                  label: `${px}px`,
                }))}
                value={String(stores.folderSize.value.px)}
                onChange={(value) => stores.folderSize.set({ px: Number(value) })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="session-order"
              title={ctx.t("settings.sessionOrder")}
              description={ctx.t("settings.sessionOrderDescription")}
            >
              <ui.Select
                label={ctx.t("settings.sessionOrder")}
                options={(["recent", "status"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.sessionOrder.${value}`),
                }))}
                value={stores.sessionOrder.value.by}
                onChange={(by) => stores.sessionOrder.set({ by })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="folder-order"
              title={ctx.t("settings.folderOrder")}
              description={ctx.t("settings.folderOrderDescription")}
            >
              <ui.Select
                label={ctx.t("settings.folderOrder")}
                options={(["name", "recent"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.folderOrder.${value}`),
                }))}
                value={stores.folderOrder.value.by}
                onChange={(by) => stores.folderOrder.set({ by })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="group-suggestions"
              title={ctx.t("settings.groupSuggestions")}
              description={ctx.t("settings.groupSuggestionsDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.groupSuggestions")}
                hideLabel
                checked={stores.groupSuggestions.value.enabled}
                onChange={(enabled) =>
                  stores.groupSuggestions.update((draft) => {
                    draft.enabled = enabled
                    return undefined
                  })
                }
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="per-folder"
              title={ctx.t("settings.perFolder")}
              description={ctx.t("settings.perFolderDescription")}
            >
              <ui.Select
                label={ctx.t("settings.perFolder")}
                options={(["3", "5", "10", "15", "20", "25", "30"] as const).map((value) => ({ value, label: value }))}
                value={String(sessionStep())}
                onChange={(value) => {
                  setLimits(reconcile({}))
                  stores.perFolder.set({ count: Number(value) })
                }}
              />
            </ui.SettingsRow>
            <Show when={ctx.desktop}>
              <ui.SettingsRow
                id="open-in"
                title={ctx.t("settings.openIn")}
                description={ctx.t("settings.openInDescription")}
              >
                <ui.Select
                  label={ctx.t("settings.openIn")}
                  options={[
                    {
                      value: "auto",
                      label: installedApps()
                        ? ctx.t("settings.openIn.autoResolved", {
                            app: automaticOpenApp()?.label ?? ctx.t("settings.openIn.none"),
                          })
                        : ctx.t("settings.openIn.auto"),
                    },
                    { value: "none", label: ctx.t("settings.openIn.none") },
                    ...availableOpenApps().map((app) => ({ value: app.id, label: app.label })),
                  ]}
                  value={stores.openIn.value.app}
                  onChange={(app) => stores.openIn.set({ app })}
                />
              </ui.SettingsRow>
            </Show>
          </ui.SettingsSection>
          <ui.SettingsSection title={ctx.t("settings.sessions")}>
            <ui.SettingsRow
              id="after-archive"
              title={ctx.t("settings.afterArchive")}
              description={ctx.t("settings.afterArchiveDescription")}
            >
              <ui.Select
                label={ctx.t("settings.afterArchive")}
                options={(["previous", "next", "stay"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.afterArchive.${value}`),
                }))}
                value={stores.afterArchive.value.go}
                onChange={(go) => stores.afterArchive.set({ go })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="model-picker"
              title={ctx.t("settings.modelPicker")}
              description={ctx.t("settings.modelPickerDescription")}
            >
              <ui.Select
                label={ctx.t("settings.modelPicker")}
                options={(["nothing", "picker", "alias"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.afterCreate.${value}`),
                }))}
                value={stores.afterCreate.value.do}
                onChange={(value) => stores.afterCreate.set({ do: value })}
              />
            </ui.SettingsRow>
            <Show when={stores.afterCreate.value.do === "alias"}>
              <For each={["sidebar", "popup"] as const}>
                {(source) => (
                  <ui.SettingsRow
                    id={`remembered-${source}`}
                    title={ctx.t(`settings.remembered.${source}`)}
                    description={
                      rememberedChoice(source)
                        ? ctx.t("settings.rememberedDescription", {
                            choice: aliases.choiceLabel(rememberedChoice(source)!),
                          })
                        : ctx.t("settings.notRememberedDescription")
                    }
                  >
                    <Show when={rememberedChoice(source)}>
                      <ui.Button
                        size="small"
                        variant="neutral"
                        onClick={() =>
                          stores.rememberAlias.update((draft) => {
                            draft[source] = ""
                          })
                        }
                      >
                        {ctx.t("settings.askAgain")}
                      </ui.Button>
                    </Show>
                  </ui.SettingsRow>
                )}
              </For>
            </Show>
          </ui.SettingsSection>
          <aliases.SettingsSection />
          <ui.SettingsSection title={ctx.t("settings.popup")}>
            <ui.SettingsRow
              id="popup-shortcut"
              title={ctx.t("settings.shortcut")}
              description={ctx.t("settings.shortcutDescription")}
            >
              <ui.Keybind keys={ctx.keybinds.keybind(`${ctx.id}.toggle`)} />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="popup-tab"
              title={ctx.t("settings.popupTab")}
              description={ctx.t("settings.popupTabDescription")}
            >
              <ui.Select
                label={ctx.t("settings.popupTab")}
                options={(["last", "all", "active"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.popupTab.${value}`),
                }))}
                value={stores.popupTab.value.open}
                onChange={(open) => stores.popupTab.set({ open })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="shift-tab"
              title={ctx.t("settings.shiftTab")}
              description={ctx.t("settings.shiftTabDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.shiftTab")}
                hideLabel
                checked={stores.shiftTab.value.enabled}
                onChange={(enabled) => stores.shiftTab.set({ enabled })}
              />
            </ui.SettingsRow>
            <Show when={ctx.desktop?.os === "macos"}>
              <QuickActionRow />
            </Show>
          </ui.SettingsSection>
          <ui.SettingsSection title={ctx.t("settings.git")}>
            <ui.SettingsRow
              id="git-file-watcher"
              title={ctx.t("settings.gitWatcher")}
              description={gitWatcherSummary()}
            >
              <ui.Button size="small" variant="ghost" onClick={showGitWatcherSetup}>
                {ctx.t("settings.gitWatcherSetup")}
              </ui.Button>
            </ui.SettingsRow>
            <ui.SettingsRow
              id="background-fetch"
              title={ctx.t("settings.fetch")}
              description={ctx.t("settings.fetchDescription")}
            >
              <ui.Select
                label={ctx.t("settings.fetch")}
                options={(["0", "1", "3", "10"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.fetch.${value}`),
                }))}
                value={String(stores.fetch.value.minutes)}
                onChange={(value) => stores.fetch.set({ minutes: Number(value) })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="agent-prs"
              title={ctx.t("settings.agentPrs")}
              description={ctx.t("settings.agentPrsDescription")}
            >
              <ui.Select
                label={ctx.t("settings.agentPrs")}
                options={(["open", "suggest", "off"] as const).map((value) => ({
                  value,
                  label: ctx.t(`settings.agentPrs.${value}`),
                }))}
                value={stores.agentPrs.value.mode}
                onChange={(mode) => stores.agentPrs.set({ mode })}
              />
            </ui.SettingsRow>
          </ui.SettingsSection>
          <ui.SettingsSection title={ctx.t("maintenance.section")}>
            <ui.SettingsRow
              id="repo-maintenance"
              title={ctx.t("maintenance.setting")}
              description={ctx.t("maintenance.settingDescription")}
            >
              <ui.Switch
                label={ctx.t("maintenance.setting")}
                hideLabel
                checked={stores.maintenance.value.enabled}
                onChange={(enabled) => stores.maintenance.set({ ...stores.maintenance.value, enabled })}
              />
            </ui.SettingsRow>
            <Show when={stores.maintenance.value.enabled}>
              <ui.SettingsRow
                id="repo-maintenance-branches"
                title={ctx.t("maintenance.branches")}
                description={ctx.t("maintenance.branchesDescription")}
              >
                <ui.Select
                  label={ctx.t("maintenance.branches")}
                  options={["100", "300", "1000"].map((value) => ({ value, label: value }))}
                  value={String(stores.maintenance.value.branches)}
                  onChange={(value) => stores.maintenance.set({ ...stores.maintenance.value, branches: Number(value) })}
                />
              </ui.SettingsRow>
              <ui.SettingsRow
                id="repo-maintenance-stashes"
                title={ctx.t("maintenance.stashes")}
                description={ctx.t("maintenance.stashesDescription")}
              >
                <ui.Select
                  label={ctx.t("maintenance.stashes")}
                  options={["20", "50", "200"].map((value) => ({ value, label: value }))}
                  value={String(stores.maintenance.value.stashes)}
                  onChange={(value) => stores.maintenance.set({ ...stores.maintenance.value, stashes: Number(value) })}
                />
              </ui.SettingsRow>
              <For
                each={[
                  ...new Set([
                    ...Object.keys(repoHealth).filter((repo) => repoHealth[repo]),
                    ...stores.maintenanceMuted.value.repos,
                  ]),
                ].sort((a, b) => repoName(a).localeCompare(repoName(b)))}
              >
                {(repo) => {
                  const muted = () => stores.maintenanceMuted.value.repos.includes(repo)
                  return (
                    <ui.SettingsRow
                      title={repoName(repo)}
                      description={[
                        repoHealth[repo] ? healthSummary(repoHealth[repo]!) : undefined,
                        muted() ? ctx.t("maintenance.muted") : undefined,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    >
                      <span class="wts-prompt-controls">
                        <Show when={repoHealth[repo]}>
                          {(health) => (
                            <ui.Button size="small" variant="ghost" onClick={() => cleanUpRepo(health())}>
                              {ctx.t("maintenance.cleanUpShort")}
                            </ui.Button>
                          )}
                        </Show>
                        <ui.Button size="small" variant="ghost" onClick={() => setMaintenanceMuted(repo, !muted())}>
                          {ctx.t(muted() ? "maintenance.unmute" : "maintenance.mute")}
                        </ui.Button>
                      </span>
                    </ui.SettingsRow>
                  )
                }}
              </For>
            </Show>
          </ui.SettingsSection>
          <ui.SettingsSection title={ctx.t("settings.linear")}>
            <LinearAccountRow />
            <ui.SettingsRow
              id="sprint-prs"
              title={ctx.t("settings.sprintPrs")}
              description={ctx.t("settings.sprintPrsDescription")}
            >
              <ui.Switch
                label={ctx.t("settings.sprintPrs")}
                hideLabel
                checked={stores.sprintPrs.value.shown}
                onChange={(shown) => stores.sprintPrs.set({ shown })}
              />
            </ui.SettingsRow>
            <Show when={stores.sprintPrs.value.shown}>
              <LinearTeamsRow />
            </Show>
          </ui.SettingsSection>
          <ui.SettingsSection title={ctx.t("prompts.title")}>
            <For each={EDITABLE_PROMPTS}>
              {(spec, index) => (
                <ui.SettingsRow
                  id={index() === 0 ? "agent-prompts" : undefined}
                  title={ctx.t(PROMPT_NAMES[spec.key])}
                  description={ctx.t(PROMPT_WHERE[spec.key])}
                >
                  <span class="wts-prompt-controls">
                    <Show when={customPrompt(spec.key)}>
                      <span class="wts-prompt-badge">{ctx.t("prompts.customized")}</span>
                      <Show when={defaultChanged(spec.key)}>
                        <span class="wts-prompt-badge wts-prompt-badge-updated">{ctx.t("prompts.defaultChanged")}</span>
                      </Show>
                      <ui.Button
                        size="small"
                        variant="ghost"
                        onClick={async () => {
                          const ok = await ctx.dialogs.confirm({
                            title: ctx.t("prompts.resetTitle", { name: ctx.t(PROMPT_NAMES[spec.key]) }),
                            description: ctx.t("prompts.resetDescription"),
                            confirm: ctx.t("prompts.resetShort"),
                          })
                          if (ok) setPrompt(spec.key, undefined)
                        }}
                      >
                        {ctx.t("prompts.resetShort")}
                      </ui.Button>
                    </Show>
                    <ui.Button size="small" variant="ghost" onClick={() => editPrompt(spec.key)}>
                      {ctx.t("prompts.edit")}
                    </ui.Button>
                  </span>
                </ui.SettingsRow>
              )}
            </For>
          </ui.SettingsSection>
          <ui.SettingsSection title={ctx.t("hidden.title")}>
            <Show
              when={hiddenFolders().length > 0}
              fallback={
                <ui.SettingsRow
                  id="hidden-folders"
                  title={ctx.t("hidden.empty")}
                  description={ctx.t("hidden.description")}
                />
              }
            >
              <For each={[...hiddenFolders()].sort((a, b) => basename(a).localeCompare(basename(b)))}>
                {(directory, index) => (
                  <ui.SettingsRow
                    id={index() === 0 ? "hidden-folders" : undefined}
                    title={basename(directory)}
                    description={directory}
                  >
                    <ui.Button size="small" variant="ghost" onClick={() => setHidden(directory, false)}>
                      {ctx.t("hidden.show")}
                    </ui.Button>
                  </ui.SettingsRow>
                )}
              </For>
            </Show>
          </ui.SettingsSection>
        </ui.SettingsLayout>
      ),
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
