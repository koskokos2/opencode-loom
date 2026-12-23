import { getLru, putLru } from "../lru"
import type { ChangesPanelDeps, KeptComment } from "./deps"
import type { PageSession } from "./page-channel"

// The renderer is shared by every session and tab, so unsent comments stay with the one they were written in.
const kept = new Map<string, readonly KeptComment[]>()
const MAX_KEPT = 20

export function pageComments({ sessionId, directory, tab }: Pick<PageSession, "sessionId" | "directory" | "tab">) {
  const key = JSON.stringify([sessionId, directory, tab])
  const comments: NonNullable<ChangesPanelDeps["comments"]> = {
    get: () => getLru(kept, key) ?? [],
    set: (list) => {
      if (list.length) putLru(kept, key, list, MAX_KEPT)
      else kept.delete(key)
    },
  }
  return comments
}
