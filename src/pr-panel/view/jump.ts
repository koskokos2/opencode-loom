import type { Accessor, Setter } from "solid-js"
import { onCleanup } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { PrConversationComment } from "../../rpc/github-types"
import type { createStatusLabels } from "./status-labels"
import type { createThreadGroups } from "./thread-groups"

export type JumpDeps = {
  activeTab: Accessor<"conversation" | "threads" | "checks" | "description">
  collapsedThreads: Partial<Record<string, boolean>>
  convoItems: Map<string, HTMLElement>
  flashId: Accessor<string | undefined>
  groupedThreads: ReturnType<typeof createThreadGroups>["groupedThreads"]
  rootElement: () => HTMLDivElement | undefined
  scrollElement: () => HTMLDivElement | undefined
  setCollapsedThreads: SetStoreFunction<Partial<Record<string, boolean>>>
  setFlashId: Setter<string | undefined>
  threadSections: Map<string, HTMLElement>
  unreadComments: Accessor<PrConversationComment[]>
  yourTurn: ReturnType<typeof createStatusLabels>["yourTurn"]
}

export function createJump(deps: JumpDeps) {
  const {
    activeTab,
    collapsedThreads,
    convoItems,
    flashId,
    groupedThreads,
    rootElement,
    scrollElement,
    setCollapsedThreads,
    setFlashId,
    threadSections,
    unreadComments,
    yourTurn,
  } = deps
  let flashTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (flashTimer) clearTimeout(flashTimer)
  })
  const threadEls = new Map<string, HTMLElement>()
  // Steps through items in order, wrapping around; starts from the scroll position when none is current.
  // `anchorOf` locates an item for that, and `reveal` brings the chosen one into view.
  const jumpThrough = (
    ids: readonly string[],
    anchorOf: (id: string) => HTMLElement | undefined,
    reveal: (id: string) => void,
    direction: 1 | -1,
  ) => {
    if (ids.length === 0) return
    const current = ids.indexOf(flashId() ?? "")
    let index: number
    if (current !== -1) index = (current + direction + ids.length) % ids.length
    else {
      const top = scrollElement()?.getBoundingClientRect().top ?? 0
      const below = ids.findIndex((id) => (anchorOf(id)?.getBoundingClientRect().top ?? 0) > top + 8)
      index = direction === 1 ? (below === -1 ? 0 : below) : below <= 0 ? ids.length - 1 : below - 1
    }
    const id = ids[index]
    setFlashId(id)
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => setFlashId(undefined), 1600)
    reveal(id)
  }
  const scrollToItem = (el?: HTMLElement) => el?.scrollIntoView({ block: "start", behavior: "smooth" })
  const jumpUnread = (direction: 1 | -1) =>
    jumpThrough(
      unreadComments().map((comment) => comment.id),
      (id) => convoItems.get(id),
      (id) => scrollToItem(convoItems.get(id)),
      direction,
    )
  const jumpYourTurn = (direction: 1 | -1) => {
    const turns = groupedThreads().flatMap((group) => group.threads.filter(yourTurn))
    jumpThrough(
      turns.map((thread) => thread.id),
      (id) => threadSections.get(id),
      (id) => {
        if (collapsedThreads[id]) setCollapsedThreads(id, false)
        queueMicrotask(() => scrollToItem(threadSections.get(id)))
      },
      direction,
    )
  }
  const onPanelKeyDown = (event: KeyboardEvent) => {
    const tab = activeTab()
    if ((tab !== "conversation" && tab !== "threads") || event.metaKey || event.ctrlKey || event.altKey) return
    const key = event.key.toLowerCase()
    if (key !== "j" && key !== "k") return
    const target = event.target instanceof Element ? event.target : null
    if (target && (target.closest("input, textarea, select, [contenteditable]") || !rootElement()?.contains(target)))
      return
    event.preventDefault()
    if (tab === "conversation") jumpUnread(key === "j" ? 1 : -1)
    else jumpYourTurn(key === "j" ? 1 : -1)
  }
  document.addEventListener("keydown", onPanelKeyDown)
  onCleanup(() => document.removeEventListener("keydown", onPanelKeyDown))
  return threadEls
}
