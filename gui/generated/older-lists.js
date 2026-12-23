var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};

// src/pr-panel/older-lists.ts
var exports_older_lists = {};
__export(exports_older_lists, {
  createOlderLists: () => createOlderLists,
  startOf: () => startOf,
  timed: () => timed
});
module.exports = __toCommonJS(exports_older_lists);

// src/pr-panel/older-pages.ts
var kindOf = (item) => item.url.includes("#pullrequestreview-") ? "review" : "comment";
var hasMore = (cursor, kind) => typeof cursor === "string" || (kind === "review" ? "reviews" in cursor : ("comments" in cursor));
var starts = (items) => {
  const found = new Map;
  for (const item of items)
    found.set(kindOf(item), Math.min(item.created, found.get(kindOf(item)) ?? Infinity));
  return found;
};
function followNewest(loaded, before, after) {
  if (loaded.base === after.base)
    return loaded;
  const known = new Set(loaded.items.map((item) => item.id));
  const now = new Set(after.items.map((item) => item.id));
  const left = before.items.filter((item) => !now.has(item.id));
  const items = [...loaded.items, ...left.filter((item) => !known.has(item.id))].filter((item) => !now.has(item.id));
  const start = starts(after.items);
  const shared = new Set(before.items.filter((item) => now.has(item.id)).map(kindOf));
  const adjoins = loaded.base === before.base && [...before.items, ...after.items].every((item) => shared.has(kindOf(item))) && left.every((item) => item.created < (start.get(kindOf(item)) ?? -Infinity));
  return { ...loaded, items, base: adjoins ? after.base : loaded.base };
}
async function readAgain(kept, from, read) {
  let items = [];
  let more = from;
  const complete = (cursor) => {
    const found = new Set(items.map((item) => item.id));
    const start = starts(items).get("comment") ?? Infinity;
    return kept.every((item) => {
      const kind = kindOf(item);
      if (found.has(item.id) || !hasMore(cursor, kind))
        return true;
      return kind === "comment" && start < item.created;
    });
  };
  while (more !== undefined && !complete(more)) {
    const page = await read(more);
    if (JSON.stringify(page.more) === JSON.stringify(more))
      throw new Error("GitHub returned the same page.");
    items = [...page.items, ...items];
    more = page.more;
  }
  const known = new Set(kept.map((item) => item.id));
  const start = starts(kept);
  const first = Math.min(...start.values());
  const extra = (item) => !known.has(item.id) && item.created < (start.get(kindOf(item)) ?? first);
  return { items: items.filter((item) => !extra(item)), spare: items.filter(extra), more };
}

// src/pr-panel/older-lists.ts
var reads = 0;
var startRead = () => ++reads;
var startTimes = new WeakMap;
async function timed(read) {
  const at = startRead();
  const result = await read();
  startTimes.set(result, at);
  return result;
}
var startOf = (result) => startTimes.get(result) ?? startRead();
var baseOf = (cursor) => cursor === undefined ? "" : JSON.stringify(typeof cursor === "string" ? cursor : Object.entries(cursor).sort(([a], [b]) => a < b ? -1 : 1));
function createOlderLists(options) {
  const { changed, editing, entries, loading, newest, read, renew } = options;
  const deleted = new Set;
  const copies = new Map;
  let wanted = 0;
  let epoch = 0;
  const turns = new Map;
  const inTurn = (id, task) => {
    const at = epoch;
    const active = () => at === epoch;
    const run = async () => active() ? task(active) : undefined;
    const previous = turns.get(id);
    const turn = previous ? previous.then(run) : run();
    const settled = turn.catch(() => {
      return;
    }).then(() => {
      if (turns.get(id) === settled)
        turns.delete(id);
    });
    turns.set(id, settled);
    return turn;
  };
  const settle = (id, items, times) => {
    const recent = new Set(newest(id)?.items.map((item) => item.id));
    const { items: shown = [], spare = [] } = entries.get(id) ?? {};
    const held = new Map([...shown, ...spare].map((item) => [item.id, item]));
    return items.flatMap((item) => {
      const at = times.get(item.id);
      const later = at !== undefined && at > (copies.get(item.id) ?? 0);
      if (later)
        copies.set(item.id, at);
      if (recent.has(item.id)) {
        if (later)
          renew(id, item);
        return [];
      }
      return [later ? item : held.get(item.id) ?? item];
    });
  };
  const put = (id, entry, times) => {
    const kept = (list) => (times ? settle(id, list, times) : list).filter((item) => !deleted.has(item.id));
    entries.set(id, { ...entry, items: kept(entry.items), spare: kept(entry.spare) });
    changed?.();
  };
  const drop = (id) => {
    entries.delete(id);
    changed?.();
  };
  const follow = (id, next, started) => {
    const known = entries.get(id);
    const held = new Map(known && [...known.items, ...known.spare].map((item) => [item.id, item]));
    for (const item of next?.items ?? []) {
      const later = (copies.get(item.id) ?? 0) > started ? held.get(item.id) : undefined;
      if (later)
        Object.assign(item, later);
      else
        copies.set(item.id, started);
    }
    if (next?.cursor === undefined)
      return known && drop(id);
    const last = newest(id);
    const before = { base: baseOf(last?.cursor), items: last?.items ?? [] };
    const now = new Set(next.items.map((item) => item.id));
    const starts = !known && before.items.some((item) => editing(item.id) && !now.has(item.id));
    if (!known && !starts)
      return;
    const entry = known ?? { items: [], more: last?.cursor, base: before.base, spare: [], read: -1 };
    const moved = followNewest(entry, before, { base: baseOf(next.cursor), items: next.items });
    if (moved !== entry)
      put(id, { ...moved, read: entry.read });
  };
  const page = async (id, cursor, times) => {
    const at = startRead();
    const result = await read(id, cursor);
    if (result.more !== undefined && baseOf(result.more) === baseOf(cursor))
      throw new Error("GitHub returned the same page.");
    for (const item of result.items)
      times.set(item.id, at);
    return { ...result, items: [...new Map(result.items.map((item) => [item.id, item])).values()] };
  };
  const adjoins = (id, base) => base === baseOf(newest(id)?.cursor);
  const again = async (id, items, from) => {
    const at = wanted;
    const times = new Map;
    const recent = new Set(newest(id)?.items.map((item) => item.id));
    const kept = items.filter((item) => !recent.has(item.id));
    const pages = await readAgain(kept, from, (cursor) => page(id, cursor, times));
    return { entry: { ...pages, base: baseOf(from), read: at }, times };
  };
  const refresh = async (id) => {
    if (!entries.get(id) && !turns.has(id))
      return;
    return inTurn(id, async (active) => {
      const entry = entries.get(id);
      const from = newest(id)?.cursor;
      if (!entry || from === undefined)
        return;
      const base = baseOf(from);
      if (entry.base === base && entry.read === wanted)
        return;
      if (entry.items.length === 0)
        return entry.base === base ? changed?.() : drop(id);
      const checked = await again(id, entry.items, from);
      if (!active() || !entries.get(id) || !adjoins(id, base))
        return;
      put(id, checked.entry, checked.times);
    });
  };
  const loadMore = async (id) => {
    if (loading.has(id))
      return;
    const at = epoch;
    loading.add(id);
    try {
      await inTurn(id, async (active) => {
        const entry = entries.get(id);
        if (entry?.spare.length)
          return put(id, { ...entry, items: [...entry.spare, ...entry.items], spare: [] });
        const start = newest(id)?.cursor;
        const cursor = entry ? entry.more : start;
        if (cursor === undefined)
          return;
        const first = { base: baseOf(start), read: wanted, items: [] };
        const times = new Map;
        const older = await page(id, cursor, times);
        if (!active())
          return;
        const added = settle(id, older.items, times);
        const joined = () => {
          const now = entries.get(id) ?? first;
          const known = new Set(now.items.map((item) => item.id));
          const items = [...added.filter((item) => !known.has(item.id)), ...now.items];
          return { base: now.base, read: now.read, items, more: older.more, spare: [] };
        };
        const from = newest(id)?.cursor;
        if (from !== undefined && !adjoins(id, joined().base)) {
          const checked = await again(id, joined().items, from).catch(() => {
            return;
          });
          if (checked && active() && adjoins(id, checked.entry.base))
            return put(id, checked.entry, checked.times);
        }
        if (active() && newest(id)?.cursor !== undefined)
          put(id, joined());
      });
    } finally {
      if (at === epoch)
        loading.delete(id);
    }
  };
  return {
    entry: (id) => entries.get(id),
    ids: () => [...entries.keys()],
    follow,
    loadMore,
    isLoading: (id) => loading.has(id),
    refresh: (id) => refresh(id).catch(() => {
      return;
    }),
    expire: () => void wanted++,
    patch(id, body) {
      if (body === undefined)
        deleted.add(id);
      copies.set(id, startRead());
      for (const list of [...entries.keys()]) {
        const entry = entries.get(list);
        if (!entry || ![...entry.items, ...entry.spare].some((item) => item.id === id))
          continue;
        const change = (items) => items.map((item) => item.id === id && body !== undefined ? { ...item, body } : item);
        put(list, { ...entry, items: change(entry.items), spare: change(entry.spare) });
      }
    },
    saved(id) {
      const entry = entries.get(id);
      if (!entry)
        return;
      const { read: at, ...rest } = entry;
      return at === wanted ? rest : { ...rest, base: "" };
    },
    stop: () => void epoch++,
    reset(restored = {}) {
      epoch++;
      turns.clear();
      loading.clear();
      entries.clear();
      copies.clear();
      for (const [id, loaded] of Object.entries(restored))
        if (loaded)
          put(id, { ...loaded, read: wanted });
    }
  };
}
