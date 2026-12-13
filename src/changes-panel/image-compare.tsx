import type { Context } from "@opencode/plugin/gui"
import type { JSX } from "solid-js"
import { createEffect, createSignal, For, Match, on, onCleanup, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { imageMime, isSvgPath } from "../image-types"
import type { FileImage } from "../rpc/git-types"
import { basename } from "./file-tree"
import { formatBytes } from "./format"
import { PAN_KEYS, PAN_STEP_LARGE_PX, PAN_STEP_PX, SMALL_IMAGE_PX } from "./layout"
import { IMAGE_MODES, IMAGE_SIDES, type ImageMode, type ImageSideKey } from "./modes"

export type ImageCompareDeps = {
  ctx: Context
}

export function createImageCompare(deps: ImageCompareDeps) {
  const { ctx } = deps

  function LfsBadge() {
    return (
      <span class="wcp-lfs-badge" title={ctx.t("changes.lfsHint")}>
        LFS
      </span>
    )
  }

  /**
   * An image change: side by side, or for a modified image also swipe and onion skin. `lfs` marks both sides as LFS
   * when the file is, even where a side's bytes came from a working-tree file rather than a pointer.
   */
  function ImageCompare(props: {
    image: FileImage
    /** The paths whose extensions give each side's format. */
    oldPath: string
    path: string
    lfs: boolean
    mode: ImageMode
    onMode: (mode: ImageMode) => void
  }) {
    const sides = (): ImageSideKey[] => IMAGE_SIDES.filter((side) => props.image[side])
    const both = () => sides().length === 2
    // Swipe and onion skin overlay two images, so they need both to be displayable.
    const comparable = () => both() && IMAGE_SIDES.every((side) => !!src(side))
    const mode = (): ImageMode => (comparable() ? props.mode : "side")
    const [swipe, setSwipe] = createSignal(50)
    const [opacity, setOpacity] = createSignal(50)
    const [zoomed, setZoomed] = createSignal(false)
    const [dims, setDims] = createStore<Partial<Record<ImageSideKey, { w: number; h: number }>>>({})
    const [broken, setBroken] = createStore<Partial<Record<ImageSideKey, boolean>>>({})
    for (const side of IMAGE_SIDES) {
      createEffect(
        on(
          () => props.image[side]?.data,
          () => {
            setDims(side, undefined)
            setBroken(side, false)
          },
          { defer: true },
        ),
      )
    }
    createEffect(on(mode, () => setZoomed(false), { defer: true }))
    createEffect(on(zoomed, (value) => !value && requestAnimationFrame(measure), { defer: true }))

    // An SVG with only a viewBox loads with no intrinsic size (0 × 0); it then gets the normal fit, with no dimensions.
    const sized = (side: ImageSideKey) => {
      const size = dims[side]
      return size && size.w > 0 && size.h > 0 ? size : undefined
    }
    const pathOf = (side: ImageSideKey) => (side === "old" ? props.oldPath : props.path)
    const src = (side: ImageSideKey) => {
      const data = props.image[side]?.data
      if (!data || broken[side]) return undefined
      return `data:${imageMime(pathOf(side)) ?? "application/octet-stream"};base64,${data}`
    }
    const note = (side: ImageSideKey) => {
      const reason = props.image[side]?.reason
      return ctx.t(
        reason === "lfsMissing"
          ? "changes.lfsMissing"
          : reason === "tooLarge"
            ? "changes.imageTooLarge"
            : "changes.imageUnreadable",
      )
    }
    const label = (side: ImageSideKey) =>
      ctx.t(
        both()
          ? side === "old"
            ? "changes.imageBefore"
            : "changes.imageAfter"
          : side === "old"
            ? "changes.imageDeleted"
            : "changes.imageAdded",
      )

    // Overlaid sides share one box sized to the larger of the two, so differently sized images line up at one scale.
    const stackBox = (): JSX.CSSProperties | undefined => {
      const before = sized("old")
      const after = sized("new")
      if (!before || !after) return undefined
      const scale = Math.max(before.w, after.w, before.h, after.h) <= SMALL_IMAGE_PX ? 8 : 1
      const w = Math.max(before.w, after.w) * scale
      const h = Math.max(before.h, after.h) * scale
      // Fit the box inside the frame (a size container) at the images' aspect ratio, so the divider never crosses margins.
      return {
        width: `min(${w}px, 100cqw, calc(100cqh * ${w / h}))`,
        height: `min(${h}px, 100cqh, calc(100cqw * ${h / w}))`,
      }
    }

    // Zoom is offered only when a side is shown smaller than its actual size; tiny images are already scaled up.
    const [oversized, setOversized] = createSignal(false)
    const measure = () => {
      if (zoomed()) return
      setOversized(
        IMAGE_SIDES.some((side) => {
          const img = layers[side]?.querySelector("img")
          return (
            !!img &&
            !img.hasAttribute("data-small") &&
            img.naturalWidth > 0 &&
            (img.naturalWidth > img.clientWidth + 1 || img.naturalHeight > img.clientHeight + 1)
          )
        }),
      )
    }
    const zoomable = () => mode() === "side" && (zoomed() || oversized())
    let stage: HTMLDivElement | undefined
    createEffect(() => {
      if (!stage) return
      const observer = new ResizeObserver(() => measure())
      observer.observe(stage)
      onCleanup(() => observer.disconnect())
    })

    // A zoomed image pans by dragging; a drag doesn't count as the click that zooms back out.
    let pan: { side: ImageSideKey; x: number; y: number; left: number; top: number; moved: boolean } | undefined
    let dragged = false
    const [panning, setPanning] = createSignal(false)
    const startPan = (side: ImageSideKey, event: PointerEvent) => {
      // A pan released without a click (outside the window) mustn't leave its flag to swallow the next real click.
      dragged = false
      const layer = layers[side]
      if (!zoomed() || event.button !== 0 || !layer) return
      // A press on the layer's own scrollbar is the browser's to handle; panning too would scroll it both ways at once.
      if (event.target === layer) {
        const box = layer.getBoundingClientRect()
        if (event.clientX - box.left >= layer.clientWidth || event.clientY - box.top >= layer.clientHeight) return
      }
      pan = { side, x: event.clientX, y: event.clientY, left: layer.scrollLeft, top: layer.scrollTop, moved: false }
      if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.pointerId)
    }
    const movePan = (event: PointerEvent) => {
      const layer = pan && layers[pan.side]
      if (!pan || !layer) return
      const dx = event.clientX - pan.x
      const dy = event.clientY - pan.y
      if (!pan.moved && Math.hypot(dx, dy) < 4) return
      pan.moved = true
      setPanning(true)
      layer.scrollLeft = pan.left - dx
      layer.scrollTop = pan.top - dy
    }
    const endPan = () => {
      dragged = !!pan?.moved
      pan = undefined
      setPanning(false)
    }
    // Zooming in keeps the image point under the pointer in place; without a pointer, the image's center stays centered.
    const toggleZoom = (side: ImageSideKey, point?: { x: number; y: number }) => {
      if (!zoomable()) return
      if (zoomed()) return setZoomed(false)
      const layer = layers[side]
      const img = layer?.querySelector("img")
      if (!layer || !img) return setZoomed(true)
      const fit = img.getBoundingClientRect()
      const box = layer.getBoundingClientRect()
      const at = point ?? { x: fit.left + fit.width / 2, y: fit.top + fit.height / 2 }
      const fx = fit.width > 0 ? Math.min(1, Math.max(0, (at.x - fit.left) / fit.width)) : 0.5
      const fy = fit.height > 0 ? Math.min(1, Math.max(0, (at.y - fit.top) / fit.height)) : 0.5
      setZoomed(true)
      layer.scrollLeft = img.offsetLeft + fx * img.offsetWidth - (at.x - box.left)
      layer.scrollTop = img.offsetTop + fy * img.offsetHeight - (at.y - box.top)
    }

    // Swipe drags anywhere in the frame, margins included, while the divider's position is measured across the images'
    // box. The range input stays for the keyboard only.
    let swipeBox: HTMLDivElement | undefined
    let swiping = false
    const swipeTo = (event: PointerEvent) => {
      const rect = swipeBox?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      setSwipe(Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100)))
    }
    const startSwipe = (event: PointerEvent) => {
      if (event.button !== 0) return
      swiping = true
      if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.pointerId)
      swipeTo(event)
    }
    const moveSwipe = (event: PointerEvent) => swiping && swipeTo(event)
    const endSwipe = () => (swiping = false)

    // Zoomed side-by-side panes scroll together, so the same region stays in view on both.
    const layers: Partial<Record<ImageSideKey, HTMLDivElement>> = {}
    // Where each pane was last moved to follow the other. A scroll event at exactly that spot is the echo of that move,
    // so it's ignored; anything else is the person scrolling, however soon after.
    const followed = new Map<HTMLElement, { left: number; top: number }>()
    const syncScroll = (from: ImageSideKey) => {
      if (mode() !== "side" || !zoomed()) return
      const source = layers[from]
      const target = layers[from === "old" ? "new" : "old"]
      if (!source || !target) return
      const echo = followed.get(source)
      followed.delete(source)
      if (echo && echo.left === source.scrollLeft && echo.top === source.scrollTop) return
      const before = { left: target.scrollLeft, top: target.scrollTop }
      target.scrollLeft = source.scrollLeft
      target.scrollTop = source.scrollTop
      // Read back: the browser clamps to the target's own scroll range, which differs when the images do. A pane that
      // didn't move fires no scroll event, so there's no echo to expect.
      const after = { left: target.scrollLeft, top: target.scrollTop }
      if (after.left !== before.left || after.top !== before.top) followed.set(target, after)
    }

    const layer = (side: ImageSideKey, style?: () => JSX.CSSProperties) => (
      <div
        class="wcp-image-layer"
        style={style?.()}
        ref={(element) => (layers[side] = element)}
        onScroll={() => syncScroll(side)}
      >
        <Show when={src(side)} fallback={<span class="wcp-image-note">{note(side)}</span>}>
          {(url) => {
            // Icons and other tiny images scale up to be readable; raster ones keep hard pixel edges.
            const small = () => {
              const size = sized(side)
              return !!size && Math.max(size.w, size.h) <= SMALL_IMAGE_PX
            }
            return (
              <img
                src={url()}
                alt={`${label(side)}: ${basename(pathOf(side))}`}
                decoding="async"
                draggable={false}
                data-measuring={dims[side] ? undefined : ""}
                data-small={small() ? "" : undefined}
                data-pixelated={small() && !isSvgPath(pathOf(side)) ? "" : undefined}
                style={(() => {
                  const size = sized(side)
                  return size ? { "--wcp-nw": `${size.w}px`, "--wcp-nh": `${size.h}px` } : undefined
                })()}
                onLoad={(event) => {
                  setDims(side, { w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })
                  requestAnimationFrame(measure)
                }}
                onError={() => setBroken(side, true)}
              />
            )
          }}
        </Show>
      </div>
    )

    return (
      <div class="wcp-image-diff">
        <div class="wcp-image-stage" ref={stage}>
          <Switch>
            <Match when={mode() === "side"}>
              <For each={sides()}>
                {(side) => (
                  <div
                    class="wcp-image-frame"
                    data-side={side}
                    data-zoomable={zoomable() ? "" : undefined}
                    data-zoomed={zoomed() ? "" : undefined}
                    data-panning={panning() ? "" : undefined}
                    role={zoomable() ? "button" : undefined}
                    tabIndex={zoomable() ? 0 : undefined}
                    aria-pressed={zoomable() ? zoomed() : undefined}
                    aria-label={
                      zoomable() ? ctx.t(zoomed() ? "changes.imageZoomOut" : "changes.imageZoomIn") : undefined
                    }
                    onClick={(event) => {
                      if (dragged) {
                        dragged = false
                        return
                      }
                      toggleZoom(side, { x: event.clientX, y: event.clientY })
                    }}
                    onPointerDown={(event) => startPan(side, event)}
                    onPointerMove={movePan}
                    onPointerUp={endPan}
                    onPointerCancel={endPan}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && zoomed()) {
                        event.preventDefault()
                        event.stopPropagation()
                        setZoomed(false)
                        return
                      }
                      const step = event.shiftKey ? PAN_STEP_LARGE_PX : PAN_STEP_PX
                      const delta = zoomed() ? PAN_KEYS[event.key] : undefined
                      if (delta) {
                        event.preventDefault()
                        layers[side]?.scrollBy({ left: delta[0] * step, top: delta[1] * step })
                        return
                      }
                      if ((event.key !== "Enter" && event.key !== " ") || !zoomable()) return
                      event.preventDefault()
                      toggleZoom(side)
                    }}
                  >
                    {layer(side)}
                  </div>
                )}
              </For>
            </Match>
            <Match when={mode() === "swipe"}>
              <div
                class="wcp-image-frame"
                data-stacked=""
                data-swipe=""
                onPointerDown={startSwipe}
                onPointerMove={moveSwipe}
                onPointerUp={endSwipe}
                onPointerCancel={endSwipe}
              >
                <div class="wcp-image-box" ref={swipeBox} style={stackBox()}>
                  {layer("old", () => ({ "clip-path": `inset(0 ${100 - swipe()}% 0 0)` }))}
                  {layer("new", () => ({ "clip-path": `inset(0 0 0 ${swipe()}%)` }))}
                  <div class="wcp-swipe-handle" style={{ left: `${swipe()}%` }} aria-hidden="true" />
                  <input
                    type="range"
                    class="wcp-swipe-range"
                    min="0"
                    max="100"
                    step="0.5"
                    value={swipe()}
                    aria-label={ctx.t("changes.imageSwipeLabel")}
                    onInput={(event) => setSwipe(Number(event.currentTarget.value))}
                  />
                </div>
              </div>
            </Match>
            <Match when={mode() === "onion"}>
              <div class="wcp-image-frame" data-stacked="">
                <div class="wcp-image-box" style={stackBox()}>
                  {layer("old")}
                  {layer("new", () => ({ opacity: String(opacity() / 100) }))}
                </div>
              </div>
            </Match>
          </Switch>
        </div>
        <div class="wcp-image-footer">
          <For each={sides()}>
            {(side) => (
              <div class="wcp-image-caption" data-side={side}>
                <Show when={props.image[side]?.lfs || props.lfs}>
                  <LfsBadge />
                </Show>
                <span class="wcp-image-label">{label(side)}</span>
                <span class="wcp-image-meta">
                  {formatBytes(props.image[side]?.size ?? 0)}
                  <Show when={sized(side)}>{(size) => ` · ${size().w} × ${size().h}`}</Show>
                </span>
              </div>
            )}
          </For>
        </div>
        <Show when={comparable()}>
          <div class="wcp-image-controls">
            <div class="wcp-image-modes" role="group" aria-label={ctx.t("changes.imageModes")}>
              <For each={IMAGE_MODES}>
                {(option) => (
                  <button type="button" aria-pressed={mode() === option.mode} onClick={() => props.onMode(option.mode)}>
                    {ctx.t(option.label)}
                  </button>
                )}
              </For>
            </div>
            <Show when={mode() === "onion"}>
              <input
                type="range"
                class="wcp-onion-range"
                min="0"
                max="100"
                value={opacity()}
                aria-label={ctx.t("changes.imageOpacity")}
                onInput={(event) => setOpacity(Number(event.currentTarget.value))}
              />
            </Show>
          </div>
        </Show>
      </div>
    )
  }
  return { ImageCompare, LfsBadge }
}
