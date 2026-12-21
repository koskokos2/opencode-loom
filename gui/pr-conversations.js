const { savedValue } = require("./stores")
const { prKey } = require("./generated/pr-queue")
const { warningKind } = require("./generated/bot-comments")

/** @typedef {NonNullable<RpcResults["githubPullRequest"]["pr"]>} Detail */
/** @typedef {{key:string,read:{id:string,at:number}[]}} Read */
/** @template {{key:string}} T @param {T[]} list @param {string} key */
function match(list, key) {
  return list.filter((item) => item.key.toLowerCase() === key).at(-1)
}
/** @template {{key:string}} T @param {StoreValue<{list:T[]}>} store @param {T} row @param {boolean} [remove] */
function replace(store, row, remove = false) {
  const list = store.Get().list
  const last = match(list, row.key)
  if (remove ? !last : JSON.stringify(last) === JSON.stringify(row)) return
  const next = list.filter((item) => item.key.toLowerCase() !== row.key)
  if (!remove) next.push(row)
  store.Set({ list: next.slice(-100) })
}
/** @param {WindowContext} ctx @param {()=>void} invalidate */
function conversations(ctx, invalidate) {
  const { Store, System } = ctx.services
  const read = savedValue(Store, "convoRead", { list: /** @type {Read[]} */ ([]) })
  const threads = savedValue(Store, "prSeen", { list: /** @type {{key:string,at:number,own:string[]}[]} */ ([]) })
  /** @param {Detail} pr */
  function watched(pr) {
    return pr.threads.flatMap((t) => (t.resolved ? [] : t.comments))
  }
  /** @param {Detail} pr */
  function fresh(pr) {
    const last = match(threads.Get().list, prKey(pr))
    const known = new Set(last?.own)
    return new Set(
      watched(pr)
        .filter((c) => last && c.created > last.at && !known.has(c.url) && c.author !== pr.viewer)
        .map((c) => c.url),
    )
  }
  /** @param {Detail} pr @param {string[]} [urls] */
  function markSeen(pr, urls) {
    const key = prKey(pr)
    const before = match(threads.Get().list, key)
    if (urls && before)
      return replace(threads, { key, at: before.at, own: Array.from(new Set([...before.own, ...urls])).slice(-200) })
    const at = watched(pr).reduce((time, c) => Math.max(time, c.created), Math.max(System.Now(), before?.at || 0))
    replace(threads, { key, at, own: [] })
  }
  const counts = savedValue(Store, "convoUnread", { list: /** @type {{key:string,count:number}[]} */ ([]) })
  const latest = savedValue(Store, "convoLatest", { list: /** @type {{key:string,at:number}[]} */ ([]) })
  counts.Changed.Connect(invalidate)
  latest.Changed.Connect(invalidate)
  /** @param {Detail} pr */
  function unread(pr) {
    const stamps = new Map(match(read.Get().list, prKey(pr))?.read.map((r) => [r.id, r.at]))
    return new Set(
      pr.conversation
        .filter((c) => {
          if (pr.viewer && c.author === pr.viewer) return false
          const at = stamps.get(c.id)
          return at === undefined || !!(c.edited && c.edited > at && (!c.isBot || warningKind(c.body, true)))
        })
        .map((c) => c.id),
    )
  }
  /** @param {Detail} pr */
  function observed(pr) {
    const key = prKey(pr)
    if (!match(threads.Get().list, key)) markSeen(pr)
    const count = unread(pr).size
    replace(counts, { key, count }, !count)
    replace(latest, { key, at: Math.max(0, ...pr.conversation.map((c) => c.created)) })
  }
  /** @param {Detail} pr @param {Detail["conversation"][number]} comment @param {boolean} seen */
  function mark(pr, comment, seen) {
    const key = prKey(pr)
    const entries = (match(read.Get().list, key)?.read || []).filter((r) => r.id !== comment.id)
    if (seen) entries.push({ id: comment.id, at: Math.max(System.Now(), comment.created, comment.edited || 0) })
    replace(read, { key, read: entries.slice(-300) }, !entries.length)
    observed(pr)
  }
  /** @param {Detail} pr */
  function markAll(pr) {
    const key = prKey(pr)
    const before = match(read.Get().list, key)?.read || []
    const loaded = new Set(pr.conversation.map((c) => c.id))
    const entries = before.filter((r) => !loaded.has(r.id))
    const now = System.Now()
    for (const c of pr.conversation)
      if (c.author !== pr.viewer) entries.push({ id: c.id, at: Math.max(now, c.created, c.edited || 0) })
    const after = entries.slice(-300)
    replace(read, { key, read: after })
    observed(pr)
    ctx.services.Toast.Show({
      title: "Marked all read",
      actions: [
        {
          label: "Undo",
          run: () => {
            if (JSON.stringify(match(read.Get().list, key)?.read) !== JSON.stringify(after))
              return ctx.services.Toast.Error("Reading progress has changed.")
            replace(read, { key, read: before }, !before.length)
            observed(pr)
            invalidate()
          },
        },
      ],
    })
  }
  /** @param {BranchPr} pr */
  function label(pr) {
    const key = prKey(pr)
    if (pr.othersCommentedAt && pr.othersCommentedAt > (match(latest.Get().list, key)?.at || 0)) return "New comments"
    const count = match(counts.Get().list, key)?.count
    return count ? `${count} unread` : ""
  }
  /** @param {Detail} pr @param {Detail["conversation"][number]} c @param {boolean} isNew @param {Set<string>} expanded @param {()=>void} change @param {boolean} virtual */
  function header(pr, c, isNew, expanded, change, virtual) {
    const ui = require("@opencode/ui")
    const { authorRow } = require("./pr-author")
    const folded = !isNew && !expanded.has(c.id)
    return ui.row({ w: "full", align: "center", gap: 2 }, [
      ui.iconButton({
        key: "loom-fold-comment-" + c.id,
        label: folded ? "Expand comment" : "Collapse comment",
        icon: folded ? "chevron-right" : "chevron-down",
        size: "small",
        variant: "ghost-muted",
        onPress: () => {
          if (folded) expanded.add(c.id)
          else {
            expanded.delete(c.id)
            if (isNew) mark(pr, c, true)
          }
          change()
        },
      }),
      ui.box({ grow: 1, minW: 0 }, [
        authorRow(
          ctx,
          c,
          isNew,
          [
            ...(warningKind(c.body, c.isBot) ? [ui.text("Warning", { size: 11, color: "status-warning" })] : []),
            ...(pr.viewer === c.author
              ? []
              : [
                  ui.button({
                    key: "loom-comment-" + c.id,
                    size: "small",
                    variant: "ghost-muted",
                    text: isNew ? "Mark read" : "Mark unread",
                    onPress: () => {
                      expanded.delete(c.id)
                      mark(pr, c, isNew)
                      change()
                    },
                  }),
                ]),
          ],
          virtual,
        ),
      ]),
    ])
  }
  return {
    observed,
    unread,
    mark,
    markAll,
    label,
    fresh,
    seen: markSeen,
    version: () => threads.Version() + read.Version(),
    header,
  }
}
/** @param {Detail} pr @param {Set<string>} expanded @param {ReturnType<typeof import("./pr-history").historyPages>} history
 * @param {ReturnType<typeof conversations>} comments @param {ReturnType<typeof import("./pr-comments").commentActions>} actions
 * @param {ReturnType<typeof import("./pr-markdown").markdownRenderer>} markdown @param {()=>void} change
 * @returns {import("./pr-scroll").Row[]} */
function conversationRows(pr, expanded, history, comments, actions, markdown, change) {
  const ui = require("@opencode/ui")
  const { commentRow } = require("./pr-author")
  const { more } = require("./pr-threads")
  const unread = comments.unread(pr)
  return [
    {
      id: "compose",
      render: () => [
        ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
          actions.comment(pr),
          ...(unread.size
            ? [
                ui.button({
                  key: "loom-comments-read",
                  text: "Mark all read",
                  icon: "check",
                  size: "small",
                  variant: "ghost-muted",
                  onPress: () => {
                    expanded.clear()
                    comments.markAll(pr)
                    change()
                  },
                }),
              ]
            : []),
        ]),
      ],
    },
    ...(pr.conversationMore ? [{ id: "older", render: () => more(history, "", "Older comments") }] : []),
    ...pr.conversation.map((c) => ({
      id: c.id,
      render: (/** @type {boolean} */ virtual = false) => [
        commentRow(
          comments.header(pr, c, unread.has(c.id), expanded, change, virtual),
          unread.has(c.id) || expanded.has(c.id)
            ? [markdown.body(c.body, pr.repo), ...actions.actions(pr, c)]
            : [ui.text(c.body.trim().split("\n", 1)[0], { size: 12, color: "text-muted", w: "full", truncate: true })],
          54, // 24-point fold control, 2-point gap, 20-point avatar and 8-point gap
        ),
      ],
    })),
    ...(pr.conversation.length
      ? []
      : [{ id: "empty", render: () => [ui.text("No conversation comments yet.", { size: 13 })] }]),
  ]
}
module.exports = { conversations, conversationRows }
