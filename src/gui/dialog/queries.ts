import { createSignal } from "solid-js"
import type { SessionTextSearch } from "../../rpc/session-types"

// Each tab has its own search, cleared on opening the dialog.
export function createQueries() {
  const [dialogQuery, setDialogQuery] = createSignal("")
  const [activeQuery, setActiveQuery] = createSignal("")
  const [newQuery, setNewQuery] = createSignal("")
  const [prQuery, setPrQuery] = createSignal("")
  const [messagesQuery, setMessagesQuery] = createSignal("")
  const [messageScope, setMessageScope] = createSignal("all")
  const [messageSort, setMessageSort] = createSignal<"best" | "newest">("best")
  const messageCache = new Map<string, SessionTextSearch>()
  return {
    dialogQuery,
    setDialogQuery,
    activeQuery,
    setActiveQuery,
    newQuery,
    setNewQuery,
    prQuery,
    setPrQuery,
    messagesQuery,
    setMessagesQuery,
    messageScope,
    setMessageScope,
    messageSort,
    setMessageSort,
    messageCache,
  }
}
