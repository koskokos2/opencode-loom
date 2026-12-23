import type { PrCommentPosition } from "../diff/pr-comment-position"
import type { ImageMode, WorkMode, TurnFile } from "./modes"
import type { BranchPullRequest } from "../rpc/github-types"
import type { ScrollSpot } from "./scroll-spot"

export type PageTheme = {
  dark: boolean
  sans: string
  mono: string
  colors: Record<string, string>
}
export type PagePrefs = {
  list?: boolean
  dock?: boolean
  polish?: boolean
  layout: "unified" | "split"
  wrap: boolean
  ignoreWhitespace: boolean
  lines: number
  files: boolean
  width: number
  image: ImageMode
}
export type PageView = { mode: WorkMode; commit?: string; turn?: boolean }
export type PageSpot = ScrollSpot & { view: string }
export type EditorAction = { label: string; icon: "editor" | "terminal" | "folder"; files: boolean }
export type PagePr = {
  branch?: string
  headSha?: string
  review?: { id: string; headSha: string }
  /** The local folder the PR is read from. Without one it's GitHub's own diff. */
  comparison?: { directory: string; headSha: string; base: string; baseSha?: string }
}
/** What finished while the tab was away. */
export type LateResult =
  /** A drafted or used commit message: `message` replaces what's in the box if that is still `typed`. */
  | { kind: "lateMessage"; message: string; typed: string }
  /**
   * A PR comment that is now on GitHub, or a question now in the message box, so it isn't unsent. One about a whole file
   * has no line.
   */
  | ({ kind: "lateComment"; text: string; to?: "agent"; path: string } & Partial<PrCommentPosition>)
/** The PR of the branch Git changes shows. */
export type BranchPr = Pick<
  BranchPullRequest,
  "repo" | "branch" | "base" | "number" | "title" | "url" | "state" | "id" | "headSha" | "baseSha"
>
export type PageState = PagePr & {
  branchPr?: BranchPr
  editor?: EditorAction
  polishPrompt?: string
  explain?: string
  working?: boolean
  retryDraft?: boolean
  prefs: PagePrefs
  view?: PageView
  spots: PageSpot[]
  /** The file, and the line in it, a review thread asked for. */
  reveal?: PageSpot
  theme: PageTheme
  platform: string
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
export function isTurn(value: unknown): value is TurnFile[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        record(item) &&
        typeof item.path === "string" &&
        typeof item.patch === "string" &&
        (item.status === "A" || item.status === "D" || item.status === "M") &&
        Number.isSafeInteger(item.added) &&
        Number.isSafeInteger(item.deleted),
    )
  )
}
export function isLateResult(value: unknown): value is LateResult {
  if (!record(value)) return false
  if (value.kind === "lateComment")
    return (
      typeof value.text === "string" &&
      typeof value.path === "string" &&
      (value.to === undefined || value.to === "agent") &&
      [value.line, value.startLine].every((line) => line === undefined || typeof line === "number") &&
      [value.side, value.startSide].every((side) => side === undefined || side === "LEFT" || side === "RIGHT")
    )
  return value.kind === "lateMessage" && typeof value.message === "string" && typeof value.typed === "string"
}
export function isTheme(value: unknown): value is PageTheme {
  return (
    record(value) &&
    typeof value.dark === "boolean" &&
    typeof value.sans === "string" &&
    typeof value.mono === "string" &&
    record(value.colors) &&
    Object.entries(value.colors).every(
      ([name, color]) =>
        /^(v2|syntax)-[\w-]+$/.test(name) && typeof color === "string" && /^#[\da-f]{6}([\da-f]{2})?$/i.test(color),
    )
  )
}
function work(value: unknown) {
  return value === "unstaged" || value === "staged" || value === "all"
}
export function isEditor(value: unknown): value is EditorAction {
  return (
    record(value) &&
    typeof value.label === "string" &&
    typeof value.files === "boolean" &&
    (value.icon === "editor" || value.icon === "folder" || value.icon === "terminal")
  )
}
const optional = (value: unknown) => value === undefined || typeof value === "string"
export function isPagePr(value: unknown): value is PagePr {
  if (!record(value) || !optional(value.branch) || !optional(value.headSha)) return false
  const { comparison: c, review: r } = value
  if (r !== undefined && (!record(r) || typeof r.id !== "string" || typeof r.headSha !== "string")) return false
  return (
    c === undefined ||
    (record(c) &&
      typeof c.directory === "string" &&
      typeof c.headSha === "string" &&
      typeof c.base === "string" &&
      optional(c.baseSha))
  )
}
export function isBranchPr(value: unknown): value is BranchPr {
  return (
    record(value) &&
    ["repo", "branch", "base", "title", "url"].every((key) => typeof value[key] === "string") &&
    typeof value.number === "number" &&
    (value.state === "open" || value.state === "draft" || value.state === "merged") &&
    [value.id, value.headSha, value.baseSha].every(optional)
  )
}
function isSpot(s: unknown): s is PageSpot {
  return record(s) && typeof s.view === "string" && Number.isFinite(s.offset) && Number.isFinite(s.top)
}
export function isReveal(value: unknown): value is PageSpot & { path: string } {
  return isSpot(value) && typeof value.path === "string" && !!value.path
}
export function isPageState(value: unknown): value is PageState {
  if (!record(value) || !isTheme(value.theme) || typeof value.platform !== "string") return false
  if (value.editor !== undefined && !isEditor(value.editor)) return false
  if (value.branchPr !== undefined && !isBranchPr(value.branchPr)) return false
  const { prefs, view, spots } = value
  const pr: unknown = value
  if (!isPagePr(pr)) return false
  return (
    record(prefs) &&
    (prefs.layout === "unified" || prefs.layout === "split") &&
    typeof prefs.wrap === "boolean" &&
    typeof prefs.ignoreWhitespace === "boolean" &&
    typeof prefs.files === "boolean" &&
    Number.isFinite(prefs.width) &&
    Number.isFinite(prefs.lines) &&
    (prefs.image === "side" || prefs.image === "swipe" || prefs.image === "onion") &&
    (view === undefined ||
      (record(view) && work(view.mode) && (view.commit === undefined || typeof view.commit === "string"))) &&
    Array.isArray(spots) &&
    spots.every(isSpot) &&
    (value.reveal === undefined || isReveal(value.reveal))
  )
}
