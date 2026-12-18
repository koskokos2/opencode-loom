const {
  alertMarker,
  githubRefs,
  splitSuggestions,
  suggestionTarget,
  parseHunkTail,
  taskMarks,
} = require("./generated/reader-text")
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
/** @typedef {{kind:"markdown",source:string}|{kind:"image",label:string,src:string,href?:string}|{kind:"suggestion",lines:string[]}|{kind:"alert",label:string,source:string}} Block */
/** @param {string} source @param {string} repo @param {boolean} suggestions */
function blocks(source, repo, suggestions) {
  /** @type {Block[]} */
  const result = []
  const text = source.slice(0, 64000).replace(/[\uD800-\uDBFF]$/, "")
  let images = 0
  const parts = suggestions ? splitSuggestions(text) : [/** @type {const} */ ({ kind: "markdown", text })]
  for (const part of parts) {
    if (part.kind === "suggestion") {
      result.push(part)
      continue
    }
    const marks = new Set(taskMarks(part.text))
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
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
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
      const rendered = marks.has(start + box)
        ? line.slice(0, box - 1) + (line[box] === " " ? "☐" : "☑") + line.slice(box + 2)
        : line
      if (!line.trim() && pending.length > 18) flush()
      else pending.push(links(rendered.replace(/!\[/g, "["), repo))
    }
    flush()
  }
  if (source.length > text.length)
    result.push({ kind: "markdown", source: "Content shortened. Open the PR on GitHub for the full text." })
  return result
}
/** @param {WindowContext["services"]["System"]} system @param {WindowContext} ctx @param {()=>void} exit */
function markdownRenderer(system, ctx, exit) {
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
  /** @param {Block} block @param {Thread} [thread] */
  function render(block, thread) {
    if (block.kind === "markdown") return markdown(block.source)
    if (block.kind === "alert")
      return ui.col({ w: "full", pad: 8, gap: 4, fill: "surface-1", radius: 6 }, [
        ui.text(block.label.toUpperCase(), {
          weight: "semibold",
          size: 12,
          color: ["warning", "caution"].includes(block.label) ? "status-warning" : "text-strong",
        }),
        markdown(block.source),
      ])
    if (block.kind === "image") {
      return ui.button({
        text: "View image · " + block.label,
        size: "small",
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
    const target = thread && suggestionTarget(thread)
    return ui.col({ w: "full", pad: 8, fill: "surface-1", radius: 6, gap: 3 }, [
      ui.text("Suggested change" + (target && !target.atHead ? " · Original revision" : ""), {
        size: 12,
        weight: "semibold",
      }),
      ...(target
        ? [
            ui.text(target.lines.map((l) => "− " + l).join("\n"), {
              mono: true,
              size: 12,
              color: "status-danger",
              wrap: true,
              w: "full",
            }),
          ]
        : []),
      ui.text(block.lines.map((l) => "+ " + l).join("\n") || "Delete selected lines", {
        mono: true,
        size: 12,
        color: "status-success",
        wrap: true,
        w: "full",
      }),
    ])
  }
  /** @param {string} source @param {string} repo @param {Thread} [thread] */
  function body(source, repo, thread) {
    return ui.col(
      { gap: 5, w: "full" },
      blocks(source, repo, !!thread).map((block) => render(block, thread)),
    )
  }
  /** @param {string} source @param {string} repo @returns {Row[]} */
  function description(source, repo) {
    return blocks(source, repo, false).map((block, index) => ({
      id: `description:${index}`,
      render: () => [render(block)],
    }))
  }
  /** @param {Thread} thread */
  function hunk(thread) {
    const tail = parseHunkTail(thread.diffHunk)
    return tail.length
      ? [
          ui.col(
            { w: "full", fill: "surface-1", radius: 6, pad: 6 },
            tail.map((line) =>
              ui.text(`${line.num || ""} ${line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "} ${line.text}`, {
                mono: true,
                size: 12,
                w: "full",
                wrap: true,
                color: line.kind === "add" ? "status-success" : line.kind === "del" ? "status-danger" : "text-muted",
              }),
            ),
          ),
        ]
      : []
  }
  return { body, description, hunk }
}
module.exports = { markdownRenderer, blocks, githubLink, githubImage, links }
