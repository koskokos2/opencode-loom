import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

// Pages publishes docs/ alone, and the presentation must also work from a local file, so the Changes stylesheet is
// copied with its @import parts inlined. docs/desktop/tree.css belongs to the site and is edited there.
const inlineImports = async (file) => {
  const kept = []
  const parts = []
  for (const line of (await readFile(file, "utf8")).trimEnd().split("\n")) {
    const part = /^@import "(.+)";$/.exec(line)?.[1]
    if (part) parts.push((await readFile(join(dirname(file), part), "utf8")).trimEnd())
    else kept.push(line)
  }
  return [...kept, parts.join("\n\n")].join("\n") + "\n"
}
await mkdir("docs/desktop", { recursive: true })
await writeFile("docs/desktop/changes.css", await inlineImports("src/changes.css"))

const symbols = []
const names = { "context-all": "ctx-all", "context-more": "ctx-more", "context-less": "ctx-less" }
for (const file of (await readdir("src/icons")).filter((f) => f.endsWith(".svg")).sort()) {
  const name = file.slice(0, -4)
  const svg = (await readFile(`src/icons/${file}`, "utf8")).trim()
  symbols.push(svg.replace("<svg ", `<symbol id="i-${names[name] ?? name}" `).replace("</svg>", "</symbol>"))
}
await writeFile(
  "docs/desktop/icons.js",
  `document.querySelector("#desktop-symbols").innerHTML = ${JSON.stringify(symbols.join("\n"))}\n`,
)

const textFiles = (await readdir("src/gui/text")).filter((f) => f.endsWith(".ts")).sort()
const gui = (await Promise.all(textFiles.map((f) => readFile(`src/gui/text/${f}`, "utf8")))).join("\n")
const strings = {}
for (const key of [
  "pr.fixCiPrompt",
  "pr.approveDescription",
  "pr.requestChangesDescription",
  "pr.closeDescription",
  "pr.closeCommentPlaceholder",
  "git.runningWarning",
  "changes.revertDescription",
  "prompts.context",
  "prompts.resetDescription",
]) {
  const literal = gui.match(new RegExp(`"${key.replaceAll(".", "\\.")}":\\s*("(?:\\\\.|[^"\\\\])*")`))?.[1]
  if (!literal) throw new Error(`Missing preview string: ${key}`)
  strings[key] = JSON.parse(literal)
}

// Renders the Markdown subset CHANGELOG.md uses: headings, paragraphs, flat bullet lists, and inline
// code, bold, links and <kbd>. Anything else fails the build rather than publishing raw Markdown.
const escapeHtml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
const inline = (text) =>
  text
    .split(/(`[^`]+`)/)
    .map((part, i) =>
      i % 2
        ? `<code>${escapeHtml(part.slice(1, -1))}</code>`
        : escapeHtml(part)
            .replace(/&lt;(\/?)kbd&gt;/g, "<$1kbd>")
            .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
            .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>'),
    )
    .join("")
const longDate = (iso) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  })

const blocks = []
const wordCount = (text) => text.match(/\S+/g)?.length ?? 0
let day = 0
let latestWords = 0
let list = null
let paragraph = null
const flush = () => {
  if (day === 1) {
    if (paragraph) latestWords += wordCount(paragraph.join(" "))
    for (const item of list ?? []) {
      const words = wordCount(item)
      latestWords += words
      if (words > 35) console.warn(`CHANGELOG.md: consider shortening this ${words}-word bullet: ${item.slice(0, 60)}…`)
    }
  }
  if (paragraph) blocks.push(`<p>${inline(paragraph.join(" "))}</p>`)
  if (list) blocks.push(`<ul>\n${list.map((item) => `  <li>${inline(item)}</li>`).join("\n")}\n</ul>`)
  list = paragraph = null
}
for (const [index, line] of (await readFile("CHANGELOG.md", "utf8")).split("\n").entries()) {
  const heading = line.match(/^(#{1,3}) (.+)$/)
  if (heading) {
    flush()
    const [, hashes, text] = heading
    const date = hashes === "##" && text.match(/^\d{4}-\d{2}-\d{2}$/)
    if (date && !day++) strings["changelog.updated"] = longDate(text)
    blocks.push(
      date
        ? `<h2 id="${text}"><time datetime="${text}">${longDate(text)}</time></h2>`
        : `<h${hashes.length}>${inline(text)}</h${hashes.length}>`,
    )
  } else if (line.startsWith("- ")) {
    if (paragraph) flush()
    ;(list ??= []).push(line.slice(2))
  } else if (/^ {2}\S/.test(line) && list) {
    list[list.length - 1] += ` ${line.trim()}`
  } else if (!line.trim()) {
    flush()
  } else if (/^(\s|>|\||#|[*+] |\d+\. |```)/.test(line)) {
    throw new Error(`CHANGELOG.md:${index + 1}: unsupported Markdown for the site: ${line}`)
  } else {
    if (list) flush()
    ;(paragraph ??= []).push(line)
  }
}
flush()
if (latestWords > 180)
  console.warn(`CHANGELOG.md: the newest day has ${latestWords} words. Consider merging related bullets.`)
await writeFile("docs/desktop/strings.js", `const desktopText = ${JSON.stringify(strings, null, 2)}\n`)
const page = await readFile("docs/changelog.html", "utf8")
const start = "<!-- changelog:start -->"
const end = "<!-- changelog:end -->"
if (!page.includes(start) || !page.includes(end))
  throw new Error("docs/changelog.html is missing its changelog markers")
await writeFile(
  "docs/changelog.html",
  page.slice(0, page.indexOf(start) + start.length) +
    `\n${blocks.join("\n").replace(/^/gm, "        ")}\n        ` +
    page.slice(page.indexOf(end)),
)
