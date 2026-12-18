import type { ImageMode, WorkMode } from "./modes"
import type { ScrollSpot } from "./scroll-spot"

export type PageTheme = {
  dark: boolean
  sans: string
  mono: string
  colors: Record<string, string>
}
export type PagePrefs = {
  layout: "unified" | "split"
  wrap: boolean
  ignoreWhitespace: boolean
  lines: number
  files: boolean
  width: number
  image: ImageMode
}
export type PageView = { mode: WorkMode; commit?: string }
export type PageSpot = ScrollSpot & { view: string }
export type PageState = {
  branch?: string
  working?: boolean
  prefs: PagePrefs
  view?: PageView
  spots: PageSpot[]
  theme: PageTheme
  platform: string
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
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
export function isPageState(value: unknown): value is PageState {
  if (!record(value) || !isTheme(value.theme) || typeof value.platform !== "string") return false
  if (value.branch !== undefined && typeof value.branch !== "string") return false
  const { prefs, view, spots } = value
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
    spots.every((s) => record(s) && typeof s.view === "string" && Number.isFinite(s.offset) && Number.isFinite(s.top))
  )
}
