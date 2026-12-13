import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"

const MARQUEE_PX_PER_SECOND = 45
const MARQUEE_FIRST_DELAY_MS = 400
const MARQUEE_START_PAUSE_MS = 2_000
const MARQUEE_END_PAUSE_MS = 2_000

// At rest, overflowing text keeps its start and end with an ellipsis in the middle. While the row is hovered, the full
// text slides to its end, waits, slides back, waits at the start and repeats; the first slide starts sooner.
// Set from the plugin's settings; when off, a cut-off name shows its full text as a tooltip instead of scrolling.
export const [marqueeEnabled, setMarqueeEnabled] = createSignal(true)
export const [folderFontSize, setFolderFontSize] = createSignal(14)
const TOOLTIP_DELAY_MS = 500

let measureCtx: CanvasRenderingContext2D | null | undefined

const textWidth = (text: string, font: string, letterSpacing: number) => {
  if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d")
  if (!measureCtx) return 0
  measureCtx.font = font
  const width = measureCtx.measureText(text).width
  return letterSpacing && text.length > 1 ? width + letterSpacing * (text.length - 1) : width
}

const fontOf = (style: CSSStyleDeclaration) =>
  style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`

// Character-accurate middle ellipsis so letters are never sliced in half and spaces never hug the ellipsis.
const middleEllipsis = (text: string, maxWidth: number, font: string, letterSpacing: number) => {
  if (!text || maxWidth <= 0) return text
  if (textWidth(text, font, letterSpacing) <= maxWidth) return text
  const format = (chars: number) => {
    const left = Math.ceil(chars / 2)
    const right = Math.floor(chars / 2)
    const head = text.slice(0, left).trimEnd()
    const tail = right > 0 ? text.slice(text.length - right).trimStart() : ""
    return `${head}…${tail}`
  }
  let lo = 1
  let hi = text.length - 1
  let best = "…"
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const candidate = format(mid)
    if (textWidth(candidate, font, letterSpacing) <= maxWidth) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

// `fit` narrows a shortened name's box to the shortened text, so whatever follows it on the line sits right after it.
export function ScrollingText(props: { text: string; class?: string; ellipsis?: "middle" | "end"; fit?: boolean }) {
  let outer!: HTMLSpanElement
  let inner!: HTMLSpanElement
  let animation: Animation | undefined
  // The window doesn't show native title tooltips, so a cut-off name that doesn't scroll draws its own.
  let tipTimer: ReturnType<typeof setTimeout> | undefined
  const [tip, setTip] = createSignal<{ x: number; y: number }>()
  const [display, setDisplay] = createSignal(props.text)
  const scrolls = () => marqueeEnabled() && !matchMedia("(prefers-reduced-motion: reduce)").matches
  const update = () => {
    if (props.ellipsis === "end") {
      setDisplay(props.text)
      return
    }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- an effect can run this before the spans mount
    if (!outer) return
    if (props.fit) outer.style.maxWidth = ""
    const style = getComputedStyle(outer)
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    const room = outer.getBoundingClientRect().width - padding
    // A shrink-wrapped branch can fit exactly. Compare the rendered full name before computing an ellipsis.
    const natural = inner.getBoundingClientRect().width
    if (room <= 0 || (natural && natural <= room)) {
      setDisplay(props.text)
      return
    }
    const font = fontOf(style)
    const parsed = parseFloat(style.letterSpacing)
    const spacing = Number.isFinite(parsed) ? parsed : 0
    const shortened = middleEllipsis(props.text, room, font, spacing)
    setDisplay(shortened)
    const width = textWidth(shortened, font, spacing)
    if (props.fit && width > 0) outer.style.maxWidth = `${Math.min(room, Math.ceil(width)) + padding}px`
  }
  const cutOff = () => (props.ellipsis === "end" ? outer.scrollWidth > outer.clientWidth : display() !== props.text)
  createEffect(() => {
    props.text
    props.ellipsis
    folderFontSize()
    update()
  })
  const showTip = () => {
    if (scrolls()) return
    tipTimer = setTimeout(() => {
      if (scrolls() || !cutOff()) return
      const rect = outer.getBoundingClientRect()
      setTip({ x: rect.left, y: rect.bottom + 4 })
    }, TOOLTIP_DELAY_MS)
  }
  const hideTip = () => {
    clearTimeout(tipTimer)
    setTip(undefined)
  }
  const start = () => {
    if (!scrolls()) return
    const style = getComputedStyle(outer)
    const room = outer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    outer.dataset.scrolling = ""
    const distance = inner.scrollWidth - room
    if (distance <= 0) {
      delete outer.dataset.scrolling
      return
    }
    const move = (distance / MARQUEE_PX_PER_SECOND) * 1000
    const total = MARQUEE_START_PAUSE_MS + move * 2 + MARQUEE_END_PAUSE_MS
    const at = (ms: number) => ms / total
    animation = inner.animate(
      [
        { transform: "translateX(0)", offset: 0 },
        { transform: "translateX(0)", offset: at(MARQUEE_START_PAUSE_MS) },
        {
          transform: `translateX(-${distance}px)`,
          offset: at(MARQUEE_START_PAUSE_MS + move),
        },
        {
          transform: `translateX(-${distance}px)`,
          offset: at(MARQUEE_START_PAUSE_MS + move + MARQUEE_END_PAUSE_MS),
        },
        { transform: "translateX(0)", offset: 1 },
      ],
      // A negative delay skips most of the first start pause, so only the first slide begins after the short delay.
      {
        duration: total,
        delay: MARQUEE_FIRST_DELAY_MS - MARQUEE_START_PAUSE_MS,
        iterations: Infinity,
        easing: "linear",
      },
    )
  }
  const stop = () => {
    animation?.cancel()
    animation = undefined
    delete outer.dataset.scrolling
  }
  onMount(() => {
    const row = outer.closest(".wts-row") ?? outer
    let resize: ResizeObserver | undefined
    let classes: MutationObserver | undefined
    if (props.ellipsis !== "end") {
      resize = new ResizeObserver(update)
      resize.observe(outer)
      // A fitted box no longer grows with the line, so the line's own size tells when more of the name fits.
      if (props.fit && outer.parentElement) resize.observe(outer.parentElement)
      // Re-measure if unread/active toggles change font-weight without changing box width.
      classes = new MutationObserver(update)
      classes.observe(row, { attributes: true, attributeFilter: ["class"] })
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- some test DOMs have no font loading API
      void document.fonts?.ready.then(update)
      update()
    }
    row.addEventListener("mouseenter", start)
    row.addEventListener("mouseleave", stop)
    outer.addEventListener("mouseenter", showTip)
    outer.addEventListener("mouseleave", hideTip)
    onCleanup(() => {
      stop()
      hideTip()
      resize?.disconnect()
      classes?.disconnect()
      row.removeEventListener("mouseenter", start)
      row.removeEventListener("mouseleave", stop)
      outer.removeEventListener("mouseenter", showTip)
      outer.removeEventListener("mouseleave", hideTip)
    })
  })
  return (
    <span ref={outer} class={`${props.class ?? "wts-label"} wts-marquee`}>
      <span class="wts-mid-display">{display()}</span>
      <span ref={inner} class="wts-marquee-text">
        {props.text}
      </span>
      <Show when={tip()}>
        {(at) => (
          <Portal>
            <div
              class="wts-tooltip"
              role="tooltip"
              style={{
                left: `${Math.max(8, Math.min(at().x, window.innerWidth - 328))}px`,
                top: `${Math.min(at().y, window.innerHeight - 40)}px`,
              }}
            >
              {props.text}
            </div>
          </Portal>
        )}
      </Show>
    </span>
  )
}
