import type { JSX } from "solid-js"
import type { ChangesPanelDeps } from "./deps"
import { changesText } from "../gui/text/changes"
import { settingsText } from "../gui/text/settings"
import type { PageTheme } from "./page-state"
import "./page.css"
import { desktopIcons } from "./desktop-icons"
import commit from "../icons/commit.svg?raw"
import contextLess from "../icons/context-less.svg?raw"
import contextMore from "../icons/context-more.svg?raw"
import contextAll from "../icons/context-all.svg?raw"
import filter from "../icons/filter.svg?raw"
import split from "../icons/split.svg?raw"
import pr from "../icons/pr.svg?raw"
import openIn from "../icons/open-in.svg?raw"

// Only bundled, static artwork reaches the SVG body.
const icons: typeof desktopIcons = {
  ...desktopIcons,
  "check-small": desktopIcons.check,
  "arrow-undo-down": desktopIcons.enter,
  "file-tree": desktopIcons.folder,
}
const artwork = { commit, contextLess, contextMore, contextAll, filter, split, pr, openIn }
// The embedded page owns the icon registry that brands plugin icon names in Desktop 2.5.
function registered(name: string): name is ChangesPanelDeps["icons"]["pr"] {
  return Object.hasOwn(artwork, name)
}
function iconName(name: keyof typeof artwork) {
  if (!registered(name)) throw new Error(`Unknown icon: ${name}`)
  return name
}
export const pageIcons = {
  commit: iconName("commit"),
  contextLess: iconName("contextLess"),
  contextMore: iconName("contextMore"),
  contextAll: iconName("contextAll"),
  filter: iconName("filter"),
  split: iconName("split"),
  pr: iconName("pr"),
  openIn: iconName("openIn"),
}
for (const [name, svg] of Object.entries(artwork)) {
  icons[name] = { viewBox: "0 0 16 16", body: svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>")) }
}

type Size = "small" | "normal" | "large"
function Icon(p: { name: string; class?: string; size?: Size }) {
  const pixels = () => (p.size === "small" ? 14 : p.size === "large" ? 20 : 16)
  // Desktop 2.5 drew an unknown name as its plus glyph.
  const glyph = () => icons[p.name] ?? icons.plus
  return (
    <svg
      data-slot="icon-svg"
      width={pixels()}
      height={pixels()}
      viewBox={glyph().viewBox}
      fill="none"
      class={p.class}
      aria-hidden="true"
      innerHTML={glyph().body}
    />
  )
}
type ButtonProps = {
  class?: string
  size?: Size
  variant?: string
  disabled?: boolean
  children?: JSX.Element
  onClick: () => void
}
export const controls = {
  Icon,
  IconButton: (p: ButtonProps & { label: string; icon: string; pressed?: boolean }) => (
    <button
      type="button"
      aria-label={p.label}
      aria-pressed={p.pressed}
      data-component="icon-button-v2"
      data-size={p.size ?? "normal"}
      data-variant={p.variant ?? "ghost-muted"}
      class={p.class}
      disabled={p.disabled}
      onClick={() => p.onClick()}
    >
      <Icon name={p.icon} />
    </button>
  ),
  Button: (p: ButtonProps) => (
    <button
      type="button"
      data-component="button-v2"
      data-size={p.size ?? "normal"}
      data-variant={p.variant ?? "neutral"}
      class={p.class}
      disabled={p.disabled}
      onClick={() => p.onClick()}
    >
      {p.children}
    </button>
  ),
  Tooltip: (p: { value: string; children: JSX.Element }) => (
    <div data-component="tooltip-v2-trigger" data-tip={p.value}>
      {p.children}
    </div>
  ),
  // Desktop 2.5's text input markup, so its stylesheet applies unchanged.
  TextInput: (p: {
    type?: string
    label: string
    placeholder: string
    value: string
    disabled?: boolean
    class?: string
    onInput: (s: string) => void
  }) => (
    <div
      data-component="text-input-v2"
      data-appearance="base"
      data-surface="base"
      data-disabled={p.disabled ? "" : undefined}
      class={p.class}
    >
      <div data-slot="text-input-v2-value">
        <input
          data-slot="text-input-v2-input"
          type={p.type ?? "text"}
          aria-label={p.label}
          placeholder={p.placeholder}
          value={p.value}
          disabled={p.disabled}
          onInput={(e) => p.onInput(e.currentTarget.value)}
        />
      </div>
    </div>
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
  const root = document.documentElement
  const style = root.style
  style.colorScheme = value.dark ? "dark" : "light"
  // Desktop 2.5's tokens switch on this attribute.
  root.dataset.colorScheme = value.dark ? "dark" : "light"
  for (const [name, color] of Object.entries(value.colors)) style.setProperty(`--${name}`, color)
  const sans = `${JSON.stringify(value.sans)}, "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  const mono = `${JSON.stringify(value.mono)}, "OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`
  style.setProperty("--font-family-sans", sans)
  style.setProperty("--font-family-mono", mono)
  style.setProperty("--loom-mono", mono)
}
