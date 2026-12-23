/** @param {Item} item @param {Set<string>} unread */
function status(item, unread) {
  if (item.status === "waiting-permission" || item.status === "waiting-question") return "waiting"
  if (item.busy || item.status === "busy") return "running"
  // The host reports a failed run until the next one ends, so only an unread failure is news.
  if (unread.has(item.id)) return item.status === "error" ? "error" : "unread"
  // Last, as a server left running would otherwise hide what there is to read.
  if (item.background) return "running"
  return undefined
}

/** @param {Item} item @param {Set<string>} unread */
function statusRank(item, unread) {
  const kind = status(item, unread)
  return kind === "waiting" ? 0 : kind === "unread" || kind === "error" ? 1 : kind === "running" ? 2 : 3
}

/** Drafts, then pins, then the rest. `held` keeps the open session at the rank it had when it was opened.
 * @param {Item[]} items @param {Set<string>} unread @param {{id:string,rank:number}} [held] */
function byStatus(items, unread, held) {
  /** @param {Item} item */
  const rank = (item) => (held?.id === item.id ? held.rank : statusRank(item, unread))
  return [...items].sort(
    (a, b) =>
      Number(!!b.draft) - Number(!!a.draft) ||
      Number(!!b.pinned) - Number(!!a.pinned) ||
      rank(a) - rank(b) ||
      b.updated - a.updated,
  )
}

// Rune has no Intl.Collator. Compare runs of digits by value, ignoring case.
/** @param {string} a @param {string} b */
function compareNames(a, b) {
  const left = a.toLowerCase().match(/\d+|\D+/g) || []
  const right = b.toLowerCase().match(/\d+|\D+/g) || []
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order =
      /^\d/.test(left[i]) && /^\d/.test(right[i]) ? Number(left[i]) - Number(right[i]) : left[i].localeCompare(right[i])
    if (order) return order
  }
  return left.length - right.length
}

module.exports = { status, statusRank, byStatus, compareNames }
