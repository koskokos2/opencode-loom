const { busyButtons } = require("./busy-buttons")
const { prKey } = require("./generated/pr-queue")
const { unconfirmed } = require("./pr-write")
const { taskMarks, splitSuggestions, suggestionTarget } = require("./generated/reader-text")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {Detail["threads"][number]} Thread */
/** @typedef {Detail["conversation"][number]|Thread["comments"][number]} Comment */
/** @typedef {import("./pr-write").Intent} Intent */
/** @param {Detail} latest @param {Thread} thread @param {boolean} [sameState] Whether it must still be open or resolved. */
function currentThread(latest, thread, sameState = true) {
  const next = latest.threads.find((t) => t.id === thread.id)
  if (!next || next.replyTo !== thread.replyTo || (sameState && next.resolved !== thread.resolved))
    throw new Error("The thread changed. Refresh and try again.")
  return next
}
/** Whether anyone but the reader replied after the last comment they had on screen.
 * @param {Detail} latest @param {Thread} next @param {Thread} shown */
function othersReplied(latest, next, shown) {
  const known = new Set(shown.comments.map((c) => c.id))
  const last = next.comments.findLastIndex((c) => known.has(c.id))
  return next.comments.slice(last + 1).some((c) => c.author !== latest.viewer)
}
/** Shows a saved text wherever the one it replaced is still on screen, ahead of the next read.
 * @param {Detail} view @param {string} id @param {string} before @param {string} after */
function showSaved(view, id, before, after) {
  if (id === view.id && view.description === before) view.description = after
  for (const c of [...view.conversation, ...view.threads.flatMap((t) => t.comments)])
    if (c.id === id && c.body === before) c.body = after
}
/** @param {Detail} view @param {string} id */
function showDeleted(view, id) {
  view.conversation = view.conversation.filter((c) => c.id !== id)
  for (const t of view.threads) t.comments = t.comments.filter((c) => c.id !== id)
  view.threads = view.threads.filter((t) => t.comments.length)
}
/** @param {Rpc} rpc @param {Detail} pr @param {Thread} [thread] @returns {Intent} */
function compose(rpc, pr, thread) {
  const { repo, number } = pr
  /** @type {Intent} */
  const reply = {
    anyRevision: true,
    follow(next) {
      const current = thread && next.threads.find((t) => t.id === thread.id)
      return current && compose(rpc, next, current)
    },
    title: thread ? "Reply to review thread" : "Comment on pull request",
    action: thread ? "Post reply" : "Post comment",
    placeholder: thread ? "Write a reply on GitHub…" : "Comment on pull request…",
    inline: thread ? "reply:" + thread.id : "compose",
    target: thread ? "thread:" + thread.id : undefined,
    context: thread ? `${thread.path}:${thread.line}\n${thread.comments.at(-1)?.body.slice(0, 600) || ""}` : pr.title,
    draft: { key: thread ? "reply:" + thread.id : "comment", initial: "" },
    write(body, latest) {
      if (!thread) return rpc("githubCommentPullRequest", { repo, number, body })
      const { replyTo } = currentThread(latest, thread, false)
      return rpc("githubReplyThread", { repo, number, replyTo, body })
    },
  }
  if (thread && !thread.resolved) {
    reply.alternative = {
      ...reply,
      action: "Reply & resolve",
      async write(body, latest) {
        const current = currentThread(latest, thread)
        if (othersReplied(latest, current, thread))
          throw new Error("A new reply arrived. Read it before resolving the thread.")
        const posted = await reply.write(body, latest)
        if (!posted.ok) return posted
        // Once the reply is posted never leave it in a retryable draft,
        // including when a lost response interrupts resolution.
        try {
          const result = await rpc("githubResolveThread", { threadId: thread.id, resolved: true })
          if (result.ok) return { ok: true, output: "Replied and resolved" }
          if (!unconfirmed(result.output)) return { ok: true, output: "Reply posted. Could not resolve the thread." }
        } catch {
          // Reported below, like a write GitHub didn't confirm.
        }
        return { ok: true, output: "Reply posted. Refresh to check whether the thread resolved." }
      },
    }
  }
  return reply
}
/** @param {Thread} thread */
const resolveAction = (thread) => (thread.resolved ? "Unresolve thread" : "Resolve thread")
/** @param {Rpc} rpc @param {Thread} thread @returns {Intent} */
function resolve(rpc, thread) {
  const resolved = !thread.resolved
  const action = resolveAction(thread)
  return {
    direct: true,
    target: "thread:" + thread.id,
    anyRevision: true,
    title: action,
    action,
    context: `${thread.path}:${thread.line}\n${thread.comments.at(-1)?.body.slice(0, 600) || ""}`,
    write(_, latest) {
      const next = currentThread(latest, thread)
      if (othersReplied(latest, next, thread))
        throw new Error("A new reply arrived. Read it before updating the thread.")
      return rpc("githubResolveThread", { threadId: thread.id, resolved })
    },
    applied(shown) {
      const now = shown.threads.find((t) => t.id === thread.id)
      if (now) now.resolved = resolved
    },
  }
}
/** Finds a comment in fresh pages, however far back, without trusting the cached author or permissions.
 * @param {Rpc} rpc @param {Detail} pr @param {Thread|undefined} thread @param {string} id */
async function findComment(rpc, pr, thread, id) {
  const current = thread && currentThread(pr, thread, false)
  /** @param {{status:string,message?:string}} result */
  const check = (result) => {
    if (result.status !== "ok") throw new Error(result.message || "Could not read the comment from GitHub.")
  }
  let items = current?.comments ?? pr.conversation
  let cursor = current?.earlier?.cursor
  let cursors = pr.conversationMore
  for (;;) {
    const match = items.find((c) => c.id === id)
    if (match) return match
    const from = JSON.stringify(current ? cursor : cursors)
    if (current && cursor) {
      const result = await rpc("githubEarlierThreadComments", { threadId: current.id, cursor })
      check(result)
      items = result.comments
      cursor = result.cursor
    } else if (!current && cursors) {
      const result = await rpc("githubOlderConversation", { repo: pr.repo, number: pr.number, cursors })
      check(result)
      items = result.conversation || []
      cursors = result.more
    } else return
    if (JSON.stringify(current ? cursor : cursors) === from) throw new Error("GitHub returned the same page.")
  }
}
/** @param {Rpc} rpc @param {Comment} c @param {boolean} remove @param {Thread} [thread] @returns {Intent} */
function edit(rpc, c, remove, thread) {
  const expected = c.body
  return {
    anyRevision: true,
    title: remove ? "Delete comment?" : "Edit comment",
    action: remove ? "Delete comment" : "Save",
    danger: remove,
    note: remove ? "This deletes the comment on GitHub for everyone. It can't be undone." : undefined,
    target: "comment:" + c.id,
    inline: remove ? undefined : thread ? thread.id + ":" + c.id : c.id,
    context: remove ? `@${c.author}\n${expected}` : `@${c.author} · ${thread?.path || "Conversation"}`,
    draft: remove ? undefined : { key: "edit:" + c.id, initial: expected },
    async write(body, latest) {
      const now = await findComment(rpc, latest, thread, c.id)
      if (
        c.author !== latest.viewer ||
        !now ||
        now.body !== expected ||
        now.author !== c.author ||
        !(remove ? now.canDelete : now.canEdit)
      )
        throw new Error("The comment changed or can no longer be updated. Refresh and try again.")
      return remove ? rpc("githubDeleteComment", { id: c.id }) : rpc("githubEditComment", { id: c.id, body, expected })
    },
    applied: (shown, body) => (remove ? showDeleted(shown, c.id) : showSaved(shown, c.id, expected, body.trimEnd())),
  }
}
/** @param {Rpc} rpc @param {Detail} pr @param {Thread} thread @param {Thread["comments"][number]} c @param {string[]} replacement @returns {Intent|undefined} */
function suggestion(rpc, pr, thread, c, replacement) {
  const target = suggestionTarget(thread)
  if (
    !target?.atHead ||
    pr.state !== "OPEN" ||
    pr.fork ||
    !pr.merge?.canMerge ||
    c.pending ||
    !pr.headSha ||
    c.body.length > 64000
  )
    return
  const coAuthor =
    c.authorId && !c.isBot && c.author !== pr.viewer
      ? `\n\nCo-authored-by: ${c.author} <${c.authorId}+${c.author}@users.noreply.github.com>`
      : ""
  return {
    title: "Commit suggestion",
    direct: true,
    target: "suggestion:" + c.id,
    action: "Commit suggestion",
    context: `Commit directly to ${pr.branch} on GitHub.\n${thread.path}:${target.start}\n${target.lines
      .map((l) => "- " + l)
      .concat(replacement.map((l) => "+ " + l))
      .join("\n")}`,
    async write(_, latest) {
      const next = currentThread(latest, thread)
      const current = await findComment(rpc, latest, thread, c.id)
      if (
        !latest.merge?.canMerge ||
        latest.fork ||
        next.path !== thread.path ||
        !current ||
        ("pending" in current && current.pending) ||
        current.body !== c.body ||
        JSON.stringify(suggestionTarget(next)) !== JSON.stringify(target)
      )
        throw new Error("The suggestion no longer matches. Refresh or use Fix.")
      return rpc("githubCommitSuggestion", {
        repo: pr.repo,
        branch: pr.branch,
        path: thread.path,
        startLine: target.start,
        endLine: target.start + target.lines.length - 1,
        original: target.lines,
        replacement,
        message: `Apply suggestion from @${c.author}${coAuthor}`,
      })
    },
  }
}
/** @param {Rpc} rpc @param {(pr:Detail,intent:Intent)=>void} open @param {ReturnType<typeof import("./pr-handoff").handoff>} agent
 * @param {()=>string} editing The inline editor's key, if one is open.
 * @param {{buttons?:ReturnType<typeof busyButtons>,sending?:(pr:Detail,target:string)=>string|undefined,ticked?:(pr:Detail,id:string,body:string)=>void}} [hooks]
 * `ticked` hears of a saved checklist change to a comment on screen. */
function commentActions(rpc, open, agent, editing, hooks = {}) {
  const { buttons = busyButtons() } = hooks
  const ui = require("@opencode/ui")
  /** @param {Detail} pr @param {string} id @param {string} label @param {string|undefined} icon @param {()=>Intent} intent @param {ButtonVariant} [variant] @param {string} [target] @param {string} [action] What its intent is called. */
  const button = (pr, id, label, icon, intent, variant = "ghost-muted", target = "", action = "") => {
    const sent = target ? hooks.sending?.(pr, target) : undefined
    return buttons.of(prKey(pr)).button({
      key: "loom-pr-" + id,
      text: label,
      icon,
      size: "small",
      variant,
      busy: !!sent && sent === action,
      disabled: !!sent,
      onPress: () => open(pr, intent()),
    })
  }
  /** @param {Comment} c @param {Thread} [thread] */
  const editKey = (c, thread) => (thread ? thread.id + ":" + c.id : c.id)
  // The text a comment's queued ticks expect, by comment. Each saved tick moves it on for the ones behind it. An edit
  // starts a new entry, as it can move the items: a tick made before the edit must be refused.
  /** @type {Map<string,{body:string}>} */
  const texts = new Map()
  // Ticking a checklist item saves it on GitHub straight away.
  /** @param {Detail} pr @param {{id:string,body:string}} item @param {boolean} editable */
  function task(pr, item, editable) {
    if (!editable) return
    const marks = taskMarks(item.body)
    return (/** @type {number} */ index) => {
      if (index >= marks.length) return
      const at = marks[index]
      const checked = item.body[at] === " "
      const end = item.body.indexOf("\n", at)
      const value = item.body.slice(at + 2, end < 0 ? undefined : end).trim()
      return () => {
        let text = texts.get(item.id)
        if (text?.body !== item.body) texts.set(item.id, (text = { body: item.body }))
        const expected = text
        open(pr, {
          title: `${checked ? "Check" : "Uncheck"} task`,
          direct: true,
          quiet: true,
          anyRevision: true,
          target: `task:${item.id}:${index}`,
          action: checked ? "Check" : "Uncheck",
          context: value,
          write: () => rpc("githubSetCommentTask", { id: item.id, index, checked, expected: expected.body }),
          applied: (shown) => {
            const before = expected.body
            const body = before.slice(0, at) + (checked ? "x" : " ") + before.slice(at + 1)
            expected.body = body
            if (item.body === before) item.body = body
            for (const view of [pr, shown]) showSaved(view, item.id, before, body)
            hooks.ticked?.(shown, item.id, body)
          },
        })
      }
    }
  }
  /** @param {Detail} pr @param {Comment} c @param {Thread} [thread] */
  function tools(pr, c, thread) {
    const own = pr.viewer === c.author
    if (!own || editing() === editKey(c, thread)) return []
    /** @param {string} id @param {IconName} icon @param {string} label @param {boolean} remove */
    const tool = (id, icon, label, remove) =>
      ui.iconButton({
        key: "loom-pr-" + id + "-" + c.id,
        icon,
        label,
        help: label,
        size: "small",
        variant: "ghost-muted",
        onPress: () => open(pr, edit(rpc, c, remove, thread)),
      })
    return [
      ...(c.canEdit ? [tool("edit", "pencil-line", "Edit comment", false)] : []),
      ...(c.canDelete ? [tool("delete", "trash", "Delete comment", true)] : []),
    ]
  }
  // Each suggestion block's commit button, by its place among the body's parts.
  /** @param {Detail} pr @param {Thread} thread @param {Thread["comments"][number]} c */
  function suggestions(pr, thread, c) {
    /** @type {Map<number,UiNode>} */
    const found = new Map()
    if (c.body.length > 64000 || !(c.body.includes("```") || c.body.includes("~~~"))) return found
    for (const [i, part] of splitSuggestions(c.body).entries()) {
      if (part.kind !== "suggestion") continue
      const intent = suggestion(rpc, pr, thread, c, part.lines)
      if (intent)
        found.set(
          i,
          button(
            pr,
            `suggest-${c.id}-${i}`,
            "Commit suggestion",
            "check",
            () => intent,
            "ghost",
            intent.target,
            intent.action,
          ),
        )
    }
    return found
  }
  /** @param {Detail} pr @param {Comment} c @param {Thread} [thread] @param {UiNode[]} [lead] */
  function actions(pr, c, thread, lead = []) {
    const list = [...lead, ...(thread ? [] : agent(pr, c, c.id))]
    return list.length ? [ui.row({ w: "full", ml: -9, gap: 2, wrap: true, align: "center" }, list)] : []
  }
  /** @param {Detail} pr @param {Thread} t @param {()=>void} acted */
  function footer(pr, t, acted) {
    const target = "thread:" + t.id
    /** @param {(rpc:Rpc)=>Intent} intent */
    const act = (intent) => () => {
      acted()
      return intent(rpc)
    }
    return ui.row(
      { w: "full", gap: 4, pl: 7, pr: 10, pb: 8, wrap: true, align: "center", opacity: t.resolved ? 0.68 : undefined },
      [
        ...(!t.resolved && t.replyTo > 0
          ? [
              button(
                pr,
                "reply-" + t.id,
                "Reply",
                "bubble-5",
                act((r) => compose(r, pr, t)),
                "ghost-muted",
                target,
              ),
            ]
          : []),
        t.resolved
          ? button(
              pr,
              "resolve-" + t.id,
              "Unresolve",
              "arrow-undo-down",
              act((r) => resolve(r, t)),
              "ghost-muted",
              target,
              resolveAction(t),
            )
          : button(
              pr,
              "resolve-" + t.id,
              "Resolve",
              "check",
              act((r) => resolve(r, t)),
              "ghost-muted",
              target,
              resolveAction(t),
            ),
        ui.box({ w: 1, h: 14, mx: 4, fill: "border-base" }, []),
        ...agent(pr, [t], t.id),
      ],
    )
  }
  return {
    agent,
    actions,
    tools,
    task,
    suggestions,
    footer,
    /** @param {Comment} c @param {Thread} [thread] */
    editing: (c, thread) => editing() === editKey(c, thread),
    comment: (/** @type {Detail} */ pr) =>
      pr.state === "OPEN" ? [button(pr, "comment", "Comment", "plus", () => compose(rpc, pr), "ghost")] : [],
  }
}
module.exports = { compose, resolve, edit, suggestion, commentActions }
