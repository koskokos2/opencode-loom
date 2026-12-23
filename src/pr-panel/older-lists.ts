import { followNewest, type Loaded, type Page, readAgain } from "./older-pages"

type Item = { id: string; url: string; created: number; body: string }
/** The newest page as last read: its comments, and where older ones start if there are any. */
export type Newest<T, C> = { items: readonly T[]; cursor?: C }
export type Entry<T, C> = Loaded<T, C> & { read: number }
type Lists<V> = {
  get: (id: string) => V | undefined
  set: (id: string, value: V) => void
  delete: (id: string) => void
  keys: () => Iterable<string>
  clear: () => void
}
type Names = {
  has: (id: string) => boolean
  add: (id: string) => void
  delete: (id: string) => void
  clear: () => void
}

// Reads of a PR and of its older pages overlap, so each notes its place in the order they started.
let reads = 0
const startRead = () => ++reads
const startTimes = new WeakMap<object, number>()
/** Runs a read of a PR and notes when it started, for `startOf`. */
export async function timed<R extends object>(read: () => Promise<R>): Promise<R> {
  const at = startRead()
  const result = await read()
  startTimes.set(result, at)
  return result
}
/** When a `timed` read started. Any other result counts as just read. */
export const startOf = (result: object) => startTimes.get(result) ?? startRead()

// A cursor updated in place in a store may list its fields in another order.
const baseOf = (cursor: string | object | undefined) =>
  cursor === undefined
    ? ""
    : JSON.stringify(typeof cursor === "string" ? cursor : Object.entries(cursor).sort(([a], [b]) => (a < b ? -1 : 1)))

/**
 * Older comments loaded on request, by list: a review thread's id, or any one key for a PR's conversation. They're kept
 * joined to the newest page, and read again after an action or Refresh, since a PR's own reads don't include them.
 */
export function createOlderLists<T extends Item, C extends string | object>(options: {
  entries: Lists<Entry<T, C>>
  loading: Names
  newest: (id: string) => Newest<T, C> | undefined
  read: (id: string, cursor: C) => Promise<Page<T, C>>
  /** Whether the comment is being edited, so it has to stay when the newest page moves on without it. */
  editing: (id: string) => boolean
  /** Puts a later copy of a comment in the newest page on screen. */
  renew: (id: string, item: T) => void
  changed?: () => void
}) {
  const { changed, editing, entries, loading, newest, read, renew } = options
  const deleted = new Set<string>()
  // When the read started that each comment's shown copy came from, by the comment's id.
  const copies = new Map<string, number>()
  // Counts the times the loaded comments may have changed on GitHub; an entry's `read` is the count it was read at.
  let wanted = 0
  let epoch = 0
  const turns = new Map<string, Promise<void>>()
  // One at a time for each list, so two reads can't both add the same page.
  const inTurn = (id: string, task: (active: () => boolean) => Promise<void>) => {
    const at = epoch
    const active = () => at === epoch
    const run = async () => (active() ? task(active) : undefined)
    const previous = turns.get(id)
    const turn = previous ? previous.then(run) : run()
    const settled = turn
      .catch(() => undefined)
      .then(() => {
        if (turns.get(id) === settled) turns.delete(id)
      })
    turns.set(id, settled)
    return turn
  }
  /** Keeps the copy of each comment whose read started last, in one place: the newest page if that holds it. */
  const settle = (id: string, items: readonly T[], times: ReadonlyMap<string, number>) => {
    const recent = new Set(newest(id)?.items.map((item) => item.id))
    const { items: shown = [], spare = [] } = entries.get(id) ?? {}
    const held = new Map([...shown, ...spare].map((item) => [item.id, item]))
    return items.flatMap((item) => {
      const at = times.get(item.id)
      const later = at !== undefined && at > (copies.get(item.id) ?? 0)
      if (later) copies.set(item.id, at)
      if (recent.has(item.id)) {
        if (later) renew(id, item)
        return []
      }
      return [later ? item : (held.get(item.id) ?? item)]
    })
  }
  const put = (id: string, entry: Entry<T, C>, times?: ReadonlyMap<string, number>) => {
    const kept = (list: readonly T[]) =>
      (times ? settle(id, list, times) : list).filter((item) => !deleted.has(item.id))
    entries.set(id, { ...entry, items: kept(entry.items), spare: kept(entry.spare) })
    changed?.()
  }
  const drop = (id: string) => {
    entries.delete(id)
    changed?.()
  }

  /** Brings a list along when the newest page changes. Call it before the new page is shown. `started` is when its
   * read did. */
  const follow = (id: string, next: Newest<T, C> | undefined, started: number) => {
    const known = entries.get(id)
    const held = new Map(known && [...known.items, ...known.spare].map((item) => [item.id, item]))
    for (const item of next?.items ?? []) {
      const later = (copies.get(item.id) ?? 0) > started ? held.get(item.id) : undefined
      if (later) Object.assign(item, later)
      else copies.set(item.id, started)
    }
    if (next?.cursor === undefined) return known && drop(id)
    const last = newest(id)
    const before = { base: baseOf(last?.cursor), items: last?.items ?? [] }
    const now = new Set(next.items.map((item) => item.id))
    const starts = !known && before.items.some((item) => editing(item.id) && !now.has(item.id))
    if (!known && !starts) return
    const entry = known ?? { items: [], more: last?.cursor, base: before.base, spare: [], read: -1 }
    const moved = followNewest(entry, before, { base: baseOf(next.cursor), items: next.items })
    if (moved !== entry) put(id, { ...moved, read: entry.read })
  }

  /** Reads one older page, noting in `times` when the read of each comment started. */
  const page = async (id: string, cursor: C, times: Map<string, number>) => {
    const at = startRead()
    const result = await read(id, cursor)
    if (result.more !== undefined && baseOf(result.more) === baseOf(cursor))
      throw new Error("GitHub returned the same page.")
    for (const item of result.items) times.set(item.id, at)
    return { ...result, items: [...new Map(result.items.map((item) => [item.id, item])).values()] }
  }
  const adjoins = (id: string, base: string) => base === baseOf(newest(id)?.cursor)
  /** Reads back from the newest page until every one of `items` that still exists is there. */
  const again = async (id: string, items: readonly T[], from: C) => {
    const at = wanted
    const times = new Map<string, number>()
    const recent = new Set(newest(id)?.items.map((item) => item.id))
    const kept = items.filter((item) => !recent.has(item.id))
    const pages = await readAgain(kept, from, (cursor) => page(id, cursor, times))
    return { entry: { ...pages, base: baseOf(from), read: at }, times }
  }

  const refresh = async (id: string) => {
    // Without a list there is nothing to check, and a page asked for now needn't wait.
    if (!entries.get(id) && !turns.has(id)) return
    return inTurn(id, async (active) => {
      const entry = entries.get(id)
      const from = newest(id)?.cursor
      if (!entry || from === undefined) return
      const base = baseOf(from)
      if (entry.base === base && entry.read === wanted) return
      if (entry.items.length === 0) return entry.base === base ? changed?.() : drop(id)
      const checked = await again(id, entry.items, from)
      // A newer page is on screen by now, and its own refresh follows.
      if (!active() || !entries.get(id) || !adjoins(id, base)) return
      put(id, checked.entry, checked.times)
    })
  }

  /** Shows the next older page. Rejects if it couldn't be read. */
  const loadMore = async (id: string) => {
    if (loading.has(id)) return
    const at = epoch
    loading.add(id)
    try {
      await inTurn(id, async (active) => {
        const entry = entries.get(id)
        if (entry?.spare.length) return put(id, { ...entry, items: [...entry.spare, ...entry.items], spare: [] })
        const start = newest(id)?.cursor
        const cursor = entry ? entry.more : start
        if (cursor === undefined) return
        const first = { base: baseOf(start), read: wanted, items: [] }
        const times = new Map<string, number>()
        const older = await page(id, cursor, times)
        if (!active()) return
        const added = settle(id, older.items, times)
        const joined = () => {
          const now = entries.get(id) ?? first
          const known = new Set(now.items.map((item) => item.id))
          const items = [...added.filter((item) => !known.has(item.id)), ...now.items]
          return { base: now.base, read: now.read, items, more: older.more, spare: [] }
        }
        // The newest page moved on meanwhile, so comments may be missing or deleted between the two.
        const from = newest(id)?.cursor
        if (from !== undefined && !adjoins(id, joined().base)) {
          const checked = await again(id, joined().items, from).catch(() => undefined)
          if (checked && active() && adjoins(id, checked.entry.base)) return put(id, checked.entry, checked.times)
        }
        if (active() && newest(id)?.cursor !== undefined) put(id, joined())
      })
    } finally {
      if (at === epoch) loading.delete(id)
    }
  }

  return {
    entry: (id: string) => entries.get(id),
    ids: () => [...entries.keys()],
    follow,
    loadMore,
    isLoading: (id: string) => loading.has(id),
    /** Reads the loaded comments again where needed. If that fails they stay, and the next call tries again. */
    refresh: (id: string) => refresh(id).catch(() => undefined),
    /** Something may have changed on GitHub, so the next refresh reads everything loaded again. */
    expire: () => void wanted++,
    /** Applies a saved edit, or a deletion when there is no `body`. */
    patch(id: string, body?: string) {
      if (body === undefined) deleted.add(id)
      copies.set(id, startRead())
      for (const list of [...entries.keys()]) {
        const entry = entries.get(list)
        if (!entry || ![...entry.items, ...entry.spare].some((item) => item.id === id)) continue
        const change = (items: readonly T[]) =>
          items.map((item) => (item.id === id && body !== undefined ? { ...item, body } : item))
        put(list, { ...entry, items: change(entry.items), spare: change(entry.spare) })
      }
    },
    /** What another panel needs to restore a list. */
    saved(id: string): Loaded<T, C> | undefined {
      const entry = entries.get(id)
      if (!entry) return
      const { read: at, ...rest } = entry
      return at === wanted ? rest : { ...rest, base: "" }
    },
    /** Ends what is still being read, for a panel that goes away. */
    stop: () => void epoch++,
    /** Forgets every list, and what is still being read for them. */
    reset(restored: Record<string, Loaded<T, C> | undefined> = {}) {
      epoch++
      turns.clear()
      loading.clear()
      entries.clear()
      copies.clear()
      for (const [id, loaded] of Object.entries(restored)) if (loaded) put(id, { ...loaded, read: wanted })
    },
  }
}
