import type { Accessor, Setter } from "solid-js"
import { createEffect, createSignal, onCleanup, untrack } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import { reconcile } from "solid-js/store"
import { putLru } from "../../lru"
import type { ConversationCursors, PrConversationComment, ReviewThread } from "../../rpc/github-types"
import { PR_CACHE_MAX, prCache } from "../cache"
import type { PrPanelDeps } from "../deps"
import { POLL_MS, TICK_MS } from "../layout"
import { threadWaitsForViewer } from "../threads"
import {
  type Details,
  type LoadError,
  PR_TABS,
  type PrSeen,
  type PrSpot,
  type PrTab,
  type PrTarget,
  SEEN_KNOWN_KEPT,
  type ThreadGroup,
} from "../types"
import type { EarlierComments } from "./earlier-comments"
import type { createThreadGroups } from "./thread-groups"

export type LoadingDeps = {
  activeFile: Accessor<string | undefined>
  activeTab: Accessor<"threads" | "conversation" | "checks" | "description">
  convoItems: Map<string, HTMLElement>
  deps: PrPanelDeps
  fileSection: ReturnType<typeof createThreadGroups>["fileSection"]
  groupPaths: ReturnType<typeof createThreadGroups>["groupPaths"]
  memoryKey: () => string
  older: Accessor<PrConversationComment[]>
  olderLoaded: Accessor<boolean>
  olderMore: Accessor<ConversationCursors | undefined>
  pr: () => Details | undefined
  rootElement: () => HTMLDivElement | undefined
  setActiveFile: Setter<string | undefined>
  setActiveTab: Setter<"threads" | "conversation" | "checks" | "description">
  setBlockersOpen: Setter<boolean>
  setCollapsedThreads: SetStoreFunction<Partial<Record<string, boolean>>>
  setComposingConvo: Setter<boolean>
  setConvoBody: Setter<string>
  setEarlier: SetStoreFunction<EarlierComments>
  setEditing: Setter<{ id: string; original: string } | undefined>
  setExpandedBots: SetStoreFunction<Partial<Record<string, boolean>>>
  setFadeBottom: Setter<boolean>
  setFadeTop: Setter<boolean>
  setFilterEpoch: Setter<number>
  setFlashId: Setter<string | undefined>
  setLoadError: Setter<LoadError | undefined>
  setLoading: Setter<boolean>
  setNow: Setter<number>
  setOlder: Setter<PrConversationComment[]>
  setOlderLoaded: Setter<boolean>
  setOlderMore: Setter<ConversationCursors | undefined>
  setOpenRead: SetStoreFunction<Partial<Record<string, boolean>>>
  setPrStore: SetStoreFunction<{ data?: Details }>
  setQuietUpdateOpen: Setter<boolean>
  setReplyBody: Setter<string>
  setReplyingId: Setter<string | undefined>
  setScrolling: Setter<boolean>
  setShownGroups: Setter<ReadonlySet<ThreadGroup> | undefined>
  setShowPassedChecks: Setter<boolean>
  setUpdateMenuOpen: Setter<boolean>
  target: Accessor<PrTarget | undefined>
  threadSections: Map<string, HTMLElement>
}

export function createLoading(input: LoadingDeps) {
  const {
    activeFile,
    activeTab,
    convoItems,
    deps,
    fileSection,
    groupPaths,
    memoryKey,
    older,
    olderLoaded,
    olderMore,
    pr,
    rootElement,
    setActiveFile,
    setActiveTab,
    setBlockersOpen,
    setCollapsedThreads,
    setComposingConvo,
    setConvoBody,
    setEarlier,
    setEditing,
    setExpandedBots,
    setFadeBottom,
    setFadeTop,
    setFilterEpoch,
    setFlashId,
    setLoadError,
    setLoading,
    setNow,
    setOlder,
    setOlderLoaded,
    setOlderMore,
    setOpenRead,
    setPrStore,
    setQuietUpdateOpen,
    setReplyBody,
    setReplyingId,
    setScrolling,
    setShownGroups,
    setShowPassedChecks,
    setUpdateMenuOpen,
    target,
    threadSections,
  } = input

  let scrollEl: HTMLDivElement | undefined
  const scrollElement = () => scrollEl
  let scrollTimer: ReturnType<typeof setTimeout> | undefined
  const updateScrollEdges = (el?: HTMLDivElement) => {
    const box = el ?? scrollEl
    if (!box) return
    setFadeTop(box.scrollTop > 4)
    setFadeBottom(box.scrollTop + box.clientHeight < box.scrollHeight - 4)
  }

  // Each sub-tab opens where it was left, or at the top. A remembered spot waits until its item is shown and the
  // content can reach it, and is dropped once the user scrolls or switches sub-tabs. Nothing is saved while it waits,
  // so the short, still-loading view can't overwrite it.
  let spots: PrSpot[] = []
  let pendingSpot: PrSpot | undefined
  const anchorsOf = (tab: string) =>
    tab === "threads" ? threadSections : tab === "conversation" ? convoItems : undefined
  const shown = (el: HTMLElement | undefined): el is HTMLElement => !!el?.isConnected && el.checkVisibility()
  const offsetIn = (box: HTMLElement, el: HTMLElement) =>
    el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
  const spotIn = (box: HTMLElement, tab: PrTab): PrSpot => {
    const top = box.scrollTop
    let anchor: { id: string; at: number } | undefined
    for (const [id, el] of anchorsOf(tab) ?? []) {
      if (!shown(el)) continue
      const at = offsetIn(box, el)
      if (at <= top && (!anchor || at > anchor.at)) anchor = { id, at }
    }
    return anchor ? { tab, anchor: anchor.id, offset: top - anchor.at, top } : { tab, offset: 0, top }
  }
  const restoreSpot = () => {
    const box = scrollEl
    const spot = pendingSpot
    if (!spot || !box || box.clientHeight === 0) return
    if (spot.tab !== untrack(activeTab)) {
      pendingSpot = undefined
      return
    }
    const el = spot.anchor ? anchorsOf(spot.tab)?.get(spot.anchor) : undefined
    // While the PR loads its items aren't shown yet; once it has loaded, a missing item falls back to the offset.
    if (spot.anchor && !shown(el) && !untrack(pr)) return
    const top = shown(el) ? offsetIn(box, el) + spot.offset : spot.top
    const max = box.scrollHeight - box.clientHeight
    if (max >= top) pendingSpot = undefined
    box.scrollTop = Math.min(top, max)
  }
  // Finding the item at the top measures every thread or comment, so it runs at most once a frame while scrolling.
  let rememberFrame = 0
  const rememberSoon = () => {
    rememberFrame ||= requestAnimationFrame(() => {
      rememberFrame = 0
      rememberView()
    })
  }
  onCleanup(() => cancelAnimationFrame(rememberFrame))
  const rememberView = () => {
    const key = untrack(seenKey)
    const tab = untrack(activeTab)
    const box = scrollEl
    if (!key || pendingSpot?.tab === tab) return
    pendingSpot = undefined
    if (box && box.clientHeight > 0) spots = [...spots.filter((spot) => spot.tab !== tab), spotIn(box, tab)]
    deps.views.set(untrack(memoryKey), { pr: key, tab, spots })
  }
  createEffect(() => {
    void pr()
    void older()
    requestAnimationFrame(restoreSpot)
  })

  const observeScroll = (el: HTMLDivElement) => {
    scrollEl = el
    queueMicrotask(() => updateScrollEdges(el))
    const observer = new ResizeObserver(() => {
      restoreSpot()
      updateScrollEdges(el)
    })
    observer.observe(el)
    const stopRestore = () => (pendingSpot = undefined)
    for (const type of ["wheel", "pointerdown", "keydown", "touchstart"] as const)
      el.addEventListener(type, stopRestore, { passive: true })
    onCleanup(() => {
      observer.disconnect()
      for (const type of ["wheel", "pointerdown", "keydown", "touchstart"] as const)
        el.removeEventListener(type, stopRestore)
    })
  }

  const switchTab = (tab: PrTab) => {
    setActiveTab(tab)
  }

  const onScroll = (event: Event) => {
    const box = event.currentTarget
    if (!(box instanceof HTMLDivElement)) return
    rememberSoon()
    updateScrollEdges(box)
    if (activeTab() === "threads") {
      let topFile = groupPaths()[0]
      for (const path of groupPaths()) {
        const section = fileSection(path)
        if (section && section.offsetTop <= box.scrollTop + 24) topFile = path
      }
      if (topFile && topFile !== activeFile()) setActiveFile(topFile)
    }
    setScrolling(true)
    if (scrollTimer) clearTimeout(scrollTimer)
    scrollTimer = setTimeout(() => setScrolling(false), 700)
  }

  onCleanup(() => {
    if (scrollTimer) clearTimeout(scrollTimer)
  })

  // What counts as seen in threads is saved per PR across reloads: comments up to the time you last pressed Mark
  // seen (or first opened the PR), comments you posted yourself, and comments of threads you acted on (reply,
  // resolve, Fix, Ask, Attach, collapse) or comments you expanded or opened on GitHub. Anything else is new, even if
  // it arrived while OpenCode was closed. Conversation comments have their own per-comment read state instead.
  let seen: PrSeen | undefined
  const [fresh, setFresh] = createSignal<ReadonlySet<string>>(new Set())
  const seenKey = () => {
    const value = target()
    return value ? `${value.repo}#${value.number}` : ""
  }
  const watched = (data: Details) =>
    data.threads.filter((thread) => !thread.resolved).flatMap((thread) => thread.comments)
  const freshOf = (data: Details) => {
    const state = seen
    return new Set(
      state
        ? watched(data)
            .filter((comment) => comment.created > state.at && !state.known.includes(comment.url))
            .map((comment) => comment.url)
        : [],
    )
  }
  const cacheOlder = (key: string) => {
    const cached = prCache.get(key)
    if (!cached) return
    cached.older = older()
    cached.olderMore = olderMore()
    cached.olderLoaded = olderLoaded()
  }
  let generation = 0
  // `auto` loads, on opening and polling, may share a read already running; any other load follows an action or a
  // click and waits for a read that starts after it.
  const load = async (options?: { absorbThread?: string; auto?: "open" | "poll" }) => {
    const rpc = deps.rpc()
    const currentTarget = target()
    if (!rpc || !currentTarget) return
    const current = ++generation
    setLoading(true)
    try {
      const next = deps.readPullRequest
        ? await deps.readPullRequest(currentTarget, {
            fresh: !options?.auto,
            lane: options?.auto === "poll" ? "background" : "interactive",
          })
        : await rpc.githubPullRequest(currentTarget)
      if (current !== generation) return
      if (next.status === "ok" && next.pr) {
        const comments = watched(next.pr)
        // Re-read on every load, so a Mark seen in another panel on the same PR isn't overwritten later.
        if (deps.seenReady()) {
          seen = deps.seenOf(seenKey())
          if (!seen) {
            seen = { at: Math.max(Date.now(), ...comments.map((comment) => comment.created)), known: [] }
            deps.setSeen(seenKey(), seen)
          }
        }
        // Comments the user just posted locally shouldn't light up as "New".
        const posted = (
          options?.absorbThread
            ? (next.pr.threads.find((thread) => thread.id === options.absorbThread)?.comments ?? [])
            : []
        ).map((comment) => comment.url)
        if (posted.length > 0 && seen) {
          seen = { at: seen.at, known: [...new Set([...seen.known, ...posted])].slice(-SEEN_KNOWN_KEPT) }
          deps.setSeen(seenKey(), seen)
        }
        setFresh(freshOf(next.pr))
        const known = prCache.get(seenKey())
        putLru(
          prCache,
          seenKey(),
          {
            data: structuredClone(next.pr),
            older: known?.older ?? [],
            olderMore: known?.olderMore,
            olderLoaded: known?.olderLoaded ?? false,
          },
          PR_CACHE_MAX,
        )
        setPrStore("data", reconcile(next.pr, { key: "id" }))
        setLoadError(undefined)
        const loaded = next.pr
        deps.onStatus?.(loaded, loaded.threads.filter((thread) => threadWaitsForViewer(loaded, thread)).length)
        queueMicrotask(() => updateScrollEdges())
      } else {
        setLoadError({
          status: next.status === "ok" ? "error" : next.status,
          message: next.message,
        })
      }
    } catch (cause) {
      if (current === generation) setLoadError({ status: "error", message: String(cause) })
    } finally {
      if (current === generation) setLoading(false)
    }
  }
  createEffect(() => {
    void target()?.number
    void target()?.repo
    const key = seenKey()
    const cached = untrack(() => prCache.get(key))
    const remembered = deps.views.get(memoryKey())
    const same = remembered?.pr === key
    spots = same ? [...remembered.spots] : []
    seen = cached && untrack(deps.seenReady) ? untrack(() => deps.seenOf(key)) : undefined
    setFresh(cached ? freshOf(cached.data) : new Set<string>())
    setOpenRead(reconcile({}))
    setFlashId(undefined)
    setOlder(cached?.older ?? [])
    setOlderMore(cached?.olderMore)
    setOlderLoaded(cached?.olderLoaded ?? false)
    // Setting one PR over another would merge them, leaving fields that only the old one had.
    setPrStore("data", undefined)
    if (cached) setPrStore("data", structuredClone(cached.data))
    setLoadError(undefined)
    setActiveTab((same && PR_TABS.find((tab) => tab === remembered.tab)) || "threads")
    setUpdateMenuOpen(false)
    setQuietUpdateOpen(false)
    setBlockersOpen(false)
    setShowPassedChecks(false)
    setShownGroups(undefined)
    setFilterEpoch((epoch) => epoch + 1)
    setCollapsedThreads(reconcile({}))
    setEarlier(reconcile({}))
    setExpandedBots(reconcile({}))
    setActiveFile(undefined)
    setReplyingId(undefined)
    setReplyBody("")
    setComposingConvo(false)
    setConvoBody("")
    setEditing(undefined)
    void load({ auto: "open" })
  })
  // After the reset above, so a new PR's spots are in place first.
  createEffect(() => {
    const key = seenKey()
    const tab = activeTab()
    untrack(() => {
      pendingSpot = spots.find((spot) => spot.tab === tab) ?? { tab, offset: 0, top: 0 }
      if (key) deps.views.set(memoryKey(), { pr: key, tab, spots })
      requestAnimationFrame(restoreSpot)
    })
  })

  const closedOrMerged = () => {
    const state = pr()?.state
    return state === "MERGED" || state === "CLOSED"
  }

  // Side panels stay mounted while another tab is in front, so visibility is checked on each tick.
  const onScreen = () => !!rootElement()?.checkVisibility() && !document.hidden && document.hasFocus()
  const pollTimer = setInterval(() => {
    if (onScreen() && !closedOrMerged()) void load({ auto: "poll" })
  }, POLL_MS)
  const tickTimer = setInterval(() => {
    if (onScreen()) setNow(Date.now())
  }, TICK_MS)
  onCleanup(() => {
    clearInterval(pollTimer)
    clearInterval(tickTimer)
  })

  const markSeen = () => {
    const data = pr()
    const latest = data ? Math.max(0, ...watched(data).map((comment) => comment.created)) : 0
    seen = { at: Math.max(seen?.at ?? 0, latest, Date.now()), known: [] }
    deps.setSeen(seenKey(), seen)
    setFresh(new Set<string>())
  }
  const markCommentsSeen = (urls: readonly string[]) => {
    const current = seen
    const marked = urls.filter((url) => fresh().has(url))
    if (!current || marked.length === 0) return
    seen = { at: current.at, known: [...new Set([...current.known, ...marked])].slice(-SEEN_KNOWN_KEPT) }
    deps.setSeen(seenKey(), seen)
    const next = new Set(fresh())
    for (const url of marked) next.delete(url)
    setFresh(next)
  }
  const markThreadsSeen = (threads: readonly ReviewThread[]) =>
    markCommentsSeen(threads.flatMap((thread) => thread.comments.map((comment) => comment.url)))
  return {
    cacheOlder,
    closedOrMerged,
    fresh,
    load,
    markCommentsSeen,
    markSeen,
    markThreadsSeen,
    observeScroll,
    onScroll,
    scrollElement,
    seenKey,
    switchTab,
    updateScrollEdges,
  }
}
