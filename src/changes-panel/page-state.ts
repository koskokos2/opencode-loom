import type { ImageMode, WorkMode, TurnFile } from "./modes"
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
export type PageState = PagePr & {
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
function isSpot(s: unknown): s is PageSpot {
  return record(s) && typeof s.view === "string" && Number.isFinite(s.offset) && Number.isFinite(s.top)
}
export function isReveal(value: unknown): value is PageSpot & { path: string } {
  return isSpot(value) && typeof value.path === "string" && !!value.path
}
export function isPageState(value: unknown): value is PageState {
  if (!record(value) || !isTheme(value.theme) || typeof value.platform !== "string") return false
  if (value.editor !== undefined && !isEditor(value.editor)) return false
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
