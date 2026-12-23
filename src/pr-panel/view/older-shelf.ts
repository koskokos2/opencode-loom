import { batch, onCleanup } from "solid-js"
import { createStore, reconcile, unwrap } from "solid-js/store"
import { createOlderLists, type Entry, type Newest } from "../older-lists"
import type { Loaded, Page } from "../older-pages"

type Item = { id: string; url: string; created: number; body: string }

/** Older comments loaded on request, in stores the panel's views follow. */
export function createOlderShelf<T extends Item, C extends string | object>(options: {
  newest: (id: string) => Newest<T, C> | undefined
  read: (id: string, cursor: C) => Promise<Page<T, C>>
  editing: (id: string) => boolean
  renew: (id: string, item: T) => void
  changed?: () => void
}) {
  const [entries, setEntries] = createStore<Partial<Record<string, Entry<T, C>>>>({})
  const [loading, setLoading] = createStore<Partial<Record<string, boolean>>>({})
  const plain = (items: readonly T[]) => items.map((item) => unwrap(item))
  const lists = createOlderLists<T, C>({
    ...options,
    read: (id, cursor) => options.read(id, unwrap(cursor)),
    renew: (id, item) => options.renew(id, unwrap(item)),
    entries: {
      get: (id) => entries[id],
      set(id, entry) {
        // A cursor of its own: updating the list in place would otherwise move the newest page's too.
        const more = structuredClone(unwrap(entry.more))
        const next = { ...entry, more, items: plain(entry.items), spare: plain(entry.spare) }
        // Updated in place, so comments on screen and text being typed under them stay put.
        setEntries(reconcile({ ...unwrap(entries), [id]: next }, { key: "id" }))
      },
      delete: (id) => setEntries(id, undefined),
      keys: () => Object.keys(entries),
      clear: () => setEntries(reconcile({})),
    },
    loading: {
      has: (id) => !!loading[id],
      add: (id) => setLoading(id, true),
      delete: (id) => setLoading(id, undefined),
      clear: () => setLoading(reconcile({})),
    },
  })
  onCleanup(() => lists.stop())
  return {
    ...lists,
    /** A copy to restore in another panel. */
    save: (id: string) => structuredClone(unwrap(lists.saved(id))),
    reset: (restored: Record<string, Loaded<T, C> | undefined> = {}) =>
      batch(() => lists.reset(structuredClone(restored))),
  }
}
