import { createEffect, createSignal, ErrorBoundary, onCleanup, onMount, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"

export type LeftSidebarMode = "replace" | "above" | "off"

// The desktop app offers plugins no left-sidebar slot. This attaches to the app's internal markup, which is not a
// stable API. It never hides or moves the app's own elements directly: tree.css hides them only while the tree sits
// next to them and has rendered (`data-ready`), so a failed or removed tree reveals the built-in sidebar by itself.
const MOUNT_SELECTOR = '[data-slot="vertical-tabs-mount"]'
const NAV_ATTR = "data-wts-nav"
// While the tree is not ready yet, the built-in list is kept invisible for at most this long to avoid a flash.
const STARTUP_GUARD_MS = 2_000
const STARTUP_GUARD_CSS = `${MOUNT_SELECTOR} > div > .flex-1.min-h-0:not(.wts-left) { visibility: hidden; }`

type SidebarParts = { list: HTMLElement; nav: HTMLElement[] }

const findParts = (host: HTMLElement): SidebarParts | undefined => {
  const root = document.querySelector(MOUNT_SELECTOR)?.firstElementChild
  if (!(root instanceof HTMLElement)) return undefined
  const children = [...root.children].filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child !== host && !child.dataset.slot,
  )
  const index = children.findIndex((child) => child.classList.contains("flex-1") && child.classList.contains("min-h-0"))
  if (index === -1) return undefined
  // Home, Search and New session sit in the block of buttons before the list, followed by a spacer.
  const nav = children
    .slice(0, index)
    .filter(
      (child) =>
        (child.classList.contains("shrink-0") &&
          child.classList.contains("flex-col") &&
          !!child.querySelector("button")) ||
        child.getAttribute("aria-hidden") === "true",
    )
  return { list: children[index], nav }
}

function Ready(props: { host: HTMLElement; onReady: () => void }) {
  onMount(() => {
    props.host.dataset.ready = ""
    props.onReady()
  })
  onCleanup(() => delete props.host.dataset.ready)
  return null
}

export function LeftSidebarTree(props: {
  mode: LeftSidebarMode
  hideNav: boolean
  onError: (error: unknown) => void
  children: JSX.Element
}) {
  const host = document.createElement("div")
  host.className = "wts-left"
  const [attached, setAttached] = createSignal(false)
  let marked: HTMLElement[] = []

  let guard: HTMLStyleElement | undefined
  const dropGuard = () => {
    guard?.remove()
    guard = undefined
  }
  if (props.mode === "replace") {
    guard = document.createElement("style")
    guard.textContent = STARTUP_GUARD_CSS
    document.head.append(guard)
  }
  const guardTimer = setTimeout(dropGuard, STARTUP_GUARD_MS)
  let missing: ReturnType<typeof setTimeout> | undefined

  const mark = (elements: HTMLElement[]) => {
    for (const element of marked) if (!elements.includes(element)) element.removeAttribute(NAV_ATTR)
    for (const element of elements) element.setAttribute(NAV_ATTR, "")
    marked = elements
  }

  const detach = () => {
    mark([])
    host.remove()
    setAttached(false)
  }

  const sync = () => {
    const parts = props.mode === "off" ? undefined : findParts(host)
    if (!parts) {
      // Closed drawers can unmount the entire sidebar. Only flag a present, incompatible host.
      if (props.mode === "off" || !document.querySelector(MOUNT_SELECTOR)?.firstElementChild) {
        clearTimeout(missing)
        missing = undefined
      } else if (!missing) {
        missing = setTimeout(() => {
          if (props.mode !== "off" && document.querySelector(MOUNT_SELECTOR)?.firstElementChild && !findParts(host))
            props.onError(new Error("Unsupported sidebar layout"))
        }, STARTUP_GUARD_MS)
      }
      return detach()
    }
    clearTimeout(missing)
    missing = undefined
    if (host.nextElementSibling !== parts.list) parts.list.before(host)
    host.dataset.mode = props.mode
    host.dataset.nav = props.hideNav ? "hidden" : "shown"
    mark(parts.nav)
    setAttached(true)
  }

  let frame = 0
  const schedule = () => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      try {
        sync()
      } catch (error) {
        detach()
        props.onError(error)
      }
    })
  }

  const observer = new MutationObserver(schedule)
  observer.observe(document.body, { childList: true, subtree: true })
  createEffect(() => {
    void props.mode
    void props.hideNav
    if (props.mode !== "replace") dropGuard()
    schedule()
  })

  onCleanup(() => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    clearTimeout(guardTimer)
    clearTimeout(missing)
    dropGuard()
    detach()
  })

  return (
    <Show when={attached()}>
      <Portal mount={host}>
        <ErrorBoundary
          fallback={(error) => {
            dropGuard()
            props.onError(error)
            return null
          }}
        >
          {props.children}
          <Ready host={host} onReady={dropGuard} />
        </ErrorBoundary>
      </Portal>
    </Show>
  )
}
