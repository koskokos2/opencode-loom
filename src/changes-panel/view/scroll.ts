import { putLru } from "../../lru"
import type { Accessor, Setter } from "solid-js"
import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import { reconcile, unwrap } from "solid-js/store"
import type { ChangedFile } from "../../rpc/git-types"
import { collapsedMemory, DIR_CACHE_MAX } from "../caches"
import type { ChangesPanelDeps } from "../deps"
import { prefersReducedMotion } from "../dom"
import { FILE_HEAD_HEIGHT, GLIDE_MAX_MS, MAX_WRITES_PER_FRAME, SCROLL_INPUT_EVENTS } from "../layout"
import { sectionAt } from "../rows"
import type { LineAnchor, ScrollSpot } from "../scroll-spot"
import type { createFileList } from "./files"
import type { createLoading } from "./loading"

export type ScrollDeps = {
  changes: { loaded: boolean; branch?: string; files: ChangedFile[]; total: number }
  collapsedFiles: ReturnType<typeof createFileList>["collapsedFiles"]
  commitView: Accessor<string | undefined>
  deps: ChangesPanelDeps
  listed: ReturnType<typeof createFileList>["listed"]
  previewKey: () => string | undefined
  rangeShown: ReturnType<typeof createLoading>["rangeShown"]
  remote: () => boolean
  remoteFiles: ReturnType<typeof createLoading>["remoteFiles"]
  sectionHeights: Map<string, number>
  sectionModel: Accessor<{ files: ChangedFile[]; offsets: Float64Array<ArrayBuffer> }>
  sections: Map<string, HTMLElement>
  setCollapsedFiles: ReturnType<typeof createFileList>["setCollapsedFiles"]
  setHeightsVersion: Setter<number>
  spotKey: () => string
  turnFiles: ReturnType<typeof createLoading>["turnFiles"]
  turnView: Accessor<boolean>
  workMode: Accessor<"unstaged" | "staged" | "all">
}

export function createScroll(input: ScrollDeps) {
  const {
    changes,
    collapsedFiles,
    commitView,
    deps,
    listed,
    previewKey,
    rangeShown,
    remote,
    remoteFiles,
    sectionHeights,
    sectionModel,
    sections,
    setCollapsedFiles,
    setHeightsVersion,
    spotKey,
    turnFiles,
    turnView,
    workMode,
  } = input
  const [scroller, setScroller] = createSignal<HTMLElement>()
  const [scrollViewport, setScrollViewport] = createSignal({ top: 0, height: 0 })
  const [scrollHeight, setScrollHeight] = createSignal(0)
  // Each view of a session keeps its own spot.
  const spotView = () => {
    const pr = previewKey()
    if (pr) return `pr:${pr}`
    if (turnView()) return "turn"
    const commit = commitView()
    if (commit) return commit === "all" ? "commits" : `commit:${commit}`
    return workMode()
  }
  // Whether the listed files are the view's own rather than another view's, still shown while its own load.
  const listReady = () =>
    remote() ? remoteFiles.loaded : turnView() ? turnFiles.loaded : commitView() ? rangeShown() : changes.loaded
  const pathIndex = createMemo(() => {
    const list = listed()
    return untrack(() => new Map(list.map((file, index) => [file.path, index])))
  })

  // What the diff column keeps at its top. The person scrolling replaces it with what's on screen; otherwise it's
  // placed again whenever the layout around it changes, so diffs loading, sections being measured, settings and
  // files changing don't move what's on screen. A view's anchor starts as its saved spot, placed once its files are
  // listed (`pending` until then), and kept until the person scrolls, however long its diffs take to load.
  let anchor: ScrollSpot = { offset: 0, top: 0 }
  let anchorFor: { key: string; view: string } | undefined
  let pending = true
  // The files listed when the anchor's file was last found, so a file that leaves is followed by the next one.
  let anchorFiles: { files: ChangedFile[]; index: number } | undefined
  // The scroll position last written or seen. A scroll to anywhere else is the person's (or the browser bringing
  // something into view for them), and takes its anchor from what's on screen.
  let expected = 0
  // While a jump glides to its target, the scroll events it causes don't replace the anchor it set.
  let gliding: (() => void) | undefined
  const lineAnchors = new Map<string, LineAnchor>()
  const contentTopOf = (root: HTMLElement, element: HTMLElement) =>
    element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop
  const saveAnchor = () => {
    if (anchorFor && !pending) deps.scrollSpots.set(anchorFor.key, anchorFor.view, { ...anchor })
  }
  /** Loads the anchor of the view now shown, when it's another view than the anchor belongs to. */
  const anchorView = () => {
    const key = untrack(spotKey)
    const view = untrack(spotView)
    if (anchorFor?.key === key && anchorFor.view === view) return
    anchorFor = { key, view }
    anchor = deps.scrollSpots.get(key, view) ?? { offset: 0, top: 0 }
    anchorFiles = undefined
    pending = true
  }
  /** The file and line at the top of the view. */
  const locate = (root: HTMLElement): ScrollSpot | undefined => {
    const { files, offsets } = untrack(sectionModel)
    if (files.length === 0) return undefined
    const top = root.scrollTop
    let index = Math.min(files.length - 1, sectionAt(offsets, top))
    // Mounted sections can differ from the model until they're measured; the DOM has the last word.
    for (let step = 0; step < 4; step++) {
      const section = sections.get(files[index].path)
      if (!section?.isConnected) break
      const start = contentTopOf(root, section)
      if (top < start && index > 0) index--
      else if (top >= start + section.offsetHeight && index < files.length - 1) index++
      else break
    }
    const path = files[index].path
    const section = sections.get(path)
    const start = section?.isConnected ? contentTopOf(root, section) : offsets[index]
    const spot: ScrollSpot = { path, offset: top - start, top }
    const at = unwrap(collapsedFiles)[path] ? undefined : lineAnchors.get(path)?.locate()
    if (at) {
      spot.line = at.line
      spot.lineOffset = at.within
    }
    anchorFiles = { files, index }
    return spot
  }
  /** The listed file to show once the anchor's file has left the list: the next one still listed, else the last. */
  const followerOf = (path: string) => {
    const before = anchorFiles
    if (!before) return undefined
    const listedNow = untrack(pathIndex)
    const at = before.files[before.index]?.path === path ? before.index : before.files.findIndex((f) => f.path === path)
    if (at === -1) return undefined
    for (let i = at + 1; i < before.files.length; i++)
      if (listedNow.has(before.files[i].path)) return { path: before.files[i].path, end: false }
    for (let i = at - 1; i >= 0; i--)
      if (listedNow.has(before.files[i].path)) return { path: before.files[i].path, end: true }
    return undefined
  }
  // Mounted sections are measured before placing, rather than when the resize observer next reports them, so the
  // offsets the windows are worked out from agree with the DOM the anchor is placed in.
  // Only sections up to the anchor's can move it.
  const measureMounted = () => {
    const order = untrack(pathIndex)
    const last = anchor.path === undefined ? -1 : (order.get(anchor.path) ?? -1)
    let changed = false
    const collapsed = unwrap(collapsedFiles)
    for (const [path, element] of sections) {
      const index = order.get(path)
      if (index === undefined || index > last || !element.isConnected || collapsed[path]) continue
      lineAnchors.get(path)?.measure()
      if (sectionHeights.has(path) && element.querySelector(".wcp-placeholder")) continue
      // Fractional, as the resize observer reports it, so the two don't keep correcting each other.
      const height = element.getBoundingClientRect().height
      if (height === 0 || sectionHeights.get(path) === height) continue
      sectionHeights.set(path, height)
      changed = true
    }
    if (changed) setHeightsVersion((v) => v + 1)
  }
  /** Where to scroll to put the anchor at the top. */
  const anchorTarget = (root: HTMLElement) => {
    measureMounted()
    const model = untrack(sectionModel)
    if (model.files.length === 0) return undefined
    let path = anchor.path
    if (path === undefined) return anchor.top
    let index = untrack(pathIndex).get(path)
    if (index === undefined) {
      const follower = followerOf(path)
      if (!follower) return anchor.top
      path = follower.path
      anchor = { path, offset: follower.end ? Number.MAX_SAFE_INTEGER : 0, top: anchor.top }
      saveAnchor()
      index = untrack(pathIndex).get(path)
      if (index === undefined) return anchor.top
    }
    anchorFiles = { files: model.files, index }
    const collapsed = !!unwrap(collapsedFiles)[path]
    if (!collapsed && anchor.line) {
      const y = lineAnchors.get(path)?.place(anchor.line, anchor.lineOffset ?? 0)
      if (y !== undefined) return y
    }
    const section = sections.get(path)
    const mounted = !!section?.isConnected
    const start = mounted ? contentTopOf(root, section) : model.offsets[index]
    const height = mounted ? section.offsetHeight : model.offsets[index + 1] - model.offsets[index]
    // A file collapsed while you were inside it keeps its header at the top.
    const offset = collapsed && anchor.offset >= FILE_HEAD_HEIGHT ? 0 : anchor.offset
    // Staying inside an estimated section keeps it at the top, so it mounts and is placed again by its real height.
    return start + Math.max(0, Math.min(offset, height - 1))
  }
  // Writes since the last frame. Placing settles in a few; a layout that keeps moving under the anchor waits for
  // the next frame rather than looping without painting.
  let writes = 0
  let writesFrame = 0
  const write = (root: HTMLElement, y: number) => {
    const max = Math.max(0, root.scrollHeight - root.clientHeight)
    const target = Math.max(0, Math.min(max, y))
    if (Math.abs(root.scrollTop - target) >= 1) {
      if (!writesFrame)
        writesFrame = requestAnimationFrame(() => {
          const capped = writes > MAX_WRITES_PER_FRAME
          writes = 0
          writesFrame = 0
          if (capped) place()
        })
      if (++writes > MAX_WRITES_PER_FRAME) return
      root.scrollTop = target
    }
    expected = root.scrollTop
    // Windows follow before the frame paints, so the rows at the new spot mount and the anchor is placed exactly.
    // Not synchronously: the window's own effects place the anchor again, which would nest updates without end.
    if (viewportQueued) return
    viewportQueued = true
    queueMicrotask(() => {
      viewportQueued = false
      const top = root.scrollTop
      const height = root.clientHeight
      if (height > 0) setScrollViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
    })
  }
  let viewportQueued = false
  // Set while the column is hidden, which resets its scroll position without the person scrolling.
  let hidden = false
  /** Takes the anchor from what's on screen when the column has moved since it was last written or seen. */
  const noticeScroll = (root: HTMLElement) => {
    const now = root.scrollTop
    if (Math.abs(now - expected) < 1) return
    // Content shrinking below the view can pull the column up to its new end; the anchor waits for it to grow.
    const clamped = expected > now && now >= root.scrollHeight - root.clientHeight - 1
    expected = now
    if (clamped || pending || gliding) return
    const at = locate(root)
    if (!at) return
    anchor = at
    saveAnchor()
  }
  let placing = false
  let again = false
  /** Puts the anchor back at the top after a layout change. */
  const place = () => {
    const root = untrack(scroller)
    if (!root) return
    if (root.clientHeight === 0) return void (hidden = true)
    anchorView()
    if (pending) return restore()
    if (gliding) return
    if (placing) return void (again = true)
    // The person may have scrolled since the last scroll event; their spot wins over the one placed before it.
    if (hidden) {
      hidden = false
      expected = root.scrollTop
    } else noticeScroll(root)
    placing = true
    try {
      let y: number | undefined
      for (let round = 0; round < 8; round++) {
        again = false
        y = anchorTarget(root)
        if (y !== undefined) write(root, y)
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- placing the anchor can re-enter this and set it
        if (!again) break
      }
      const path = anchor.path
      const section = path ? sections.get(path) : undefined
      if (!path || y === undefined || Math.abs(root.scrollTop - y) >= 1 || !section?.isConnected) return
      if (anchor.line) {
        // The offset is the fallback until the diff is back, so it follows where the line was placed.
        const offset = root.scrollTop - contentTopOf(root, section)
        if (Math.abs(offset - anchor.offset) < 1) return
        anchor = { ...anchor, offset, top: root.scrollTop }
        saveAnchor()
      } else if (anchor.offset >= FILE_HEAD_HEIGHT && !unwrap(collapsedFiles)[path]) {
        // An anchor that only has an offset, from a section that hadn't loaded, takes the line now shown there.
        const at = locate(root)
        if (at?.path === path && at.line && Math.abs(at.offset - anchor.offset) < 1) {
          anchor = at
          saveAnchor()
        }
      }
    } finally {
      placing = false
    }
  }
  // Diffs report their changes one by one as an update renders them; placing once after all of them is enough.
  let placeQueued = false
  const placeSoon = () => {
    if (placeQueued) return
    placeQueued = true
    queueMicrotask(() => {
      placeQueued = false
      place()
    })
  }
  /** Places a view's saved spot once the panel shows and its files are listed. */
  const restore = () => {
    const root = untrack(scroller)
    if (!pending || !root || root.clientHeight === 0) return
    if (!untrack(listReady) || untrack(sectionModel).files.length === 0) return
    pending = false
    anchorFiles = undefined
    // Swapping one view's files for another's can reset the column, which isn't the person scrolling.
    expected = root.scrollTop
    place()
  }
  /** Makes `spot` the anchor and scrolls to it, gliding there when `smooth`. */
  const scrollToSpot = (spot: ScrollSpot, smooth = false) => {
    const root = untrack(scroller)
    anchorView()
    pending = false
    anchor = spot
    saveAnchor()
    gliding?.()
    if (!root) return
    if (!smooth || prefersReducedMotion()) return place()
    const y = anchorTarget(root)
    if (y === undefined) return
    const stop = () => {
      clearTimeout(timer)
      root.removeEventListener("scrollend", finish)
      for (const type of SCROLL_INPUT_EVENTS) root.removeEventListener(type, interrupt)
      if (gliding === stop) gliding = undefined
    }
    const finish = () => {
      stop()
      place()
    }
    // Input during the glide hands the column back to the person: their next scroll takes a new anchor.
    const interrupt = () => {
      stop()
      expected = Number.NaN
    }
    const timer = setTimeout(finish, GLIDE_MAX_MS)
    root.addEventListener("scrollend", finish)
    for (const type of SCROLL_INPUT_EVENTS) root.addEventListener(type, interrupt, { passive: true })
    gliding = stop
    root.scrollTo({ top: y, behavior: "smooth" })
  }
  onCleanup(() => gliding?.())
  /** Marking the file you're reading viewed moves on to the next one, whose header takes the top. */
  const moveOnFrom = (path: string) => {
    anchorView()
    if (pending || anchor.path !== path) return
    const index = untrack(pathIndex).get(path)
    const next = index === undefined ? undefined : untrack(listed)[index + 1]
    if (!next) return
    anchor = { path: next.path, offset: 0, top: anchor.top }
    saveAnchor()
  }
  /** Scrolls to `y` as if the person had, taking the anchor from what lands at the top. */
  const scrollForPerson = (y: number) => {
    const root = untrack(scroller)
    if (!root || root.clientHeight === 0) return
    anchorView()
    pending = false
    gliding?.()
    write(root, y)
    const at = locate(root)
    if (!at) return
    anchor = at
    saveAnchor()
  }
  // Which files are collapsed belongs to the session shown; loaded before its spot, which depends on the heights.
  let collapsedKey: string | undefined
  const keepCollapsed = () => {
    if (collapsedKey) putLru(collapsedMemory, collapsedKey, { ...unwrap(collapsedFiles) }, DIR_CACHE_MAX)
  }
  /** Safe to call from any effect that changes them, as effects following the session run in no fixed order. */
  const loadCollapsed = (key = untrack(spotKey)) => {
    if (key === collapsedKey) return
    keepCollapsed()
    collapsedKey = key
    setCollapsedFiles(reconcile({ ...collapsedMemory.get(key) }))
  }
  createEffect(on(spotKey, loadCollapsed))
  onCleanup(keepCollapsed)
  createEffect(
    on([spotKey, spotView], () => {
      anchorView()
      // Sessions in one folder share the listed files, so nothing else may change to trigger the restore.
      queueMicrotask(restore)
    }),
  )
  // Share one rAF-coalesced scroll + resize listener across all virtualized diffs in the panel.
  createEffect(() => {
    const root = scroller()
    if (!root) return
    expected = root.scrollTop
    let raf = 0
    const sync = () => {
      const height = root.clientHeight
      if (height === 0) return
      const top = root.scrollTop
      setScrollViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
      setScrollHeight(root.scrollHeight)
    }
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        sync()
      })
    }
    // The anchor is taken at once, so a switch away before the next frame still keeps the latest spot.
    const onScroll = () => {
      if (root.clientHeight === 0) return void (hidden = true)
      anchorView()
      if (hidden) place()
      else noticeScroll(root)
      schedule()
    }
    const onResize = () => {
      place()
      schedule()
    }
    sync()
    place()
    root.addEventListener("scroll", onScroll, { passive: true })
    const observer = new ResizeObserver(onResize)
    observer.observe(root)
    onCleanup(() => {
      if (raf) cancelAnimationFrame(raf)
      root.removeEventListener("scroll", onScroll)
      observer.disconnect()
    })
  })
  return {
    /** What marking files viewed needs from here. */
    forViewed: { loadCollapsed, moveOnFrom },
    lineAnchors,
    listReady,
    place,
    placeSoon,
    scroller,
    scrollForPerson,
    scrollHeight,
    scrollToSpot,
    scrollViewport,
    setScroller,
    setScrollHeight,
    setScrollViewport,
  }
}
