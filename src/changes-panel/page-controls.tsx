import type { JSX } from "solid-js"
import { changesText } from "../gui/text/changes"
import { settingsText } from "../gui/text/settings"
import type { PageTheme } from "./page-state"
import "./page.css"

const paths: Record<string, string> = {
  brain:
    "M8 3C7 0 3 1 3 4C0 5 0 9 2 10C1 14 6 16 8 13C10 16 15 14 14 10C16 9 16 5 13 4C13 1 9 0 8 3V13M3 4Q3 7 6 7M13 4Q13 7 10 7M2 10Q5 9 5 12M14 10Q11 9 11 12",
  "file-document": "M3 1.5h6L13 5v9.5H3z M9 2v4h4M5.5 8.5h5m-5 3H9",
  checklist: "m1.5 4 1.5 1.5L6 2.5M8 4h6M1.5 10l1.5 1.5L6 8.5M8 10h6",
  "sessions-stack": "m1 5 7-3 7 3-7 3zM1 8l7 3 7-3M1 11l7 3 7-3",
  "chevron-right": "m6 3.5 4.5 4.5L6 12.5",
  "chevron-down": "m3.5 6 4.5 4.5L12.5 6",
  check: "m2 8 4 4 8-8",
  "check-small": "m3 8 3 3 7-7",
  branch: "M4 2v8M4 10c0-4 8-1 8-5M10 3a2 2 0 1 0 4 0 2 2 0 1 0-4 0M2 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  "outline-list-changelog": "M1 8h4m6 0h4M5 8a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  "outline-dots": "M2.5 8h.7M7.7 8h.7M12.8 8h.7",
  "outline-rotate-clockwise": "M14 3v4h-4m4 0a6 6 0 1 0-1 4",
  minus: "M2 1h12M2 15h12M8 7V3M5 5l3 2 3-2M8 9v4m-3-2 3-2 3 2",
  plus: "M2 1h12M2 15h12M8 3v4M5 5l3-2 3 2M8 9v4m-3-2 3 2 3-2",
  "bullet-list": "M2 2h12M2 5h12M2 8h12M2 11h12M2 14h12",
  sliders: "M2 3h12M4 8h8m-6 5h4",
  split: "M1.5 2h13v12h-13zM8 2v12",
  expand: "M4 6l4-4 4 4m-8 4 4 4 4-4",
  collapse: "M4 2l4 4 4-4m-8 12 4-4 4 4",
  "file-tree": "M2 2h12v12H2zM10 2v12",
  "file-tree-active": "M2 2h12v12H2zM10 2v12m2-10v8",
  copy: "M6 6h8v8H6zM3 10H2V2h8v1",
  "code-lines": "m5 4-4 4 4 4m6-8 4 4-4 4M9 2 7 14",
  photo: "M1.5 2h13v12h-13zM2 12l4-4 3 3 2-2 3 3M10 5h1",
}

function Icon(p: { name: string; class?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" class={p.class} aria-hidden="true">
      <path
        d={paths[p.name]}
        stroke="currentColor"
        stroke-width={p.name === "outline-dots" ? 2.2 : 1.35}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  )
}
type ButtonProps = { class?: string; disabled?: boolean; children?: JSX.Element; onClick: () => void }
export const controls = {
  Icon,
  IconButton: (p: ButtonProps & { label: string; icon: string; pressed?: boolean }) => (
    <button
      type="button"
      aria-label={p.label}
      aria-pressed={p.pressed}
      class={`loom-icon ${p.class || ""}`}
      disabled={p.disabled}
      onClick={() => p.onClick()}
    >
      <Icon name={p.icon} />
    </button>
  ),
  Button: (p: ButtonProps) => (
    <button type="button" class={p.class} disabled={p.disabled} onClick={() => p.onClick()}>
      {p.children}
    </button>
  ),
  Tooltip: (p: { value: string; children: JSX.Element }) => (
    <span class="loom-tip" title={p.value}>
      {p.children}
    </span>
  ),
  TextInput: (p: { label: string; placeholder: string; value: string; onInput: (s: string) => void }) => (
    <input
      type="search"
      data-component="text-input-v2"
      aria-label={p.label}
      placeholder={p.placeholder}
      value={p.value}
      onInput={(e) => p.onInput(e.currentTarget.value)}
    />
  ),
}
const text: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(settingsText).filter(([key]) => key.startsWith("polish.") || key === "text.polishPrompt"),
  ),
  ...changesText,
  "changes.send": "Add to composer",
  "changes.commentHint": "Draft a question or instruction about these lines",
  "changes.askFileHint": "Draft a question about this file",
  "changes.attached": "Adding {{target}} to the composer",
}
export function translate(key: string, params: Record<string, string | number> = {}) {
  return (text[key] || key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ""))
}
export function theme(value: PageTheme) {
  const style = document.documentElement.style
  style.colorScheme = value.dark ? "dark" : "light"
  for (const [name, color] of Object.entries(value.colors)) style.setProperty(`--${name}`, color)
  style.setProperty("--font-family-sans", `${JSON.stringify(value.sans)}, system-ui`)
  style.setProperty("--loom-mono", `${JSON.stringify(value.mono)}, monospace`)
}
