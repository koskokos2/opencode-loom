import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createMemo, onCleanup, Show, untrack } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { ReviewThread } from "../../rpc/github-types"
import { STARTED_SKEW_MS } from "../threads"
import { type Details, THREAD_GROUPS, type ThreadGroup } from "../types"

export type ThreadGroupsDeps = {
  activeFile: Accessor<string | undefined>
  activeTab: Accessor<"threads" | "conversation" | "checks" | "description">
  ctx: Context
  filterEpoch: Accessor<number>
  freshIn: (thread: ReviewThread) => number
  pr: () => Details | undefined
  scrollElement: () => HTMLDivElement | undefined
  setActiveFile: Setter<string | undefined>
  setCollapsedThreads: SetStoreFunction<Partial<Record<string, boolean>>>
  setFilterEpoch: Setter<number>
  setFoldedChips: Setter<number>
  setShownGroups: Setter<ReadonlySet<ThreadGroup> | undefined>
  shownGroups: Accessor<ReadonlySet<ThreadGroup> | undefined>
  threadSections: Map<string, HTMLElement>
  wide: Accessor<boolean>
  yourTurn: (thread: ReviewThread) => boolean
}

export function createThreadGroups(deps: ThreadGroupsDeps) {
  const {
    activeFile,
    activeTab,
    ctx,
    filterEpoch,
    freshIn,
    pr,
    scrollElement,
    setActiveFile,
    setCollapsedThreads,
    setFilterEpoch,
    setFoldedChips,
    setShownGroups,
    shownGroups,
    threadSections,
    wide,
    yourTurn,
  } = deps

  const unresolvedThreads = createMemo(() => (pr()?.threads ?? []).filter((thread) => !thread.resolved))
  const groupOf = (thread: ReviewThread): ThreadGroup =>
    thread.resolved ? "resolved" : yourTurn(thread) ? "you" : "others"
  // Your own PR opens on the threads waiting for you; someone else's on every open thread.
  const groupsShown = (): ReadonlySet<ThreadGroup> =>
    shownGroups() ?? new Set<ThreadGroup>(pr()?.viewerIsAuthor ? ["you"] : ["you", "others"])
  const groupCount = createMemo(() => {
    const count: Record<ThreadGroup, number> = { you: 0, others: 0, resolved: 0 }
    for (const thread of pr()?.threads ?? []) count[groupOf(thread)]++
    return count
  })
  const toggleGroup = (group: ThreadGroup) => {
    const next = new Set(groupsShown())
    if (next.has(group)) next.delete(group)
    else next.add(group)
    setShownGroups(next)
    setFilterEpoch((epoch) => epoch + 1)
  }
  // Replying or resolving moves a thread to another group, and a thread you start while the panel is open lands in
  // Waiting on others; either stays on screen until the filter changes, rather than vanishing as you act on it.
  // Keyed by the loaded PR rather than the target, which changes before the new PR's data arrives.
  type VisibleState = {
    key: string
    since: number
    epoch: number
    known: ReadonlySet<string>
    threads: ReviewThread[]
  }
  const visibleState = createMemo<VisibleState>((previous) => {
    const data = pr()
    const key = data ? `${data.repo}#${data.number}` : ""
    const epoch = filterEpoch()
    const groups = groupsShown()
    const all = data?.threads ?? []
    const viewer = data?.viewer
    const same = !!key && previous?.key === key
    const since = same ? previous.since : Date.now()
    const stay = new Set(same && previous.epoch === epoch ? previous.threads.map((thread) => thread.id) : [])
    const started = (thread: ReviewThread) => {
      const first = thread.comments.at(0)
      return (
        same &&
        !previous.known.has(thread.id) &&
        !!viewer &&
        first?.author === viewer &&
        first.created >= since - STARTED_SKEW_MS
      )
    }
    const threads = all.filter((thread) => groups.has(groupOf(thread)) || stay.has(thread.id) || started(thread))
    return { key, since, epoch, known: new Set(all.map((thread) => thread.id)), threads }
  })
  const visibleThreads = () => visibleState().threads
  const visibleOpenThreads = createMemo(() => visibleThreads().filter((thread) => !thread.resolved))
  const allOpenShown = () => visibleOpenThreads().length === unresolvedThreads().length
  // Every chip stays in place even at 0, so an unpressed group is still there to press once a thread joins it.
  const shownChips = () => THREAD_GROUPS
  // Chips drop their labels from the right, one at a time, until the bar fits on one line. Changes made while
  // measuring are dropped from the mutation queue so they don't trigger another pass.
  const observeThreadBar = (bar: HTMLDivElement) => {
    let frame = 0
    const fits = () => {
      const mids = Array.from(bar.querySelectorAll<HTMLElement>(":scope > *, .wpr-chip"))
        .map((el) => el.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.height > 0)
        .map((box) => box.top + box.height / 2)
      return mids.length === 0 || Math.max(...mids) - Math.min(...mids) < 6
    }
    const measure = () => {
      frame = 0
      const total = untrack(shownChips).length
      let folded = 0
      setFoldedChips(0)
      while (folded < total && !fits()) setFoldedChips(++folded)
      mutation.takeRecords()
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    const resize = new ResizeObserver(schedule)
    const mutation = new MutationObserver(schedule)
    resize.observe(bar)
    mutation.observe(bar, { childList: true, subtree: true, characterData: true })
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- some test DOMs have no font loading API
    void document.fonts?.ready.then(schedule)
    onCleanup(() => {
      resize.disconnect()
      mutation.disconnect()
      cancelAnimationFrame(frame)
    })
  }
  const ThreadsEmpty = () => (
    <p class="wpr-muted wpr-empty-tab">
      <Show when={unresolvedThreads().length > 0 || groupsShown().has("resolved")} fallback={ctx.t("pr.allResolved")}>
        <Show
          when={groupsShown().has("you") && !groupsShown().has("others") && groupCount().others > 0}
          fallback={ctx.t("pr.noMatchingThreads")}
        >
          {ctx.t("pr.nothingForYou")}{" "}
          <button type="button" class="wpr-text-link" onClick={() => toggleGroup("others")}>
            {ctx.plural("pr.showWaitingOnOthers", groupCount().others)}
          </button>
        </Show>
      </Show>
    </p>
  )
  const yourTurnCount = createMemo(() => unresolvedThreads().filter(yourTurn).length)

  const freshThreadCount = createMemo(() => unresolvedThreads().reduce((sum, thread) => sum + freshIn(thread), 0))

  const groupedThreads = createMemo(() => {
    const groups: { path: string; threads: ReviewThread[] }[] = []
    const byPath = new Map<string, { path: string; threads: ReviewThread[] }>()
    for (const thread of visibleThreads()) {
      let entry = byPath.get(thread.path)
      if (!entry) {
        entry = { path: thread.path, threads: [] }
        byPath.set(thread.path, entry)
        groups.push(entry)
      }
      entry.threads.push(thread)
    }
    return groups
  })
  const groupPaths = createMemo(() => groupedThreads().map((group) => group.path))
  const railAvailable = () => wide() && activeTab() === "threads" && groupPaths().length > 1
  const groupByPath = createMemo(() => new Map(groupedThreads().map((group) => [group.path, group])))
  // Threads of one file stay next to each other. The PR store reconciles threads by id, so 30s polls keep these
  // objects and never remount thread sections or drop reply textarea focus.
  const orderedThreads = createMemo(() => groupedThreads().flatMap((group) => group.threads))
  const fileSection = (path: string) => {
    const first = groupByPath().get(path)?.threads[0]
    return first ? threadSections.get(first.id) : undefined
  }
  const resolvedActiveFile = () => {
    const current = activeFile()
    return current && groupByPath().has(current) ? current : groupPaths()[0]
  }

  const jumpToFile = (path: string) => {
    setActiveFile(path)
    const first = groupByPath().get(path)?.threads[0]
    if (first) setCollapsedThreads(first.id, false)
    queueMicrotask(() => {
      const section = fileSection(path)
      const box = scrollElement()
      if (!section || !box) return
      box.scrollTo({ top: section.offsetTop, behavior: "smooth" })
    })
  }
  return {
    allOpenShown,
    fileSection,
    freshThreadCount,
    groupByPath,
    groupCount,
    groupedThreads,
    groupPaths,
    groupsShown,
    jumpToFile,
    observeThreadBar,
    orderedThreads,
    railAvailable,
    resolvedActiveFile,
    shownChips,
    ThreadsEmpty,
    toggleGroup,
    unresolvedThreads,
    visibleOpenThreads,
    visibleThreads,
    yourTurnCount,
  }
}
