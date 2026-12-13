import { createEffect, onCleanup } from "solid-js"
import { caretAt } from "../dom"
import { escapeRegExp, IDENT_CHAR, IDENT_HIGHLIGHT, IDENT_STOPWORDS, MAX_IDENT_RANGES } from "../identifiers"
import type { createScroll } from "./scroll"

export type addIdentifierHighlightDeps = {
  scroller: ReturnType<typeof createScroll>["scroller"]
}

export function addIdentifierHighlight(deps: addIdentifierHighlightDeps) {
  const { scroller } = deps
  // Hovering an identifier marks every use of it in that file with the CSS Custom Highlight API, so no row re-renders.
  createEffect(() => {
    const root = scroller()
    const registry = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : undefined
    if (!root || !registry || typeof Highlight === "undefined") return
    let current = ""
    let currentLines: Element | undefined
    let currentAnchor: Node | undefined
    let raf = 0
    let last: PointerEvent | undefined
    const clear = () => {
      if (!current) return
      registry.delete(IDENT_HIGHLIGHT)
      current = ""
    }
    const update = () => {
      raf = 0
      const event = last
      if (!event || event.buttons !== 0 || !(event.target instanceof Element)) return clear()
      const lines = event.target.closest(".wcp-code")?.closest(".wcp-lines")
      const caret = lines ? caretAt(event.clientX, event.clientY) : undefined
      if (!lines || !caret || caret.node.nodeType !== Node.TEXT_NODE) return clear()
      const text = caret.node.textContent ?? ""
      let start = caret.offset
      let end = caret.offset
      while (start > 0 && IDENT_CHAR.test(text[start - 1])) start--
      while (end < text.length && IDENT_CHAR.test(text[end])) end++
      const word = text.slice(start, end)
      if (word.length < 2 || /^\d/.test(word) || IDENT_STOPWORDS.has(word)) return clear()
      // Caret lookups snap to the nearest character, so only count the word when the pointer is actually over it.
      const probe = document.createRange()
      probe.setStart(caret.node, start)
      probe.setEnd(caret.node, end)
      const rect = probe.getBoundingClientRect()
      const inside =
        event.clientX >= rect.left - 1 &&
        event.clientX <= rect.right + 1 &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      if (!inside) return clear()
      // Syntax highlighting replaces row HTML after first paint, which detaches the old ranges.
      if (current === word && currentLines === lines && currentAnchor?.isConnected) return
      const pattern = new RegExp(`(?<![\\w$])${escapeRegExp(word)}(?![\\w$])`, "g")
      const ranges: Range[] = []
      const walker = document.createTreeWalker(lines, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node && ranges.length < MAX_IDENT_RANGES; node = walker.nextNode()) {
        if (!node.parentElement?.closest(".wcp-code")) continue
        const value = node.textContent ?? ""
        if (!value.includes(word)) continue
        pattern.lastIndex = 0
        for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
          const range = document.createRange()
          range.setStart(node, match.index)
          range.setEnd(node, match.index + word.length)
          ranges.push(range)
        }
      }
      registry.set(IDENT_HIGHLIGHT, new Highlight(...ranges))
      current = word
      currentLines = lines
      currentAnchor = ranges[0]?.startContainer
    }
    const onMove = (event: PointerEvent) => {
      last = event
      if (!raf) raf = requestAnimationFrame(update)
    }
    root.addEventListener("pointermove", onMove, { passive: true })
    root.addEventListener("pointerleave", clear)
    // Virtualized rows remount while scrolling, which would leave ranges pointing at detached nodes.
    root.addEventListener("scroll", clear, { passive: true })
    onCleanup(() => {
      if (raf) cancelAnimationFrame(raf)
      root.removeEventListener("pointermove", onMove)
      root.removeEventListener("pointerleave", clear)
      root.removeEventListener("scroll", clear)
      clear()
    })
  })
}
