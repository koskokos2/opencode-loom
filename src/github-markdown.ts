// GitHub renders some comment Markdown its own way: suggestion blocks, alerts, references such as #123, and the
// <relative-time> tags bots write. These helpers bring the host's plain Markdown closer to what GitHub shows.

export type MarkdownPart = { kind: "markdown"; text: string } | { kind: "suggestion"; lines: string[] }

// After its opening backticks, a fence has no more on that line: "```npm i```" is code within a paragraph.
const FENCE_OPEN = /^ {0,3}(`{3,}(?!.*`)|~{3,})[ \t]*(\S*)/

/** The comment split around its ```suggestion blocks, in order; other fenced code stays in the Markdown parts. */
export function splitSuggestions(markdown: string): MarkdownPart[] {
  const parts: MarkdownPart[] = []
  let text: string[] = []
  let suggestion: string[] | undefined
  let fence: string | undefined
  const flush = () => {
    if (text.some((line) => line.trim())) parts.push({ kind: "markdown", text: text.join("\n") })
    text = []
  }
  for (const raw of markdown.split("\n")) {
    const line = raw.replace(/\r$/, "")
    const opened = FENCE_OPEN.exec(line)
    if (fence) {
      const closes = opened && !opened[2] && opened[1][0] === fence[0] && opened[1].length >= fence.length
      if (closes) {
        fence = undefined
        if (suggestion) {
          parts.push({ kind: "suggestion", lines: suggestion })
          suggestion = undefined
          continue
        }
      } else if (suggestion) {
        suggestion.push(line)
        continue
      }
      text.push(raw)
      continue
    }
    if (opened) {
      fence = opened[1]
      if (opened[2]?.toLowerCase() === "suggestion") {
        flush()
        suggestion = []
        continue
      }
    }
    text.push(raw)
  }
  // An unclosed suggestion runs to the end, as GitHub renders it.
  if (suggestion) parts.push({ kind: "suggestion", lines: suggestion })
  flush()
  return parts
}

export const suggestionsOf = (markdown: string) =>
  splitSuggestions(markdown).flatMap((part) => (part.kind === "suggestion" ? [part.lines] : []))

export type HunkLine = { kind: "ctx" | "add" | "del"; num?: number; text: string }

/** Every line of a GitHub diff hunk, numbered on its side: old numbers for removed lines, new numbers otherwise. */
export function hunkLines(hunk: string): HunkLine[] {
  const out: HunkLine[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const raw of hunk.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (header) {
      oldLine = Number(header[1])
      newLine = Number(header[2])
      inHunk = true
      continue
    }
    if (!inHunk || raw.startsWith("\\")) continue
    if (raw.startsWith("+")) out.push({ kind: "add", num: newLine++, text: raw.slice(1) })
    else if (raw.startsWith("-")) out.push({ kind: "del", num: oldLine++, text: raw.slice(1) })
    else if (raw.startsWith(" ")) {
      oldLine++
      out.push({ kind: "ctx", num: newLine++, text: raw.slice(1) })
    }
  }
  return out
}

/** Lines `start`–`end` of the hunk's new side, or undefined when the hunk doesn't hold all of them. */
export function hunkRange(hunk: string, start: number, end: number): string[] | undefined {
  const lines = hunkLines(hunk).filter(
    (line) => line.kind !== "del" && line.num !== undefined && line.num >= start && line.num <= end,
  )
  if (lines.length !== end - start + 1) return undefined
  return lines.map((line) => line.text.replace(/\r$/, ""))
}

/** Bots write GitHub's <relative-time> element, which the host drops; <time> keeps the date so it can be shown. */
export const withTimeTags = (markdown: string) =>
  markdown.replace(/<relative-time\b([^>]*)>([\s\S]*?)<\/relative-time>/gi, "<time$1>$2</time>")

export const ALERT_KINDS = ["note", "tip", "important", "warning", "caution"] as const
export type AlertKind = (typeof ALERT_KINDS)[number]
const ALERT_MARKER = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i

/** The alert kind a blockquote's first paragraph opens with, and how many characters the marker takes. */
export function alertMarker(text: string): { kind: AlertKind; length: number } | undefined {
  const match = ALERT_MARKER.exec(text)
  const kind = match?.[1].toLowerCase()
  const known = ALERT_KINDS.find((alert) => alert === kind)
  return match && known ? { kind: known, length: match[0].length } : undefined
}

export type GithubRef = { start: number; end: number; text: string; url: string }

// `owner/repo#123` or `#123`; `@user` or `@org/team`; a commit hash of 7–12 characters or a full 40. Hashes need a
// letter and a digit, so plain numbers and words such as "deadbeef" stay text, and 32-character IDs aren't hashes.
const REF =
  /(?<![\w/.#-])(?:([A-Za-z0-9][\w.-]*\/[\w.-]+)?#(\d+)\b|@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?:\/([\w-]+))?(?![\w@-])|([0-9a-f]{40}|[0-9a-f]{7,12})(?![\w-]))/g

/** GitHub's automatic links in a run of plain text, for a comment on `repo`. */
export function githubRefs(text: string, repo: string): GithubRef[] {
  const refs: GithubRef[] = []
  for (const match of text.matchAll(REF)) {
    const [whole] = match
    // A group that took no part in the match is undefined.
    const groups: (string | undefined)[] = match.slice(1)
    const [otherRepo, issue, login, team, sha] = groups
    const start = match.index
    let url: string | undefined
    if (issue) url = `https://github.com/${otherRepo ?? repo}/issues/${issue}`
    else if (login) {
      // `@org/team` links only for the repo's own organization, so a package scope such as `@types/node` doesn't.
      if (team && login.toLowerCase() !== repo.split("/")[0].toLowerCase()) {
        refs.push({
          start,
          end: start + 1 + login.length,
          text: `@${login}`,
          url: `https://github.com/${login}`,
        })
        continue
      }
      url = team ? `https://github.com/orgs/${login}/teams/${team}` : `https://github.com/${login}`
    } else if (sha && /\d/.test(sha) && /[a-f]/.test(sha)) url = `https://github.com/${repo}/commit/${sha}`
    if (url) refs.push({ start, end: start + whole.length, text: whole, url })
  }
  return refs
}

const ALERT_ICONS: Record<AlertKind, string> = {
  note: '<circle cx="8" cy="8" r="6"/><path d="M8 7.5v3.5M8 5h.01"/>',
  tip: '<path d="M6 12.5h4M6.5 14.5h3M8 1.5a4.5 4.5 0 0 0-2.5 8.2V11h5V9.7A4.5 4.5 0 0 0 8 1.5z"/>',
  important: '<path d="M2.5 3h11v7.5h-6l-3 2.5v-2.5h-2z"/><path d="M8 5v2.5M8 9h.01"/>',
  warning: '<path d="M8 2l6.5 11.5h-13z"/><path d="M8 6.5V9M8 11h.01"/>',
  caution: '<path d="M5.5 1.5h5l4 4v5l-4 4h-5l-4-4v-5z"/><path d="M8 5v3.5M8 10.5h.01"/>',
}
const ALERT_TITLES: Record<AlertKind, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
}

const SKIP_LINKS = "a, code, pre, kbd, script, style, textarea, button, svg, [data-gh-ref], [data-no-refs]"

// The native reader imports the parsers in a runtime without Intl.
let relativeFormat: Intl.RelativeTimeFormat | undefined
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["week", 7 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
]

/** "3 hours ago" or "in 2 days", as GitHub words <relative-time>. */
export function relativeTime(at: number, now: number) {
  relativeFormat ??= new Intl.RelativeTimeFormat("en", { numeric: "auto" })
  const diff = at - now
  for (const [unit, size] of UNITS) {
    if (Math.abs(diff) >= size) return relativeFormat.format(Math.round(diff / size), unit)
  }
  return "just now"
}

/**
 * Applies GitHub's rendering to the host's Markdown under `root` whenever it renders: styled alerts, linked references
 * and relative times. `afterRender` runs after each pass, for callers' own touch-ups. Returns a function that redraws
 * the relative times, for a ticking clock.
 */
export function decorateMarkdown(
  root: HTMLElement,
  options: { repo: () => string | undefined; open: (url: string) => void; afterRender?: () => void },
) {
  const alerts = () => {
    for (const quote of root.querySelectorAll<HTMLElement>("blockquote:not([data-alert])")) {
      const first = quote.firstElementChild
      if (!(first instanceof HTMLParagraphElement)) continue
      const lead = first.firstChild
      if (!(lead instanceof Text)) continue
      const marker = alertMarker(lead.data)
      if (!marker) continue
      lead.data = lead.data.slice(marker.length)
      if (lead.nextSibling instanceof HTMLBRElement && !lead.data.trim()) lead.nextSibling.remove()
      if (!first.textContent.trim() && !first.querySelector("img")) first.remove()
      quote.dataset.alert = marker.kind
      const title = document.createElement("p")
      title.className = "wpr-alert-title"
      title.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ALERT_ICONS[marker.kind]}</svg>`
      title.append(ALERT_TITLES[marker.kind])
      quote.prepend(title)
    }
  }

  const links = () => {
    const repo = options.repo()
    if (!repo) return
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest(SKIP_LINKS) || !(node instanceof Text) || !/[#@0-9a-f]/.test(node.data)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    })
    const nodes: Text[] = []
    while (walker.nextNode()) if (walker.currentNode instanceof Text) nodes.push(walker.currentNode)
    for (const node of nodes) {
      const refs = githubRefs(node.data, repo)
      if (refs.length === 0) continue
      const fragment = document.createDocumentFragment()
      let at = 0
      for (const ref of refs) {
        if (ref.start > at) fragment.append(node.data.slice(at, ref.start))
        const link = document.createElement("a")
        link.href = ref.url
        link.target = "_blank"
        link.rel = "noopener noreferrer"
        link.dataset.ghRef = ""
        link.textContent = ref.text
        fragment.append(link)
        at = ref.end
      }
      if (at < node.data.length) fragment.append(node.data.slice(at))
      node.replaceWith(fragment)
    }
  }

  const times = () => {
    const now = Date.now()
    for (const time of root.querySelectorAll<HTMLTimeElement>("time[datetime]")) {
      const at = Date.parse(time.dateTime)
      if (!Number.isFinite(at)) continue
      if (!time.title) time.title = time.textContent.trim() || new Date(at).toLocaleString()
      const text = relativeTime(at, now)
      if (time.textContent !== text) time.textContent = text
    }
  }

  const pass = () => {
    alerts()
    links()
    times()
    options.afterRender?.()
    // Drop the records this pass caused, so it doesn't run again on its own changes.
    observer.takeRecords()
  }
  const observer = new MutationObserver(pass)
  observer.observe(root, { childList: true, subtree: true })
  queueMicrotask(pass)

  // The host opens every Markdown image in a preview, even one inside a link. On GitHub a linked image is a button,
  // such as a bot's "Request review" or a status badge, so it follows the link instead; so do the references linked
  // above. Capturing on the root runs before the image's own handler.
  const linkOf = (event: Event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const anchor =
      target.closest<HTMLAnchorElement>("a[data-gh-ref]") ??
      (target instanceof HTMLImageElement ? target.closest("a") : null)
    const href = anchor?.getAttribute("href") ?? ""
    return /^https?:\/\//i.test(href) ? href : undefined
  }
  const follow = (event: Event, href: string) => {
    event.preventDefault()
    event.stopPropagation()
    options.open(href)
  }
  root.addEventListener(
    "click",
    (event) => {
      const href = linkOf(event)
      if (href && event.button === 0) follow(event, href)
    },
    true,
  )
  root.addEventListener(
    "keydown",
    (event) => {
      const href = linkOf(event)
      if (href && event.target instanceof HTMLImageElement && (event.key === "Enter" || event.key === " "))
        follow(event, href)
    },
    true,
  )

  return {
    tick: () => {
      times()
      observer.takeRecords()
    },
    dispose: () => observer.disconnect(),
  }
}
