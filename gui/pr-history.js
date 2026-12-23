const { busyButtons } = require("./busy-buttons")

/** @typedef {NonNullable<RpcResults["githubPullRequest"]["pr"]>} Detail */
/** @typedef {{loading:boolean,error:string}} RequestState */

/** Newer pages win when a cursor overlaps a previously loaded comment.
 * @template {{id:string}} T @param {T[]} earlier @param {T[]} recent */
function merge(earlier, recent) {
  return Array.from(new Map([...earlier, ...recent].map((item) => [item.id, item])).values())
}

/** A refresh keeps older pages only while GitHub reports the same boundary.
 * Each thread has a separate request, so replies may arrive in either order.
 * @param {Rpc} rpc @param {()=>boolean} current @param {(pr:Detail)=>void} publish @param {()=>void} [redraw] */
function historyPages(rpc, current, publish, redraw) {
  /** @type {Detail} */
  let pr
  /** @type {Detail|undefined} */
  let source
  /** @type {Map<string,RequestState>} */
  const requests = new Map()
  /** @param {Detail} next */
  function refresh(next) {
    if (!source || source.id !== next.id || source.viewer !== next.viewer) {
      requests.clear()
      source = pr = next
      return pr
    }
    const previous = source
    source = next
    const same =
      !!next.conversationMore &&
      next.conversationMore.comments === previous.conversationMore?.comments &&
      next.conversationMore.reviews === previous.conversationMore?.reviews
    const kept = new Set(same ? [""] : [])
    const old = new Map(pr.threads.map((t) => [t.id, t]))
    const boundaries = new Map(previous.threads.map((t) => [t.id, t]))
    const threads = next.threads.map((t) => {
      const prior = old.get(t.id)
      const before = boundaries.get(t.id)
      if (
        !prior ||
        !t.earlier ||
        before?.earlier?.cursor !== t.earlier.cursor ||
        before.earlier.count !== t.earlier.count
      )
        return t
      kept.add(t.id)
      const tail = new Set([...t.comments, ...before.comments].map((c) => c.id))
      const middle = prior.comments.filter((c) => !tail.has(c.id))
      return { ...t, earlier: prior.earlier, comments: [...t.comments.slice(0, 1), ...middle, ...t.comments.slice(1)] }
    })
    for (const id of requests.keys()) if (!kept.has(id)) requests.delete(id)
    const latest = new Set(previous.conversation.map((c) => c.id))
    pr = {
      ...next,
      threads,
      conversationMore: same ? pr.conversationMore : next.conversationMore,
      conversation: same
        ? merge(
            pr.conversation.filter((c) => !latest.has(c.id)),
            next.conversation,
          ).sort((a, b) => a.created - b.created)
        : next.conversation,
    }
    return pr
  }
  /** @param {string} [id] */
  async function older(id = "") {
    if (!current() || requests.get(id)?.loading) return
    const thread = pr.threads.find((t) => t.id === id)
    const cursor = thread?.earlier?.cursor
    const cursors = pr.conversationMore
    if (id ? !cursor : !cursors) return
    const state = { loading: true, error: "" }
    requests.set(id, state)
    publish(pr)
    const active = () => current() && requests.get(id) === state
    try {
      if (id && cursor) {
        const result = await rpc("githubEarlierThreadComments", { threadId: id, cursor })
        if (!active()) return
        if (result.status !== "ok") throw new Error(result.message || "Could not load earlier replies.")
        if (result.cursor === cursor) throw new Error("GitHub returned the same page.")
        pr = {
          ...pr,
          threads: pr.threads.map((t) => {
            if (t.id !== id || !t.earlier) return t
            const known = new Set(t.comments.map((c) => c.id))
            const added = merge([], result.comments).filter((c) => !known.has(c.id))
            const count = t.earlier.count - added.length
            return {
              ...t,
              earlier: result.cursor && count > 0 ? { cursor: result.cursor, count } : undefined,
              comments: [...t.comments.slice(0, 1), ...added, ...t.comments.slice(1)],
            }
          }),
        }
      } else if (cursors) {
        const result = await rpc("githubOlderConversation", { repo: pr.repo, number: pr.number, cursors })
        if (!active()) return
        if (result.status !== "ok") throw new Error(result.message || "Could not load older comments.")
        if (result.more && result.more.comments === cursors.comments && result.more.reviews === cursors.reviews)
          throw new Error("GitHub returned the same page.")
        pr = {
          ...pr,
          conversation: merge(result.conversation || [], pr.conversation).sort((a, b) => a.created - b.created),
          conversationMore: result.more,
        }
      }
    } catch (error) {
      state.error = error instanceof Error ? error.message : "Could not load this page."
    } finally {
      state.loading = false
      if (active()) publish(pr)
    }
  }
  function clear() {
    source = undefined
    requests.clear()
  }
  return { refresh, older, requests, clear, buttons: busyButtons(redraw) }
}
module.exports = { historyPages }
