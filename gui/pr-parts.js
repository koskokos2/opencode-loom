// Pieces the PR panel's tabs share, sized like the Desktop 2.5 panel.
/** @type {Record<string,string>} */
const strings = require("./generated/reviewer-text")

// The Desktop 2.5 panel's English text, by key.
/** @param {string} key @param {Record<string,string|number>} [vars] */
function t(key, vars = {}) {
  return (strings[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, /** @type {string} */ name) => String(vars[name] ?? ""))
}
/** @param {string} key @param {number} count @param {Record<string,string|number>} [vars] */
function plural(key, count, vars = {}) {
  return t(`${key}.${count === 1 ? "one" : "other"}`, { ...vars, count })
}

/** @typedef {"top"|"bottom"|"left"} Edge */

/** @param {Edge} edge @param {Color} [fill] @param {{left?:number,right?:number}} [inset] */
function rule(edge, fill = "border-base", inset = {}) {
  const ui = require("@opencode/ui")
  if (edge === "left") return ui.box({ pin: { left: 0, top: 0, bottom: 0 }, w: 1, fill }, [])
  return ui.box({ pin: { [edge]: 0, left: inset.left ?? 0, right: inset.right ?? 0 }, h: 1, fill }, [])
}

// The tinted gap between two threads or conversation items, closed above and below.
function band() {
  const ui = require("@opencode/ui")
  return ui.box({ w: "full", h: 11, fill: "#80808009", shrink: false }, [rule("top"), rule("bottom")])
}

// A tab's toolbar. The first ghost button's icon lines up with the 16-point text edge.
/** @param {UiNode[]} children */
function toolbar(children) {
  const ui = require("@opencode/ui")
  return ui.row({ w: "full", align: "center", gap: 10, pt: 8, pb: 8, pl: 7, pr: 14 }, [rule("bottom"), ...children])
}

/** @typedef {"new"|"outdated"|"resolved"|"warning"} PillKind */
/** @type {Record<PillKind,{fill:Color,color:Color}>} */
const tones = {
  new: { fill: "#4f94f429", color: "#4f94f4" },
  outdated: { fill: "#e3a33b24", color: "status-warning" },
  resolved: { fill: "#3fb95024", color: "status-success" },
  warning: { fill: "#f8514929", color: "#f85149" },
}
/** @param {string} text @param {PillKind} kind @param {string} [help] */
function pill(text, kind, help) {
  const ui = require("@opencode/ui")
  const node = ui.box({ radius: 9, px: 6, h: 17, center: true, shrink: false, fill: tones[kind].fill }, [
    ui.text(text, { size: 10.5, weight: "medium", color: tones[kind].color, noWrap: true }),
  ])
  return help ? ui.tooltip({}, [node, ui.text(help, { size: 12, wrap: true, maxW: 260 })]) : node
}

/** @param {string} text */
function emptyText(text) {
  const ui = require("@opencode/ui")
  return ui.text(text, { size: 13, color: "text-muted", pad: 16, wrap: true, w: "full" })
}

/** What the panel says when GitHub has more checks or threads than Loom read.
 * @param {import("./pr-history").Detail} pr @param {"checks"|"threads"} kind */
function notLoaded(pr, kind) {
  const shown = (kind === "checks" ? pr.checkItems : pr.threads).length
  const what = kind === "checks" ? "checks" : "review threads"
  return `Only ${shown} of ${shown + (pr.missing?.[kind] ?? 0)} ${what} are loaded. See the rest on GitHub.`
}
/** @param {import("./pr-history").Detail} pr @param {"checks"|"threads"} kind @returns {import("./pr-scroll").Row[]} */
function notLoadedRows(pr, kind) {
  return pr.missing?.[kind] ? [{ id: "not-loaded", render: () => [emptyText(notLoaded(pr, kind))] }] : []
}

// Markdown reads best at about 76 characters a line.
const readingWidth = 560

/** A load error as 2.5 words it: sign-in and install problems as they are, anything else after "Couldn't load". @param {string} error */
function loadError(error) {
  const first = error.split("\n", 1)[0].slice(0, 300)
  return /GitHub CLI|Loom server/.test(first) ? first : t("pr.failed", { message: first })
}
// Translated text with one value set in the code font, as 2.5's merge dialog
// shows branch names. Rune segments can't take 2.5's tinted chip background.
/** @param {string} key @param {string} name @param {string} value @returns {UiRichSegment[]} */
function withCode(key, name, value) {
  const [before, after = ""] = t(key, { [name]: "\u0000" }).split("\u0000")
  return [{ text: before }, { text: value, mono: true, size: 11 }, { text: after }].filter((part) => part.text)
}
// A toolbar action that keeps only its icon in a compact bar. The tooltip then names it.
/** @param {boolean} compact @param {ReturnType<typeof import("./busy-buttons").busyButtons>} buttons
 * @param {{key:string,busy?:boolean,icon:string,text:string,help?:string,size:"small",variant:ButtonVariant,onPress:()=>void}} action */
function toolButton(compact, buttons, action) {
  if (!compact) return buttons.button(action)
  const { text, help, ...rest } = action
  return buttons.icon({ ...rest, label: text, help: help ? `${text}: ${help}` : text })
}
module.exports = {
  withCode,
  loadError,
  t,
  plural,
  rule,
  band,
  toolbar,
  toolButton,
  pill,
  emptyText,
  notLoaded,
  notLoadedRows,
  readingWidth,
}
