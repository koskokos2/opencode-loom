type Dated = { id: string; url: string; created: number }
/** Comments older than the ones a PR is read with, oldest first; `more` is where still older ones start. */
export type Page<T, C> = { items: T[]; more?: C }
/** `spare` holds comments read past the ones asked for, which the next "Load older" shows without a request. */
export type Loaded<T, C> = Page<T, C> & { base: string; spare: T[] }

// GitHub pages a PR's comments and its review summaries separately, and either may be the only one with more.
const kindOf = (item: Dated) => (item.url.includes("#pullrequestreview-") ? "review" : "comment")
const hasMore = (cursor: string | object, kind: "review" | "comment") =>
  typeof cursor === "string" || (kind === "review" ? "reviews" in cursor : "comments" in cursor)
const starts = (items: readonly Dated[]) => {
  const found = new Map<string, number>()
  for (const item of items) found.set(kindOf(item), Math.min(item.created, found.get(kindOf(item)) ?? Infinity))
  return found
}

/**
 * The older comments after the newest page moved from `before` to `after`: the ones it no longer holds join them. `base`
 * says which newest page the older ones adjoin. It stays as it was while comments may be missing between the two, or
 * one that left may have been deleted; reading them again settles both.
 */
export function followNewest<T extends Dated, C>(
  loaded: Loaded<T, C>,
  before: { base: string; items: readonly T[] },
  after: { base: string; items: readonly T[] },
): Loaded<T, C> {
  if (loaded.base === after.base) return loaded
  const known = new Set(loaded.items.map((item) => item.id))
  const now = new Set(after.items.map((item) => item.id))
  const left = before.items.filter((item) => !now.has(item.id))
  const items = [...loaded.items, ...left.filter((item) => !known.has(item.id))].filter((item) => !now.has(item.id))
  const start = starts(after.items)
  const shared = new Set(before.items.filter((item) => now.has(item.id)).map(kindOf))
  const adjoins =
    loaded.base === before.base &&
    [...before.items, ...after.items].every((item) => shared.has(kindOf(item))) &&
    left.every((item) => item.created < (start.get(kindOf(item)) ?? -Infinity))
  return { ...loaded, items, base: adjoins ? after.base : loaded.base }
}

/** Reads pages back from `from` until they hold every comment of `kept` that still exists. */
export async function readAgain<T extends Dated, C extends string | object>(
  kept: readonly T[],
  from: C,
  read: (cursor: C) => Promise<Page<T, C>>,
): Promise<Page<T, C> & { spare: T[] }> {
  let items: T[] = []
  let more: C | undefined = from
  const complete = (cursor: C) => {
    const found = new Set(items.map((item) => item.id))
    const start = starts(items).get("comment") ?? Infinity
    return kept.every((item) => {
      const kind = kindOf(item)
      if (found.has(item.id) || !hasMore(cursor, kind)) return true
      // Comments page back in time, so one missing before an older one was deleted. A review is dated by when it was
      // submitted but may be listed by when it was started, so it can be on any page still to come.
      return kind === "comment" && start < item.created
    })
  }
  while (more !== undefined && !complete(more)) {
    const page: Page<T, C> = await read(more)
    if (JSON.stringify(page.more) === JSON.stringify(more)) throw new Error("GitHub returned the same page.")
    items = [...page.items, ...items]
    more = page.more
  }
  const known = new Set(kept.map((item) => item.id))
  const start = starts(kept)
  const first = Math.min(...start.values())
  const extra = (item: T) => !known.has(item.id) && item.created < (start.get(kindOf(item)) ?? first)
  return { items: items.filter((item) => !extra(item)), spare: items.filter(extra), more }
}
