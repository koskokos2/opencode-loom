import { batch, onCleanup } from "solid-js"
import { createStore, reconcile, unwrap } from "solid-js/store"
import { followNewest, type Loaded, type Page, readAgain } from "../older-pages"

type Item = { id: string; url: string; created: number; body: string }
/** The newest page as last read: its comments, and where older ones start if there are any. */
export type Newest<T, C> = { items: readonly T[]; cursor?: C }
type Entry<T, C> = Loaded<T, C> & { read: number }

const baseOf = (cursor: string | object | undefined) => (cursor === undefined ? "" : JSON.stringify(cursor))

/**
 * Older comments loaded on request, by list: a review thread's id, or any one key for a PR's conversation. They're kept
 * joined to the newest page, and read again after an action or Refresh, since a PR's own reads don't include them.
 */
export function createOlderShelf<T extends Item, C extends string | object>(options: {
  newest: (id: string) => Newest<T, C> | undefined
  read: (id: string, cursor: C) => Promise<Page<T, C>>
  changed?: () => void
}) {
  const { changed, newest, read } = options
  const [entries, setEntries] = createStore<Partial<Record<string, Entry<T, C>>>>({})
  const [loading, setLoading] = createStore<Partial<Record<string, boolean>>>({})
  const deleted = new Set<string>()
  // Counts the times the loaded comments may have changed on GitHub; an entry's `read` is the count it was read at.
  let wanted = 0
  let epoch = 0
  let disposed = false
  onCleanup(() => {
    disposed = true
    epoch++
  })
  const turns = new Map<string, Promise<void>>()
  // One at a time for each list, so two reads can't both add the same page.
  const inTurn = (id: string, task: (active: () => boolean) => Promise<void>) => {
    const at = epoch
    const active = () => at === epoch && !disposed
    const turn = (turns.get(id) ?? Promise.resolve()).then(() => (active() ? task(active) : undefined))
    turns.set(
      id,
      turn.catch(() => undefined),
    )
    return turn
  }
  const put = (id: string, entry: Entry<T, C>) => {
    const kept = (list: readonly T[]) => list.filter((item) => !deleted.has(item.id)).map((item) => unwrap(item))
    const next = { ...entry, more: unwrap(entry.more), items: kept(entry.items), spare: kept(entry.spare) }
    // Updated in place, so comments on screen and text being typed under them stay put.
    setEntries(reconcile({ ...unwrap(entries), [id]: next }, { key: "id" }))
    changed?.()
  }

  /** Brings a list along when the newest page changes. Call it before the new page is shown. */
  const follow = (id: string, next: Newest<T, C> | undefined) => {
    const entry = entries[id]
    if (!entry) return
    if (next?.cursor === undefined) {
      setEntries(id, undefined)
      changed?.()
      return
    }
    const before = newest(id)
    const moved = followNewest(
      entry,
      { base: baseOf(before?.cursor), items: before?.items ?? [] },
      { base: baseOf(next.cursor), items: next.items },
    )
    if (moved !== entry) put(id, { ...moved, read: entry.read })
  }

  const refresh = (id: string) =>
    inTurn(id, async (active) => {
      const entry = entries[id]
      const from = newest(id)?.cursor
      if (!entry || from === undefined) return
      const base = baseOf(from)
      if (entry.base === base && entry.read === wanted) return
      if (entry.items.length === 0) {
        if (entry.base !== base) setEntries(id, undefined)
        return changed?.()
      }
      const at = wanted
      const pages = await readAgain([...entry.items], from, (cursor) => read(id, cursor))
      // A newer page is on screen by now, and its own refresh follows.
      if (!active() || !entries[id] || baseOf(newest(id)?.cursor) !== base) return
      put(id, { ...pages, base, read: at })
    })

  /** Shows the next older page. Rejects if it couldn't be read. */
  const loadMore = async (id: string) => {
    if (loading[id]) return
    const at = epoch
    setLoading(id, true)
    try {
      await inTurn(id, async (active) => {
        const entry = entries[id]
        if (entry?.spare.length) return put(id, { ...entry, items: [...entry.spare, ...entry.items], spare: [] })
        const start = newest(id)?.cursor
        const cursor = entry ? entry.more : start
        const base = entry?.base ?? baseOf(start)
        if (cursor === undefined) return
        const readAt = wanted
        const page = await read(id, unwrap(cursor))
        if (!active() || newest(id)?.cursor === undefined) return
        const now = entries[id]
        const known = new Set(now?.items.map((item) => item.id))
        put(id, {
          base: now?.base ?? base,
          read: now?.read ?? readAt,
          items: [...page.items.filter((item) => !known.has(item.id)), ...(now?.items ?? [])],
          more: page.more,
          spare: [],
        })
      })
      // The newest page may have moved on during the first read, which had nothing yet to bring along.
      if (at === epoch) await refresh(id).catch(() => undefined)
    } finally {
      if (at === epoch) setLoading(id, undefined)
    }
  }

  return {
    entry: (id: string) => entries[id],
    ids: () => Object.keys(entries),
    follow,
    loadMore,
    isLoading: (id: string) => !!loading[id],
    /** Reads the loaded comments again where needed. If that fails they stay, and the next call tries again. */
    refresh: (id: string) => refresh(id).catch(() => undefined),
    /** Something may have changed on GitHub, so the next refresh reads everything loaded again. */
    expire: () => void wanted++,
    /** Applies a saved edit, or a deletion when there is no `body`. */
    patch(id: string, body?: string) {
      if (body === undefined) deleted.add(id)
      for (const [list, entry] of Object.entries(entries)) {
        if (![...(entry?.items ?? []), ...(entry?.spare ?? [])].some((item) => item.id === id) || !entry) continue
        const change = (items: readonly T[]) =>
          items.map((item) => (item.id === id && body !== undefined ? { ...item, body } : item))
        put(list, { ...entry, items: change(entry.items), spare: change(entry.spare) })
      }
    },
    /** A copy to restore in another panel. */
    save(id: string): Loaded<T, C> | undefined {
      const entry = entries[id]
      if (!entry) return
      const { read: at, ...rest } = structuredClone(unwrap(entry))
      return at === wanted ? rest : { ...rest, base: "" }
    },
    reset(restored: Record<string, Loaded<T, C> | undefined> = {}) {
      epoch++
      turns.clear()
      batch(() => {
        setLoading(reconcile({}))
        setEntries(reconcile({}))
        for (const [id, loaded] of Object.entries(restored))
          if (loaded) put(id, { ...structuredClone(loaded), read: wanted })
      })
    },
  }
}
