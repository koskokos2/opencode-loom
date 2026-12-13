import type { ConversationCursors, PrConversationComment } from "../rpc/github-types"
import type { Details } from "./types"

// Each session gets its own panel, so a session switch remounts it. The last loaded PR is kept here so coming back
// shows it right away while a fresh load runs.
type CachedPr = {
  data: Details
  older: PrConversationComment[]
  olderMore?: ConversationCursors
  olderLoaded: boolean
}
export const PR_CACHE_MAX = 20
export const prCache = new Map<string, CachedPr>()

export const putLru = <V>(map: Map<string, V>, key: string, value: V, max: number) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}
