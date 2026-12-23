import type { ConversationCursors, PrConversationComment } from "../rpc/github-types"
import type { Loaded } from "./older-pages"
import type { Details } from "./types"

// Each session gets its own panel, so a session switch remounts it. The last loaded PR is kept here so coming back
// shows it right away while a fresh load runs.
type CachedPr = {
  data: Details
  older?: Loaded<PrConversationComment, ConversationCursors>
}
export const PR_CACHE_MAX = 20
export const prCache = new Map<string, CachedPr>()
