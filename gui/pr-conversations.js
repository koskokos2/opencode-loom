const { savedValue } = require("./stores")
const { prKey } = require("./generated/pr-queue")
const { warningKind } = require("./generated/bot-comments")
const { firstLine, relative } = require("./generated/reader-text")
const { band, emptyText, pill, plural, t, toolbar } = require("./pr-parts")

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
// Read marks saved for all PRs together, about 600 KB.
const READ_MARKS_KEPT = 10000
/** Saves a PR's read marks. Once there are too many, the PRs changed longest ago lose theirs.
 * @param {StoreValue<{list:Read[]}>} store @param {Read} row @param {boolean} [remove] */
function replaceRead(store, row, remove) {
  replace(store, row, remove)
  const { list } = store.Get()
  let total = list.reduce((sum, item) => sum + item.read.length, 0)
  let first = 0
  while (total > READ_MARKS_KEPT && first < list.length - 1) total -= list[first++].read.length
  if (first) store.Set({ list: list.slice(first) })
}
/** @param {WindowContext} ctx @param {()=>void} invalidate */
function conversations(ctx, invalidate) {
  const { Store, System } = ctx.services
  const read = savedValue(Store, "convoRead", { list: /** @type {Read[]} */ ([]) })
  const threads = savedValue(Store, "prSeen", { list: /** @type {{key:string,at:number,own:string[]}[]} */ ([]) })
  /** @param {Detail} pr */
  function watched(pr) {
    return pr.threads.flatMap((th) => (th.resolved ? [] : th.comments))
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
  /** Marks the new ones among a thread's comments seen, once you act on them.
   * @param {Detail} pr @param {{url:string}[]} comments */
  function readThread(pr, comments) {
    const unseen = fresh(pr)
    const urls = comments.map((c) => c.url).filter((url) => unseen.has(url))
    if (urls.length) markSeen(pr, urls)
  }
  const counts = savedValue(Store, "convoUnread", { list: /** @type {{key:string,count:number}[]} */ ([]) })
  const latest = savedValue(Store, "convoLatest", { list: /** @type {{key:string,at:number}[]} */ ([]) })
  counts.Changed.Connect(invalidate)
  latest.Changed.Connect(invalidate)
  // Comments to read: never read, or edited after you read them.
  /** @param {Detail} pr @returns {Map<string,"unread"|"edited">} */
  function readState(pr) {
    const stamps = new Map(match(read.Get().list, prKey(pr))?.read.map((r) => [r.id, r.at]))
    /** @type {Map<string,"unread"|"edited">} */
    const state = new Map()
    for (const c of pr.conversation) {
      if (pr.viewer && c.author === pr.viewer) continue
      const at = stamps.get(c.id)
      if (at === undefined) state.set(c.id, "unread")
      else if (c.edited && c.edited > at && (!c.isBot || warningKind(c.body, true))) state.set(c.id, "edited")
    }
    return state
  }
  /** @param {Detail} pr */
  function unread(pr) {
    return new Set(readState(pr).keys())
  }
  // Comments that were read when the reader ticked a box in them, by the text that left. GitHub then reports that
  // text as edited, which isn't news to them; anyone else's change to the comment still is.
  /** @type {Map<string,string>} */
  const ticks = new Map()
  /** @param {Detail} pr @param {string} id @param {string} body */
  function ticked(pr, id, body) {
    const comment = pr.conversation.find((c) => c.id === id)
    if (comment && comment.author !== pr.viewer && !readState(pr).has(id)) ticks.set(id, body)
  }
  /** @param {Detail} pr */
  function observed(pr) {
    const key = prKey(pr)
    if (!match(threads.Get().list, key)) markSeen(pr)
    const states = readState(pr)
    const own = pr.conversation.find((c) => ticks.get(c.id) === c.body && states.get(c.id) === "edited")
    if (own) {
      ticks.delete(own.id)
      return mark(pr, own, true)
    }
    const count = unread(pr).size
    replace(counts, { key, count }, !count)
    replace(latest, { key, at: Math.max(0, ...pr.conversation.map((c) => c.created)) })
  }
  /** @param {Detail} pr @param {Detail["conversation"][number]} comment @param {boolean} seen */
  function mark(pr, comment, seen) {
    const key = prKey(pr)
    const entries = (match(read.Get().list, key)?.read || []).filter((r) => r.id !== comment.id)
    if (seen) entries.push({ id: comment.id, at: Math.max(System.Now(), comment.created, comment.edited || 0) })
    replaceRead(read, { key, read: entries.slice(-READ_MARKS_KEPT) }, !entries.length)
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
    const after = entries.slice(-READ_MARKS_KEPT)
    const count = unread(pr).size
    replaceRead(read, { key, read: after })
    observed(pr)
    ctx.services.Toast.Show({
      title: plural("pr.markedRead", count),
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
  // A read comment folds to one line, with its first line after the name.
  // The whole header toggles the fold.
  /** @param {Detail} pr @param {Detail["conversation"][number]} c @param {"unread"|"edited"|undefined} state
   * @param {Set<string>} expanded @param {()=>void} change @param {UiNode[]} tools */
  function header(pr, c, state, expanded, change, tools) {
    const ui = require("@opencode/ui")
    const { authorRow } = require("./pr-author")
    const isNew = !!state
    const folded = !isNew && !expanded.has(c.id)
    const toggle = () => {
      if (folded) expanded.add(c.id)
      else {
        expanded.delete(c.id)
        if (isNew) mark(pr, c, true)
      }
      change()
    }
    const now = ctx.services.System.Now()
    const edited = c.edited ? relative(c.edited, now) : ""
    return ui.row({ w: "full", align: "center", gap: 4, role: "button", label: c.author, onPress: toggle }, [
      ui.box(
        {
          key: "loom-fold-comment-" + c.id,
          role: "button",
          focusable: true,
          label: folded ? "Expand comment" : "Collapse comment",
          w: 18,
          h: 18,
          radius: 4,
          center: true,
          shrink: false,
          hover: "surface-hover",
          onPress: toggle,
        },
        [ui.icon(folded ? "chevron-right" : "chevron-down", { size: 16, color: "text-base", opacity: 0.6 })],
      ),
      ui.box({ grow: 1, minW: 0 }, [
        authorRow(ctx, c, {
          author: c.author === pr.author,
          tags: [
            ...(warningKind(c.body, c.isBot) ? [pill(t("pr.warning"), "warning")] : []),
            ...(state === "edited"
              ? [
                  pill(
                    t("pr.edited"),
                    "new",
                    !edited || edited === "now" ? t("pr.editedJustNow") : t("pr.editedHint", { age: edited }),
                  ),
                ]
              : []),
          ],
          preview: folded ? firstLine(c.body) || " " : "",
          tools,
        }),
      ]),
    ])
  }
  /** @param {Detail} pr @param {Detail["conversation"][number]} c @param {boolean} isNew @param {Set<string>} expanded @param {()=>void} change */
  function readButton(pr, c, isNew, expanded, change) {
    const ui = require("@opencode/ui")
    if (!isNew && pr.viewer === c.author) return []
    return [
      ui.button({
        key: "loom-comment-" + c.id,
        size: "small",
        variant: "ghost-muted",
        icon: isNew ? "check" : undefined,
        text: isNew ? t("pr.markRead") : t("pr.markUnread"),
        onPress: () => {
          expanded.delete(c.id)
          mark(pr, c, isNew)
          change()
        },
      }),
    ]
  }
  return {
    observed,
    unread,
    readState,
    mark,
    markAll,
    label,
    fresh,
    seen: markSeen,
    ticked,
    read: readThread,
    version: () => threads.Version() + read.Version(),
    header,
    readButton,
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
  const states = comments.readState(pr)
  const tools = [
    ...(states.size
      ? [
          ui.button({
            key: "loom-comments-read",
            text: t("pr.markAllRead"),
            icon: "check",
            size: "small",
            variant: "ghost",
            onPress: () => {
              expanded.clear()
              comments.markAll(pr)
              change()
            },
          }),
        ]
      : []),
    ...actions.comment(pr),
  ]
  return [
    { id: "compose", render: () => (tools.length ? [toolbar(tools)] : []) },
    ...(pr.conversationMore ? [{ id: "older", render: () => more(history, "", t("pr.loadOlder")) }] : []),
    ...pr.conversation.map((c, i) => ({
      id: c.id,
      render: () => {
        const state = states.get(c.id)
        const isNew = !!state
        const open = isNew || expanded.has(c.id)
        const editing = actions.editing(c)
        return [
          ...(i ? [band()] : []),
          ui.col({ w: "full", hover: open ? undefined : "#80808008" }, [
            commentRow(
              comments.header(pr, c, state, expanded, change, actions.tools(pr, c)),
              open && !editing
                ? [
                    markdown.body(c.body, pr.repo, { key: c.id, bot: c.isBot, task: actions.task(pr, c, !!c.canEdit) }),
                    ...actions.actions(pr, c, undefined, comments.readButton(pr, c, isNew, expanded, change)),
                  ]
                : [],
              {
                pl: 8,
                pr: 16,
                pt: open ? 10 : 7,
                pb: editing ? 4 : open ? 9 : 7,
                inset: 50,
                accent: warningKind(c.body, c.isBot) ? "#f85149" : isNew ? "#3b6fd1" : undefined,
              },
            ),
          ]),
        ]
      },
    })),
    ...(pr.conversation.length ? [] : [{ id: "empty", render: () => [emptyText(t("pr.noConversation"))] }]),
  ]
}
module.exports = { conversations, conversationRows }
