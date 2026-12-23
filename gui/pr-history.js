const { busyButtons } = require("./busy-buttons")
const { createOlderLists, startOf } = require("./generated/older-lists")

/** @typedef {NonNullable<RpcResults["githubPullRequest"]["pr"]>} Detail */
/** @typedef {Detail["conversation"][number]} Comment */
/** @typedef {Detail["threads"][number]} Thread */
/** @typedef {{loading:boolean,error:string}} RequestState */

/** @template {{id:string}} T @param {T[]} list @param {Set<string>} ids */
const without = (list, ids) => list.filter((item) => !ids.has(item.id))
/** @param {{id:string}[]} list */
const idsOf = (list) => new Set(list.map((item) => item.id))
/** @param {Detail} pr */
const textsOf = (pr) =>
  new Map([...pr.conversation, ...pr.threads.flatMap((t) => t.comments)].map((c) => [c.id, c.body]))

/** The pages of older comments loaded on request. A refresh keeps them, and reads them again only when comments may be
 * missing or deleted in between. The conversation goes by the id "", a thread's replies by the thread's.
 * @param {Rpc} rpc @param {()=>boolean} current @param {(pr:Detail)=>void} publish @param {()=>void} [redraw]
 * @param {()=>string} [editing] The inline editor's key, which ends in the comment's id. */
function historyPages(rpc, current, publish, redraw, editing = () => "") {
  /** The PR with the older comments, as shown. @type {Detail} */
  let pr
  /** The PR as last read. @type {Detail|undefined} */
  let source
  /** The text of each comment, as last put on screen. @type {Map<string,string>} */
  let composed = new Map()
  let changes = 0
  /** @type {Map<string,RequestState>} */
  const requests = new Map()
  const changed = () => void changes++
  /** @template {{id:string,body:string}} T @param {T[]|undefined} list @param {T} item */
  function replace(list, item) {
    const shown = list?.find((c) => c.id === item.id)
    if (!shown) return
    Object.assign(shown, item)
    composed.set(item.id, item.body)
  }
  const isEdited = (/** @type {string} */ id) => editing() === id || editing().endsWith(":" + id)
  /** @param {{status:string,message?:string}} result @param {string} message */
  const check = (result, message) => {
    if (result.status !== "ok") throw new Error(result.message || message)
  }
  /** @type {ReturnType<typeof createOlderLists<Comment,NonNullable<Detail["conversationMore"]>>>} */
  const conversation = createOlderLists({
    entries: new Map(),
    loading: new Set(),
    editing: isEdited,
    changed,
    newest: () => source && { items: source.conversation, cursor: source.conversationMore },
    renew: (_, item) => replace(source?.conversation, item),
    async read(_, cursors) {
      const result = await rpc("githubOlderConversation", { repo: pr.repo, number: pr.number, cursors })
      check(result, "Could not load older comments.")
      return { items: result.conversation || [], more: result.more }
    },
  })
  // A thread's first comment always shows, so only the ones after it page.
  const repliesOf = (/** @type {Thread|undefined} */ t) =>
    t && { items: t.comments.slice(1), cursor: t.earlier?.cursor }
  /** @type {ReturnType<typeof createOlderLists<Thread["comments"][number],string>>} */
  const threads = createOlderLists({
    entries: new Map(),
    loading: new Set(),
    editing: isEdited,
    changed,
    newest: (id) => repliesOf(source?.threads.find((t) => t.id === id)),
    renew: (id, item) => replace(source?.threads.find((t) => t.id === id)?.comments, item),
    async read(threadId, cursor) {
      const result = await rpc("githubEarlierThreadComments", { threadId, cursor })
      check(result, "Could not load earlier replies.")
      return { items: result.comments, more: result.cursor }
    },
  })
  /** @param {Thread} t @param {Set<string>} newest */
  function withReplies(t, newest) {
    const list = threads.entry(t.id)
    const earlier = source?.threads.find((s) => s.id === t.id)?.earlier
    if (!list || !earlier) return t
    const first = t.comments.slice(0, 1)
    const recent = t.comments.slice(1).filter((c) => newest.has(c.id))
    const items = without(list.items, idsOf([...first, ...recent]))
    // The thread's first comment always shows, so a further page can hold nothing but that one.
    const count = Math.max(list.spare.length, earlier.count - items.length)
    const left = count > 0 && (list.more !== undefined || list.spare.length > 0)
    return {
      ...t,
      earlier: left ? { cursor: earlier.cursor, count } : undefined,
      comments: [...first, ...items, ...recent],
    }
  }
  /** Joins the loaded comments to `from`, which is the PR as read or as shown. @param {Detail} from */
  function compose(from) {
    const newest = idsOf([...(source?.conversation ?? []), ...(source?.threads.flatMap((t) => t.comments) ?? [])])
    const list = conversation.entry("")
    const recent = from.conversation.filter((c) => newest.has(c.id))
    pr = {
      ...from,
      threads: from.threads.map((t) => withReplies(t, newest)),
      conversationMore: list && !list.spare.length ? list.more : source?.conversationMore,
      conversation: list
        ? [...without(list.items, idsOf(recent)), ...recent].sort((a, b) => a.created - b.created)
        : from.conversation,
    }
    composed = textsOf(pr)
    return pr
  }
  // A saved edit or deletion changes the PR on screen first.
  function takeChanges() {
    const shown = textsOf(pr)
    for (const [id, text] of composed) {
      const now = shown.get(id)
      if (now === text) continue
      conversation.patch(id, now)
      threads.patch(id, now)
    }
    composed = shown
  }
  function show() {
    takeChanges()
    publish(compose(pr))
  }
  async function catchUp() {
    /** @param {typeof conversation|typeof threads} lists @param {string} id */
    const recheck = async (lists, id) => {
      const before = changes
      await lists.refresh(id)
      if (changes !== before && source && current()) show()
    }
    await recheck(conversation, "")
    for (const id of threads.ids()) await recheck(threads, id)
  }
  /** @param {Detail} next @param {number} [started] When its read did, by `startOf`. */
  function refresh(next, started = startOf(next)) {
    if (!source || source.id !== next.id || source.viewer !== next.viewer) {
      clear()
      pr = next
      composed = textsOf(next)
    }
    takeChanges()
    conversation.follow("", { items: next.conversation, cursor: next.conversationMore }, started)
    const byId = new Map(next.threads.map((t) => [t.id, t]))
    for (const id of new Set([...threads.ids(), ...(source?.threads.map((t) => t.id) ?? []), ...byId.keys()]))
      threads.follow(id, repliesOf(byId.get(id)), started)
    source = next
    compose(next)
    void catchUp()
    return pr
  }
  /** @param {string} [id] */
  async function older(id = "") {
    if (!current() || requests.get(id)?.loading) return
    if (id ? !pr.threads.find((t) => t.id === id)?.earlier : !pr.conversationMore) return
    const state = { loading: true, error: "" }
    requests.set(id, state)
    publish(pr)
    try {
      await (id ? threads : conversation).loadMore(id)
    } catch (error) {
      state.error = error instanceof Error ? error.message : "Could not load this page."
    } finally {
      state.loading = false
      if (current() && requests.get(id) === state) show()
    }
  }
  function clear() {
    source = undefined
    requests.clear()
    conversation.reset()
    threads.reset()
  }
  /** Something may have changed on GitHub, so the next refresh reads the loaded pages again. */
  function expire() {
    conversation.expire()
    threads.expire()
  }
  return { refresh, older, requests, expire, clear, buttons: busyButtons(redraw) }
}
module.exports = { historyPages }
