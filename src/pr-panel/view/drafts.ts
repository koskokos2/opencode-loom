import { batch } from "solid-js"
import { createStore } from "solid-js/store"
import type { ThreadBusy } from "../types"

/** A reply to a thread, a new comment on the PR, or an edit of a comment. */
type Kind = "reply" | "comment" | "edit"
/** `original` is the comment an edit started from. */
type Draft = { text: string; original?: string }

const KINDS: readonly Kind[] = ["reply", "comment", "edit"]
const NEW_COMMENT = "new"
const DRAFTS_KEPT = 30

// Shared by every PR panel in the window, since a panel is torn down when its tab or session leaves the screen.
const [drafts, setDrafts] = createStore<Partial<Record<string, Draft>>>({})
/** The draft whose box is open, by where it is and its kind. */
const [opened, setOpened] = createStore<Partial<Record<string, string>>>({})
const [sending, setSending] = createStore<Partial<Record<string, boolean>>>({})
/** Draft keys, the one written last at the end. */
let recent: string[] = []

/** What each thread is waiting on, by its GitHub id. */
export const [busyThreads, setBusyThreads] = createStore<Partial<Record<string, ThreadBusy>>>({})

const plain = (text: string) => text.replace(/\r\n/g, "\n").trimEnd()
export const sameText = (a: string, b: string) => plain(a) === plain(b)
const unsent = (draft: Draft | undefined) =>
  !!draft && !!draft.text.trim() && !(draft.original !== undefined && sameText(draft.text, draft.original))

/** Forgets a draft, once GitHub has it or there is nothing left in it. */
export const dropDraft = (key: string) =>
  batch(() => {
    recent = recent.filter((item) => item !== key)
    const slot = key.slice(0, key.lastIndexOf("\n"))
    if (opened[slot] === key) setOpened(slot, undefined)
    setDrafts(key, undefined)
  })
const touch = (key: string) => {
  recent = [...recent.filter((item) => item !== key), key]
  if (recent.length <= DRAFTS_KEPT) return
  const oldest = recent.find((item) => !sending[item])
  if (oldest) dropDraft(oldest)
}
export const isSending = (key: string) => !!sending[key]
export const markSending = (key: string, on: boolean) => setSending(key, on || undefined)

/** The text being written on one PR in one session. `place` names both. */
export function createDrafts(place: () => string) {
  let focus: string | undefined
  const slotOf = (kind: Kind) => `${place()}\n${kind}`
  const keyOf = (kind: Kind, id = NEW_COMMENT) => `${slotOf(kind)}\n${id}`
  const current = (kind: Kind) => {
    const key = opened[slotOf(kind)]
    const draft = key ? drafts[key] : undefined
    return key && draft ? { key, id: key.slice(key.lastIndexOf("\n") + 1), draft } : undefined
  }
  const close = (kind: Kind) => {
    const item = current(kind)
    if (!item) return
    if (unsent(item.draft)) setOpened(slotOf(kind), undefined)
    else dropDraft(item.key)
  }
  /** Opens a box with what was left in it, or `original` for an edit. The box open before it closes. */
  const open = (kind: Kind, id = NEW_COMMENT, original?: string) =>
    batch(() => {
      const key = keyOf(kind, id)
      if (current(kind)?.key !== key) close(kind)
      if (!unsent(drafts[key])) setDrafts(key, { text: original ?? "", original })
      setOpened(slotOf(kind), key)
      touch(key)
      focus = key
    })
  const write = (kind: Kind, text: string) => {
    const key = current(kind)?.key
    if (!key) return
    setDrafts(key, "text", text)
    touch(key)
  }
  /** Closes the boxes with nothing unsent in them, for a panel that comes back to this PR. */
  const tidy = () => {
    for (const kind of KINDS) {
      const item = current(kind)
      if (item && !unsent(item.draft)) dropDraft(item.key)
    }
  }
  /** Whether a box was just opened by its button and should take the focus. One that reappears leaves it alone. */
  const takeFocus = (kind: Kind) => {
    const wanted = !!focus && focus === current(kind)?.key
    if (wanted) focus = undefined
    return wanted
  }
  return { close, current, keyOf, open, takeFocus, text: (kind: Kind) => current(kind)?.draft.text ?? "", tidy, write }
}
export type Drafts = ReturnType<typeof createDrafts>
