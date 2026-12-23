const {
  alertMarker,
  githubRefs,
  splitSuggestions,
  suggestionTarget,
  parseHunkTail,
  taskMarks,
} = require("./generated/reader-text")
const { rule, readingWidth, plural, t } = require("./pr-parts")
const {
  botPreview,
  collapseClosedDetails,
  stripHtmlComments,
  isLongBotComment,
  visibleText,
  textLineCount,
  openAllDetails,
  FOLD_MIN_HIDDEN_CHARS,
} = require("./generated/bot-comments")
/** @typedef {import("../src/rpc/github-types").ReviewThread} Thread */
/** @typedef {import("./pr-scroll").Row} Row */
/** @param {string} href */
function githubLink(href) {
  return (
    href.length <= 2048 &&
    /^https:\/\/github\.com\/[a-z0-9][\w.-]*(?:[/?#][^\s\\]*)?$/i.test(href) &&
    !Array.from(href).some((c) => c.charCodeAt(0) < 32)
  )
}
/** @param {string} src */
function githubImage(src) {
  return (
    src.length <= 2048 &&
    /^https:\/\/(?:github\.com\/user-attachments\/assets|user-images\.githubusercontent\.com|raw\.githubusercontent\.com)\/[\w./%~-]+$/i.test(
      src,
    ) &&
    !src.includes("..")
  )
}
/** @param {string} line @param {string} repo */
function links(line, repo) {
  if (line.length > 4096) return line
  // Respect existing links, code spans, escapes and bare URLs.
  const protectedText = /`+[^`]*`+|!?\[[^\]\n]*\]\([^\n)]*\)|https?:\/\/\S+|<[^>]*>|\\./gi
  let at = 0
  let result = ""
  /** @param {string} part */
  function plain(part) {
    let start = 0
    for (const ref of githubRefs(part, repo)) {
      result += part.slice(start, ref.start) + `[${ref.text}](${ref.url})`
      start = ref.end
    }
    result += part.slice(start)
  }
  for (const match of line.matchAll(protectedText)) {
    plain(line.slice(at, match.index))
    result += match[0]
    at = match.index + match[0].length
  }
  plain(line.slice(at))
  return result
}
/** @typedef {{kind:"markdown",source:string}|{kind:"image",label:string,src:string,href?:string}|{kind:"suggestion",lines:string[],part:number}|{kind:"alert",label:string,source:string}|{kind:"task",index:number,checked:boolean,text:string,depth:number}} Block */
/** @param {string} source @param {string} repo @param {boolean} suggestions */
function blocks(source, repo, suggestions) {
  /** @type {Block[]} */
  const result = []
  const text = source.slice(0, 64000).replace(/[\uD800-\uDBFF]$/, "")
  let images = 0
  // Tasks are numbered as GitHub's copy of the text counts them, including those shown inside alerts.
  let counted = 0
  const parts = suggestions ? splitSuggestions(text) : [/** @type {const} */ ({ kind: "markdown", text })]
  for (const [index, part] of parts.entries()) {
    if (part.kind === "suggestion") {
      result.push({ ...part, part: index })
      continue
    }
    const marks = new Map(taskMarks(part.text).map((at, i) => [at, counted + i]))
    counted += marks.size
    let offset = 0
    let fence = ""
    /** @type {string[]} */
    let pending = []
    function flush() {
      const value = pending.join("\n")
      if (value.trim()) result.push({ kind: "markdown", source: value })
      pending = []
    }
    for (const raw of part.text.split("\n")) {
      const start = offset
      offset += raw.length + 1
      const line = raw.replace(/\r$/, "")
      const marker = /^ {0,3}(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1]
      if (marker || fence) {
        if (!fence) fence = marker || ""
        else if (marker && marker.startsWith(fence) && line.trim() === marker) fence = ""
        pending.push(line)
        continue
      }
      const image = /^\s*(\[)?!\[([^\]]*)\]\(([^)\s]+)\)(?:\]\(([^)\s]+)\))?\s*$/.exec(line)
      if (image && githubImage(image[3]) && !!image[1] === !!image[4] && images < 8) {
        images++
        flush()
        result.push({
          kind: "image",
          label: image[2] || "Image",
          src: image[3],
          href: image[4] && githubLink(image[4]) ? image[4] : undefined,
        })
        continue
      }
      const quote = /^ {0,3}> ?(.*)$/.exec(line)
      const alert = quote && alertMarker(quote[1])
      if (alert) {
        flush()
        result.push({ kind: "alert", label: alert.kind, source: "" })
        continue
      }
      const last = result.at(-1)
      if (quote && !pending.length && last?.kind === "alert") {
        last.source += links(quote[1], repo) + "\n"
        continue
      }
      const box = line.indexOf("[") + 1
      const number = marks.get(start + box)
      if (number !== undefined) {
        flush()
        result.push({
          kind: "task",
          index: number,
          checked: line[box] !== " ",
          text: links(
            line
              .slice(box + 2)
              .trim()
              .replace(/!\[/g, "["),
            repo,
          ),
          depth: Math.floor((/^\s*/.exec(line)?.[0].length ?? 0) / 2),
        })
        continue
      }
      if (!line.trim() && pending.length > 18) flush()
      else pending.push(links(line.replace(/!\[/g, "["), repo))
    }
    flush()
  }
  // Text read in parts can disagree with the whole. No box is safe to tick then.
  if (counted !== taskMarks(text).length) for (const block of result) if (block.kind === "task") block.index = -1
  if (source.length > text.length)
    result.push({ kind: "markdown", source: "Content shortened. Open the PR on GitHub for the full text." })
  return result
}
/** @type {Record<string,{color:Color,icon:IconName}>} */
const alerts = {
  note: { color: "#4493f8", icon: "info" },
  tip: { color: "#3fb950", icon: "help" },
  important: { color: "#ab7df8", icon: "speech-bubble" },
  warning: { color: "#d29922", icon: "warning" },
  caution: { color: "#f85149", icon: "outline-hexagonal-warning" },
}
/** @typedef {{kind:"add"|"del"|"ctx",num?:number,text:string}} Line */
// Numbered diff rows with tinted additions and deletions. Long lines scroll
// sideways rather than wrap, like the 2.5 panel's hunks.
/** @param {Line[]} lines @param {number} [py] */
function diffLines(lines, py = 0) {
  const ui = require("@opencode/ui")
  // A horizontal scroller lays its children in a row and doesn't size to them,
  // so it holds one column of lines and gets their height.
  return ui.col({ w: "full", h: lines.length * 18 + py * 2, py, scrollX: true }, [
    ui.col({ w: "full" }, [
      ...lines.map((line) =>
        ui.row(
          {
            w: "full",
            pr: 10,
            fill: line.kind === "add" ? "#3fb95016" : line.kind === "del" ? "#f8514916" : undefined,
          },
          [
            ui.text(line.num ? String(line.num) : "", {
              w: 40,
              pr: 10,
              size: 11,
              mono: true,
              lineHeight: 18,
              textAlign: "end",
              color: "text-faint",
              shrink: false,
            }),
            ui.text(line.kind === "add" ? "+" : line.kind === "del" ? "−" : "", {
              w: 14,
              size: 11,
              mono: true,
              lineHeight: 18,
              textAlign: "center",
              shrink: false,
              color: line.kind === "add" ? "status-success" : line.kind === "del" ? "status-danger" : "text-muted",
            }),
            ui.text(line.text, {
              size: 11,
              mono: true,
              lineHeight: 18,
              noWrap: true,
              shrink: false,
              color: line.kind === "ctx" ? "text-muted" : "text-base",
            }),
          ],
        ),
      ),
    ]),
  ])
}
/** @param {WindowContext["services"]["System"]} system @param {WindowContext} ctx @param {()=>void} exit @param {()=>void} change */
function markdownRenderer(system, ctx, exit, change) {
  const ui = require("@opencode/ui")
  const { Dialog, Sessions } = ctx.services
  /** @type {Extract<Block,{kind:"image"}>|undefined} */
  let selected
  // Rune cannot draw ui.image in virtualList.renderRow. Only load the
  // attachment after a click, in the dialog's own render context.
  ctx.AddDialog({
    id: "pr-image",
    title: "Review image",
    size: "large",
    onDismiss: () => {
      selected = undefined
    },
    render: () => {
      const block = selected
      if (!block) return ui.col({}, [])
      const href = block.href
      const image = ui.image(
        { src: block.src, w: "full", grow: 1, minH: 120, fit: "contain", preview: !href, label: block.label },
        [ui.text("Image unavailable", { size: 12 })],
      )
      return ui.col({ w: "full", h: "full", pad: 14, gap: 8 }, [
        ui.text(block.label, { size: 14, weight: "semibold", truncate: true, w: "full" }),
        href
          ? ui.col(
              { key: "loom-linked-image", w: "full", grow: 1, help: href, onPress: () => system.OpenExternal(href) },
              [image],
            )
          : image,
        ui.button({ text: "Close", onPress: () => Dialog.Close() }),
      ])
    },
  })
  /** @param {string} source */
  const markdown = (source) =>
    ui.markdown({
      source,
      size: "normal",
      w: "full",
      onLink: (e) => {
        if (e.href && githubLink(e.href)) system.OpenExternal(e.href)
      },
    })
  /** @type {Set<string>} */
  const expandedBots = new Set()
  /** @typedef {{key?:string,bot?:boolean,thread?:Thread,commit?:Map<number,UiNode>,task?:(index:number)=>(()=>void)|undefined}} BodyOptions */
  /** @param {Block} block @param {BodyOptions} [options] */
  function render(block, options = {}) {
    if (block.kind === "markdown") return markdown(block.source)
    if (block.kind === "alert") {
      const tone = alerts[block.label] ?? alerts.note
      return ui.row({ w: "full", pl: 12, py: 4 }, [
        ui.box({ pin: { left: 0, top: 0, bottom: 0 }, w: 3, fill: tone.color }, []),
        ui.col({ w: "full", gap: 4 }, [
          ui.row({ gap: 6, align: "center" }, [
            ui.icon(tone.icon, { size: 14, color: tone.color }),
            ui.text(block.label[0].toUpperCase() + block.label.slice(1), {
              size: 12.5,
              weight: "semibold",
              color: tone.color,
            }),
          ]),
          markdown(block.source),
        ]),
      ])
    }
    if (block.kind === "task") {
      const toggle = block.index < 0 ? undefined : options.task?.(block.index)
      // A checkbox can't format its label, so text with any markup is drawn beside it.
      const formatted = /[*_`~[\]<>\\&]|:\/\//.test(block.text)
      return ui.row({ w: "full", pl: block.depth * 18, gap: formatted ? 8 : undefined }, [
        ui.checkbox({
          key: `loom-pr-task-${options.key}-${block.index}`,
          text: formatted ? "" : block.text,
          label: block.text,
          checked: block.checked,
          disabled: !toggle,
          onChange: () => toggle?.(),
        }),
        ...(formatted ? [ui.col({ grow: 1, minW: 0 }, [markdown(block.text)])] : []),
      ])
    }
    if (block.kind === "image") {
      return ui.button({
        text: "View image · " + block.label,
        size: "small",
        variant: "ghost-muted",
        icon: "photo",
        help: block.src,
        onPress: () => {
          const session = Sessions.Routed()
          exit()
          task.defer(() => {
            if (!session || Sessions.Routed()?.id !== session.id || Dialog.AnyOpen()) return
            selected = block
            Dialog.Open("pr-image")
          })
        },
      })
    }
    const target = options.thread && suggestionTarget(options.thread)
    const commit = options.commit?.get(block.part)
    /** @type {Line[]} */
    const lines = []
    for (const [i, text] of (target?.lines ?? []).entries())
      lines.push({ kind: "del", num: (target?.start ?? 0) + i, text })
    for (const text of block.lines) lines.push({ kind: "add", text })
    return ui.col({ w: "full", my: 6, radius: 6, border: "border-base", clip: true }, [
      ui.row({ w: "full", minH: 28, pl: 10, pr: 4, py: 2, gap: 6, align: "center" }, [
        rule("bottom"),
        ui.text("Suggested change", {
          size: 11.5,
          opacity: 0.85,
          grow: 1,
          minW: 0,
          truncate: true,
        }),
        ...(commit ? [commit] : []),
      ]),
      ...(block.lines.length || target ? [diffLines(lines, 3)] : []),
      ...(block.lines.length
        ? []
        : [ui.text("Deletes the commented lines", { size: 11.5, color: "text-muted", px: 10, py: 6 })]),
    ])
  }
  // A long bot comment folds to its first line and any alerts, so a warning at
  // the end of a report still shows. Whether it folds depends only on text
  // outside closed <details>.
  /** @param {string} source @param {string} repo @param {BodyOptions} [options] */
  function body(source, repo, options = {}) {
    const key = options.key || ""
    const shown = options.bot ? collapseClosedDetails(stripHtmlComments(source)) : ""
    const preview = options.bot ? botPreview(source) : ""
    const foldable =
      !!options.bot &&
      isLongBotComment(shown) &&
      visibleText(shown).length - visibleText(preview).length >= FOLD_MIN_HIDDEN_CHARS
    const folded = foldable && !expandedBots.has(key)
    const hidden = Math.max(0, textLineCount(openAllDetails(source)) - textLineCount(preview))
    const label = !folded ? t("pr.showLess") : hidden > 0 ? plural("pr.showMoreLines", hidden) : t("pr.showMore")
    return ui.col({ gap: 5, w: "full", maxW: readingWidth }, [
      ...blocks(folded ? preview : source, repo, !!options.thread && !folded).map((block) =>
        render(block, folded ? { key } : options),
      ),
      ...(foldable
        ? [
            ui.frame(
              {
                key: "loom-bot-more-" + key,
                role: "button",
                focusable: true,
                label,
                mt: -1,
                onPress: () => {
                  if (!expandedBots.delete(key)) expandedBots.add(key)
                  change()
                },
              },
              [ui.text(label, { size: 11.5, color: "#4f94f4" })],
            ),
          ]
        : []),
    ])
  }
  /** @param {string} source @param {string} repo @param {BodyOptions["task"]} [task] @returns {Row[]} */
  function description(source, repo, task) {
    return blocks(source, repo, false).map((block, index, all) => ({
      id: `description:${index}`,
      render: () => [
        ui.col(
          { w: "full", maxW: readingWidth + 32, px: 16, pt: index ? 5 : 12, pb: index === all.length - 1 ? 16 : 0 },
          [render(block, { key: "description", task })],
        ),
      ],
    }))
  }
  /** @param {Thread} thread */
  function hunk(thread) {
    const tail = parseHunkTail(thread.diffHunk)
    if (!tail.length) return []
    return [ui.col({ w: "full", fill: "#80808005", opacity: 0.82 }, [rule("bottom", "#8080800f"), diffLines(tail, 3)])]
  }
  return { body, description, hunk }
}
module.exports = { markdownRenderer, blocks, githubLink, githubImage, links }
