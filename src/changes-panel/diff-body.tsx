import type { Context, Ui } from "@opencode/plugin/gui"
import { createDiffRows } from "./diff-body/diff-rows"
import { createRowRender } from "./diff-body/row-render"
import { createHighlighting } from "./diff-body/highlighting"
import { createLineLookup } from "./diff-body/line-lookup"
import { createVirtualRows } from "./diff-body/virtual-rows"
import { createImageView } from "./diff-body/image-view"
import type { JSX } from "solid-js"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js"
import { createStore, reconcile, unwrap } from "solid-js/store"
import { blocksOf, type ScopeRef, scopesOf } from "../diff/blocks"
import { blendedPairsOf, inlineDiffsOf } from "../diff/inline"
import { movedBlocksOf } from "../diff/moved"
import { type DiffLine, parsePatch } from "../diff/parse"
import { languageOf } from "../highlight"
import { isRasterImagePath, isSvgPath } from "../image-types"
import type { Lane } from "../requests"
import { LoadingText } from "./loading-text"
import type { FileDiff } from "../rpc/git-types"
import { diffCache } from "./caches"
import type { ChangesPanelDeps } from "./deps"
import type { DiffBodyProps } from "./diff-body-props"
import { prefersReducedMotion } from "./dom"
import { countsIn, isLargeDiff, minimizedOf } from "./file-state"
import { formatBytes } from "./format"
import type { createImageCompare } from "./image-compare"
import { wholePairs } from "./line-selection"
import { FILE_HEAD_HEIGHT, FLASH_MS, LINE_HEIGHT, STICKY_SCOPE_HEIGHT, WRAP_CHUNK_SIZE } from "./layout"
import { findRowStart, type GapState, showInGap } from "./rows"
import { type LineAnchor, spotLineOf } from "./scroll-spot"
import { showsCode } from "./view/code-selection"

export type DiffBodyDeps = {
  ctx: Context
  deps: ChangesPanelDeps
  ImageCompare: ReturnType<typeof createImageCompare>["ImageCompare"]
  LfsBadge: ReturnType<typeof createImageCompare>["LfsBadge"]
  read: <T>(lane: Lane, label: string, task: () => Promise<T>, signal?: AbortSignal) => Promise<T>
  ui: Ui
}

export function createDiffBody(input: DiffBodyDeps) {
  const { ctx, deps, ImageCompare, LfsBadge, read, ui } = input

  // A file's diff, loaded once it scrolls near the visible area of `root`.
  function DiffBody(props: DiffBodyProps): JSX.Element {
    const counts = () => countsIn(props.file, props.mode)
    const cacheKey = () => contentKey(props.ignoreWhitespace)
    // Images ignore the whitespace setting, so toggling it doesn't reload them.
    const imageKey = () => contentKey(false)
    const contentKey = (ignoreWhitespace: boolean) =>
      [
        props.directory,
        props.file.path,
        props.mode,
        ignoreWhitespace ? "w" : "",
        counts().added,
        counts().deleted,
        props.file.staged ?? "",
        props.file.unstaged ?? "",
        props.file.stamp ?? "",
        props.range?.from ?? "",
        props.range?.to ?? "",
      ].join("\n")
    // A diff already fetched shows straight away, so a section scrolled back into the window keeps its height.
    const [near, setNear] = createSignal(untrack(() => diffCache.has(cacheKey())))
    const forced = () => props.forced
    const placeholderStyle = (): JSX.CSSProperties => ({
      "box-sizing": "border-box",
      height: `${props.estimatedHeight}px`,
      "min-height": "0",
    })
    let placeholder: HTMLDivElement | undefined
    createEffect(() => {
      if (near() || !placeholder) return
      const observer = new IntersectionObserver(
        (entries) => entries.some((entry) => entry.isIntersecting) && setNear(true),
        {
          root: props.root ?? null,
          rootMargin: "800px 0px",
        },
      )
      observer.observe(placeholder)
      onCleanup(() => observer.disconnect())
    })
    const [diff, setDiff] = createSignal<FileDiff>()
    const [failed, setFailed] = createSignal<string>()
    /** What's compared, whichever version of the file is on screen. */
    const comparison = () =>
      [
        props.directory,
        props.file.oldPath ?? "",
        props.mode,
        props.ignoreWhitespace ? "w" : "",
        props.range?.from ?? "",
        props.range?.to ?? "",
      ].join("\n")
    const [shownFor, setShownFor] = createSignal<string>()
    const isCurrent = () => shownFor() === comparison()
    const [open, setOpen] = createStore<GapState["open"]>({})

    const minimized = () => minimizedOf(props.file, props.mode)
    // An SVG preview needs no text diff, so the summary a large or deleted SVG starts as doesn't stand in its way.
    const gated = () =>
      !forced() && !props.svgPreview && !props.noPatch && (!!minimized() || isLargeDiff(props.file, props.mode))
    const gateLabel = () => {
      const { added, deleted } = counts()
      const kind = minimized()
      if (kind === "deleted") return ctx.t("changes.deletedFile", { deleted })
      if (kind === "lockfile") return ctx.t("changes.lockfile", { added, deleted })
      return ctx.t("changes.largeDiff", { added, deleted })
    }
    const binaryLabel = ({ oldSize, newSize, lfsMove }: FileDiff) => {
      if (oldSize !== undefined && newSize !== undefined) {
        const key =
          lfsMove === "in" ? "changes.lfsMovedIn" : lfsMove === "out" ? "changes.lfsMovedOut" : "changes.binaryChanged"
        return ctx.t(key, { from: formatBytes(oldSize), to: formatBytes(newSize) })
      }
      if (newSize !== undefined) return ctx.t("changes.binaryAdded", { size: formatBytes(newSize) })
      if (oldSize !== undefined) return ctx.t("changes.binaryDeleted", { size: formatBytes(oldSize) })
      return ctx.t("changes.binary")
    }

    // Raster images preview once git confirms the change is binary (LFS pointer diffs count); SVGs on request.
    const showImage = createMemo(
      () =>
        props.mode !== "turn" &&
        props.patch === undefined &&
        (isSvgPath(props.file.path) ? props.svgPreview : isRasterImagePath(props.file.path) && !!diff()?.binary),
    )
    const { imageView, outdated, retry } = createImageView({
      cacheKey,
      comparison,
      ctx,
      isCurrent,
      deps,
      diff,
      failed,
      gated,
      ImageCompare,
      imageKey,
      near,
      props,
      read,
      setDiff,
      setFailed,
      setShownFor,
      showImage,
    })

    // An SVG shown as a preview has no lines to lay out, highlight or mark on the minimap.
    const lines = createMemo(() => parsePatch(props.svgPreview ? "" : (diff()?.patch ?? "")))
    const unmarkedConflict = () => props.file.staged === "U" && props.mode !== "range" && lines().length === 0
    // A memo, as hosts can report every preference again when one changes, and new blocks drop the selection.
    const contextLines = createMemo(() => props.contextLines)
    const blocks = createMemo(() => blocksOf(lines(), contextLines()))
    const inline = createMemo(() => inlineDiffsOf(lines()))
    const moved = createMemo(() => movedBlocksOf(lines()))
    const blended = createMemo(() => blendedPairsOf(lines(), moved()))
    const scopes = createMemo(() => scopesOf(lines()))
    const srLabels = {
      add: ctx.t("changes.sr.added"),
      del: ctx.t("changes.sr.removed"),
      blended: ctx.t("changes.sr.modified"),
      moved: ctx.t("changes.sr.moved"),
    }
    const srLabelOf = (kind: DiffLine["kind"] | "blended" | undefined, isMoved: boolean) => {
      if (isMoved) return srLabels.moved
      return kind === "add" || kind === "del" || kind === "blended" ? srLabels[kind] : undefined
    }
    // Skip syntax highlighting only when no grammar exists or lines look minified; windowed highlighting handles long files.
    const skipHl = createMemo(() => {
      if (!languageOf(props.file.path)) return true
      const all = lines()
      if (all.length === 0) return true
      for (const line of all) if (line.text.length > 2_000) return true
      return false
    })

    // A changed patch resets expanded gaps and the line selection, whose indices no longer match; the same patch shown
    // again after the section was unmounted gets its gaps back.
    const shownKey = () => `${props.contextLines}\n${props.showAllLines}\n${diff()?.patch ?? ""}`
    let restore = untrack(() => props.savedGaps.get())
    /** The lines whose gaps and selection are settled. Until then the selection counts the lines of the diff before. */
    const [settled, setSettled] = createSignal<readonly DiffLine[] | undefined>(undefined, { equals: false })
    createEffect(() => {
      void blocks()
      if (!diff()) return
      untrack(() => {
        const saved = restore
        restore = undefined
        if (saved && saved.key === shownKey()) setOpen(reconcile({ ...saved.open }))
        else {
          setOpen(reconcile({}))
          if (!saved || saved.patch !== diff()?.patch) props.onResetSelect()
        }
        setSettled(lines())
      })
    })
    createEffect(() => {
      if (settled() !== lines()) return
      props.onLines(isCurrent() && !props.svgPreview ? lines() : undefined)
    })
    onCleanup(() => props.onLines(undefined))
    // What's highlighted is what gets staged, copied or commented on, whichever way it was selected or laid out then.
    createEffect(() => {
      const sel = props.layout === "unified" && settled() === lines() ? props.selection() : undefined
      const ends = sel && wholePairs(sel, blended())
      if (ends) props.onFitSelect(ends)
    })
    // A comment stays in sight when the lines around it fold away.
    createEffect(() => {
      const sel = props.commentOpen() && settled() === lines() ? props.selection() : undefined
      if (!sel || props.showAllLines) return
      const [lo, hi] = [Math.min(sel.anchor, sel.focus), Math.max(sel.anchor, sel.focus)]
      for (const block of blocks()) {
        if (block.kind !== "gap" || block.to <= lo || block.from > hi) continue
        const next = showInGap(block, open[block.id], lo, hi)
        if (next) setOpen(block.id, next)
      }
    })
    createEffect(
      on(
        () => props.showAllLines,
        (all) => !all && setOpen(reconcile({})),
        { defer: true },
      ),
    )
    onCleanup(() => {
      const current = diff()
      if (current) props.savedGaps.set({ key: shownKey(), patch: current.patch, open: { ...unwrap(open) } })
    })
    const { partialCaps, rows } = createDiffRows({ blended, blocks, lines, moved, open, props })
    const {
      bindChunk,
      bodyEl,
      bottomSpacer,
      chunkHeights,
      chunkOffsets,
      chunkWindow,
      gutterStyle,
      linesEl,
      mountedRows,
      setBodyEl,
      setChunkVersion,
      setLinesEl,
      topSpacer,
      visibleChunks,
      visibleRows,
      wrapChunked,
      wrapChunks,
    } = createVirtualRows({ lines, props, rows })
    const bindLines = (element: HTMLDivElement) => {
      setLinesEl(element)
      showsCode(element, () => untrack(() => ({ patch: diff()?.patch ?? "", rows: rows().items, lines: lines() })))
    }
    const { findLine, rowOf } = createLineLookup({ lines, rows })
    createEffect(() => {
      const anchor = props.anchor
      const root = props.root
      const container = linesEl()
      if (!anchor || !root || !container) return
      // Scroll coordinates of a point on screen.
      const toContent = (clientY: number) => clientY - root.getBoundingClientRect().top + root.scrollTop
      const lineAnchor: LineAnchor = {
        locate: () => {
          const y = root.getBoundingClientRect().top + 0.5
          const all = untrack(lines)
          const found = container.querySelectorAll<HTMLElement>("[data-idx], .wcp-gap, .wcp-sel-bar-row")
          let lo = 0
          let hi = found.length - 1
          let at = -1
          while (lo <= hi) {
            const mid = (lo + hi) >> 1
            if (found[mid].getBoundingClientRect().top <= y) {
              at = mid
              lo = mid + 1
            } else hi = mid - 1
          }
          if (at === -1) return undefined
          // The selection bar is named by the line after it, as a negative offset into that line.
          let row = found[at]
          while (row.classList.contains("wcp-sel-bar-row") && at < found.length - 1) row = found[++at]
          if (row.classList.contains("wcp-sel-bar-row")) return undefined
          const box = row.getBoundingClientRect()
          // Past the last mounted row is a spacer for rows not mounted yet.
          if (at === found.length - 1 && y >= box.bottom) return undefined
          const index = Number(row.classList.contains("wcp-gap") ? row.dataset.gap : row.dataset.idx)
          if (Number.isNaN(index) || !all[index]) return undefined
          return { line: spotLineOf(all[index]), within: y - box.top }
        },
        measure: () => {
          let measured = false
          for (const element of container.querySelectorAll<HTMLElement>("[data-chunk]")) {
            const height = element.getBoundingClientRect().height
            const chunk = Number(element.dataset.chunk)
            if (height === 0 || chunkHeights.get(chunk) === height) continue
            chunkHeights.set(chunk, height)
            measured = true
          }
          if (measured) setChunkVersion((v) => v + 1)
        },
        place: (line, within) => {
          const index = findLine(line)
          if (index === undefined) return undefined
          const element = container.querySelector<HTMLElement>(`[data-idx="${index}"], [data-idx-from="${index}"]`)
          if (element) {
            const box = element.getBoundingClientRect()
            return toContent(box.top) + Math.min(within, box.height - 1)
          }
          const found = rowOf(index)
          if (!found) return undefined
          // A line hidden in a gap shows the gap at the top.
          if (found.row.kind === "gap") {
            const gap = container.querySelector<HTMLElement>(`.wcp-gap[data-gap="${found.row.first}"]`)
            if (gap) {
              const box = gap.getBoundingClientRect()
              return toContent(box.top) + Math.min(within, box.height - 1)
            }
          }
          // Not mounted: placed by the row list, then exactly once the window has moved there and mounted it.
          const into = found.row.kind === "gap" ? 0 : Math.min(within, found.row.height - 1)
          const top = toContent(container.getBoundingClientRect().top)
          if (!props.wrap) return top + found.row.top + into
          if (!untrack(wrapChunked)) return undefined
          const chunk = Math.floor(found.ordinal / WRAP_CHUNK_SIZE)
          const offsets = untrack(chunkOffsets)
          const first = untrack(wrapChunks).at(chunk)
          if (!first || chunk >= offsets.length - 1) return undefined
          const scale = first.natural > 0 ? (offsets[chunk + 1] - offsets[chunk]) / first.natural : 1
          return top + offsets[chunk] + (found.row.top - first.rows[0].top) * scale
        },
      }
      anchor.set(lineAnchor)
      onCleanup(() => anchor.unset(lineAnchor))
    })
    createEffect(() => {
      void mountedRows()
      void chunkOffsets()
      untrack(() => props.anchor?.changed())
    })
    const { blendedHtmlOf, htmlOf } = createHighlighting({
      blended,
      diff,
      inline,
      lines,
      linesEl,
      mountedRows,
      props,
      skipHl,
    })

    const jumpToLine = (targetIndex: number) => {
      const root = props.root
      const body = bodyEl()
      if (!root || !body) return
      const findRow = () =>
        rows().items.find(
          (item) =>
            (item.kind === "line" && item.index === targetIndex) ||
            (item.kind === "blended" && (item.delIndex === targetIndex || item.addIndex === targetIndex)) ||
            (item.kind === "split" && (item.left?.index === targetIndex || item.right?.index === targetIndex)),
        )
      let row = findRow()
      if (!row) {
        // The target sits in a collapsed gap: reveal from the target down to the end of the gap, then jump.
        const gap = blocks().find(
          (block) => block.kind === "gap" && targetIndex >= block.from && targetIndex < block.to,
        )
        if (!gap || gap.kind !== "gap") return
        const state = open[gap.id]
        if (state === "all") return
        const current = state ?? { top: 0, bottom: 0 }
        setOpen(gap.id, { ...current, bottom: Math.max(current.bottom, gap.to - targetIndex) })
        row = findRow()
        if (!row) return
      }
      const reduced = prefersReducedMotion()
      props.anchor?.jump(spotLineOf(lines()[targetIndex]), -(FILE_HEAD_HEIGHT + STICKY_SCOPE_HEIGHT + 8))
      setTimeout(
        () => {
          const el = linesEl()?.querySelector<HTMLElement>(`[data-idx="${targetIndex}"]`)
          if (!el) return
          el.classList.remove("wcp-flash")
          void el.offsetWidth
          el.classList.add("wcp-flash")
          setTimeout(() => el.classList.remove("wcp-flash"), FLASH_MS)
        },
        reduced ? 0 : 220,
      )
    }

    // Unwrapped rows have fixed heights, so the line under a point comes from the row list without a hit test, which
    // would force layout of the whole panel.
    const rowIndexAt = (clientY: number, container: HTMLElement) => {
      const { items } = rows()
      const row = items.at(findRowStart(items, clientY - container.getBoundingClientRect().top))
      if (!row) return undefined
      if (row.kind === "line") return row.index
      if (row.kind === "blended") return row.addIndex
      if (row.kind === "split") return (row.left ?? row.right)?.index
      return undefined
    }
    // Wrapped rows vary in height, so they are hit tested. Both halves are probed: in split view one side of a row can
    // be an empty cell without a line index.
    const probedIndex = (rootRect: DOMRect, clientY: number, container: HTMLElement) => {
      for (const ratio of [0.25, 0.75]) {
        const row = document
          .elementFromPoint(rootRect.left + rootRect.width * ratio, clientY)
          ?.closest<HTMLElement>("[data-idx]")
        if (!row || !container.contains(row)) continue
        const index = Number(row.dataset.idx)
        return Number.isNaN(index) ? undefined : index
      }
      return undefined
    }

    // Pins the enclosing declarations under the file header once their own lines have scrolled out of view.
    const stickyScope = createMemo(
      (): readonly ScopeRef[] | undefined => {
        const vp = props.viewport()
        const root = props.root
        const body = bodyEl()
        const container = linesEl()
        if (!root || !body || !container || vp.height === 0 || gated()) return undefined
        const rootRect = root.getBoundingClientRect()
        const probeY = rootRect.top + FILE_HEAD_HEIGHT + STICKY_SCOPE_HEIGHT + 2
        const bodyRect = body.getBoundingClientRect()
        if (bodyRect.top >= rootRect.top + FILE_HEAD_HEIGHT || bodyRect.bottom <= probeY + LINE_HEIGHT) return undefined
        const index = props.wrap ? probedIndex(rootRect, probeY, container) : rowIndexAt(probeY, container)
        if (index === undefined) return undefined
        const chain = (scopes()[index] ?? []).filter((scope) => scope.index < index)
        return chain.length > 0 ? chain : undefined
      },
      undefined,
      { equals: (a, b) => a === b || (!!a && !!b && a.length === b.length && a.every((scope, i) => scope === b[i])) },
    )
    const shortScope = (text: string) =>
      text
        .replace(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?/, "")
        .replace(/^(?:class|interface|struct|trait|impl|enum|mod|namespace|function\*?|def|fn|func)\s+/, "")
        .replace(/\(.*$/, "()")
    const { onLinesPointerDown, onLinesPointerMove, renderRow, setHoveredHunk } = createRowRender({
      blendedHtmlOf,
      ctx,
      deps,
      diff,
      htmlOf,
      isCurrent,
      jumpToLine,
      lines,
      moved,
      open,
      partialCaps,
      props,
      setOpen,
      srLabelOf,
      srLabels,
      ui,
    })

    return (
      <>
        <Show when={stickyScope()}>
          {(chain) => {
            const inner = () => chain()[chain().length - 1]
            return (
              <div class="wcp-sticky-scope-wrap">
                <button
                  type="button"
                  class="wcp-sticky-scope"
                  disabled={inner().index < 0}
                  onClick={() => jumpToLine(inner().index)}
                >
                  <span class="wcp-sticky-scope-icon" aria-hidden="true">
                    ƒ
                  </span>
                  <span class="wcp-sticky-scope-text">
                    <For each={chain().slice(0, -1)}>
                      {(parent) => (
                        <>
                          <span class="wcp-sticky-scope-parent">{shortScope(parent.text)}</span>
                          <span class="wcp-sticky-scope-sep" aria-hidden="true">
                            ›
                          </span>
                        </>
                      )}
                    </For>
                    {inner().text}
                  </span>
                </button>
              </div>
            )
          }}
        </Show>
        <div class="wcp-file-body" ref={setBodyEl}>
          <Show when={near()} fallback={<div ref={placeholder} class="wcp-placeholder" style={placeholderStyle()} />}>
            <Show
              when={!gated()}
              fallback={
                <div class="wcp-empty wcp-empty-inline">
                  <span>{gateLabel()}</span>
                  <button type="button" class="wcp-empty-action" onClick={() => props.onForce()}>
                    {ctx.t("changes.showDiff")}
                  </button>
                </div>
              }
            >
              <Show when={outdated()}>
                {(reason) => (
                  <div class="wcp-empty wcp-empty-inline wcp-outdated" role="status" title={reason()}>
                    <span>{ctx.t("changes.diffNotUpdated")}</span>
                    <button type="button" class="wcp-empty-action" onClick={retry}>
                      {ctx.t("changes.retry")}
                    </button>
                  </div>
                )}
              </Show>
              <Show when={!showImage()} fallback={imageView()}>
                <Show when={!failed()} fallback={<div class="wcp-empty">{failed()}</div>}>
                  <Show
                    when={diff()}
                    fallback={
                      <div class="wcp-placeholder wcp-empty wcp-empty-state" style={placeholderStyle()}>
                        <LoadingText text={ctx.t("changes.loading")} />
                      </div>
                    }
                  >
                    {(value) => (
                      <Show
                        when={!value().binary && !value().tooLarge && !unmarkedConflict()}
                        fallback={
                          <Show
                            when={value().binary}
                            fallback={
                              <Show
                                when={props.noPatch}
                                fallback={
                                  <div class="wcp-empty">
                                    {ctx.t(value().tooLarge ? "changes.tooLarge" : "changes.unmarkedConflict")}
                                  </div>
                                }
                              >
                                {(missing) => (
                                  <div class="wcp-empty wcp-empty-inline">
                                    <span>{missing().text}</span>
                                    <Show when={missing().url}>
                                      {(url) => (
                                        <button
                                          type="button"
                                          class="wcp-empty-action"
                                          onClick={() => void ctx.system.openExternal(`${url()}/files`)}
                                        >
                                          {ctx.t("changes.viewOnGitHub")}
                                        </button>
                                      )}
                                    </Show>
                                  </div>
                                )}
                              </Show>
                            }
                          >
                            <div class="wcp-empty wcp-binary">
                              <Show when={value().lfs}>
                                <LfsBadge />
                              </Show>
                              <span>{binaryLabel(value())}</span>
                            </div>
                          </Show>
                        }
                      >
                        <Show
                          when={lines().length > 0 || !props.ignoreWhitespace}
                          fallback={
                            <div class="wcp-empty wcp-empty-inline">
                              <span>{ctx.t("changes.whitespaceOnly")}</span>
                              <button
                                type="button"
                                class="wcp-empty-action"
                                onClick={() => deps.prefs.setIgnoreWhitespace(false)}
                              >
                                {ctx.t("changes.showWhitespace")}
                              </button>
                            </div>
                          }
                        >
                          <div
                            class="wcp-lines"
                            ref={bindLines}
                            style={gutterStyle()}
                            data-wrap={props.wrap ? "" : undefined}
                            data-split={props.layout === "split" ? "" : undefined}
                            onPointerDown={onLinesPointerDown}
                            onPointerMove={onLinesPointerMove}
                            onPointerLeave={() => setHoveredHunk(-1)}
                          >
                            <Show
                              when={!wrapChunked()}
                              fallback={
                                <>
                                  <Show when={chunkWindow().top > 0}>
                                    <div
                                      class="wcp-vspacer"
                                      style={{ height: `${chunkWindow().top}px` }}
                                      aria-hidden="true"
                                    />
                                  </Show>
                                  <For each={visibleChunks()}>
                                    {(chunk) => (
                                      <div class="wcp-wrap-chunk" data-chunk={chunk.index} ref={bindChunk}>
                                        <For each={chunk.rows}>{(row) => renderRow(row)}</For>
                                      </div>
                                    )}
                                  </For>
                                  <Show when={chunkWindow().bottom > 0}>
                                    <div
                                      class="wcp-vspacer"
                                      style={{ height: `${chunkWindow().bottom}px` }}
                                      aria-hidden="true"
                                    />
                                  </Show>
                                </>
                              }
                            >
                              <Show when={topSpacer() > 0}>
                                <div class="wcp-vspacer" style={{ height: `${topSpacer()}px` }} aria-hidden="true" />
                              </Show>
                              <For each={visibleRows()}>{(row) => renderRow(row)}</For>
                              <Show when={bottomSpacer() > 0}>
                                <div class="wcp-vspacer" style={{ height: `${bottomSpacer()}px` }} aria-hidden="true" />
                              </Show>
                            </Show>
                          </div>
                        </Show>
                      </Show>
                    )}
                  </Show>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>
      </>
    )
  }
  return DiffBody
}
