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
      async write(body, latest, active) {
        const current = currentThread(latest, thread)
        if (current.comments.at(-1)?.id !== thread.comments.at(-1)?.id)
          throw new Error("A new reply arrived. Read it before resolving the thread.")
        const posted = await reply.write(body, latest, active)
        if (!posted.ok) return posted
        // Once the reply is posted never leave it in a retryable draft,
        // including when dismissal or a lost response interrupts resolution.
        if (!active()) return { ok: true, output: "Reply posted. Thread left open." }
        try {
          const result = await rpc("githubResolveThread", { threadId: thread.id, resolved: true })
          return {
            ok: true,
            output: result.ok ? "Replied and resolved" : "Reply posted. Could not resolve the thread.",
          }
        } catch {
          return { ok: true, output: "Reply posted. Refresh to check whether the thread resolved." }
        }
      },
    }
  }
  return reply
}
/** @param {Rpc} rpc @param {Thread} thread @returns {Intent} */
function resolve(rpc, thread) {
  const action = thread.resolved ? "Unresolve thread" : "Resolve thread"
  return {
    direct: true,
    anyRevision: true,
    title: action,
    action,
    context: `${thread.path}:${thread.line}\n${thread.comments.at(-1)?.body.slice(0, 600) || ""}`,
    write(_, latest) {
      const next = currentThread(latest, thread)
      if (next.comments.at(-1)?.id !== thread.comments.at(-1)?.id)
        throw new Error("A new reply arrived. Read it before updating the thread.")
      return rpc("githubResolveThread", { threadId: thread.id, resolved: !thread.resolved })
    },
  }
}
/** Verify older comments against fresh pages without trusting the cached author or permissions.
 * @param {Rpc} rpc @param {Detail} pr @param {Thread|undefined} thread @param {string} id @param {()=>boolean} active */
async function findComment(rpc, pr, thread, id, active) {
  const current = thread && currentThread(pr, thread)
  let items = current?.comments ?? pr.conversation
  let cursor = current?.earlier?.cursor
  let cursors = pr.conversationMore
  for (let page = 0; page <= 8 && active(); page++) {
    const match = items.find((c) => c.id === id)
    if (match || page === 8) return match
    if (current && cursor) {
      const result = await rpc("githubEarlierThreadComments", { threadId: current.id, cursor })
      if (result.status !== "ok") return
      items = result.comments
      cursor = result.cursor
    } else if (!current && cursors) {
      const result = await rpc("githubOlderConversation", { repo: pr.repo, number: pr.number, cursors })
      if (result.status !== "ok") return
      items = result.conversation || []
      cursors = result.more
    } else return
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
    inline: remove ? undefined : thread ? thread.id + ":" + c.id : c.id,
    context: remove ? `@${c.author}\n${expected}` : `@${c.author} · ${thread?.path || "Conversation"}`,
    draft: remove ? undefined : { key: "edit:" + c.id, initial: expected },
    async write(body, latest, active) {
      const now = await findComment(rpc, latest, thread, c.id, active)
      if (!active()) return { ok: false, output: "Review cancelled." }
      if (
        c.author !== latest.viewer ||
        !now ||
        now.body !== expected ||
        now.author !== c.author ||
        !(remove ? now.canDelete : now.canEdit)
      )
        throw new Error(
          "The comment changed, is outside the latest page or can no longer be updated. Refresh and try again.",
        )
      return remove ? rpc("githubDeleteComment", { id: c.id }) : rpc("githubEditComment", { id: c.id, body, expected })
    },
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
    action: "Commit suggestion",
    context: `Commit directly to ${pr.branch} on GitHub.\n${thread.path}:${target.start}\n${target.lines
      .map((l) => "- " + l)
      .concat(replacement.map((l) => "+ " + l))
      .join("\n")}`,
    async write(_, latest, active) {
      const next = currentThread(latest, thread)
      const current = await findComment(rpc, latest, thread, c.id, active)
      if (
        !active() ||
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
 * @param {()=>string} editing The inline editor's key, if one is open. */
function commentActions(rpc, open, agent, editing) {
  const ui = require("@opencode/ui")
  /** @param {Detail} pr @param {string} id @param {string} label @param {string|undefined} icon @param {()=>Intent} intent @param {ButtonVariant} [variant] @param {string} [help] */
  const button = (pr, id, label, icon, intent, variant = "ghost-muted", help) =>
    ui.button({
      key: "loom-pr-" + id,
      text: label,
      icon,
      help,
      size: "small",
      variant,
      onPress: () => open(pr, intent()),
    })
  /** @param {Comment} c @param {Thread} [thread] */
  const editKey = (c, thread) => (thread ? thread.id + ":" + c.id : c.id)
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
      return () =>
        open(pr, {
          title: `${checked ? "Check" : "Uncheck"} task`,
          direct: true,
          quiet: true,
          anyRevision: true,
          action: checked ? "Check" : "Uncheck",
          context: value,
          write: () => rpc("githubSetCommentTask", { id: item.id, index, checked, expected: item.body }),
          // Another tick can follow before the panel reloads, and it's checked against this text.
          applied: () => {
            const body = item.body.slice(0, at) + (checked ? "x" : " ") + item.body.slice(at + 1)
            if (item.id === pr.id) pr.description = body
            item.body = body
          },
        })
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
          button(pr, `suggest-${c.id}-${i}`, "Commit suggestion", "check", () => intent, "ghost"),
        )
    }
    return found
  }
  /** @param {Detail} pr @param {Comment} c @param {Thread} [thread] @param {UiNode[]} [lead] */
  function actions(pr, c, thread, lead = []) {
    const list = [...lead, ...(thread ? [] : agent(pr, c, c.id))]
    return list.length ? [ui.row({ w: "full", gap: 2, wrap: true, align: "center" }, list)] : []
  }
  /** @param {Detail} pr @param {Thread} t @param {()=>void} acted */
  function footer(pr, t, acted) {
    /** @param {(rpc:Rpc)=>Intent} intent */
    const act = (intent) => () => {
      acted()
      return intent(rpc)
    }
    return ui.row(
      { w: "full", gap: 4, px: 10, pb: 8, wrap: true, align: "center", opacity: t.resolved ? 0.68 : undefined },
      [
        ...(!t.resolved && t.replyTo > 0
          ? [
              button(
                pr,
                "reply-" + t.id,
                "Reply",
                "bubble-5",
                act((r) => compose(r, pr, t)),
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
            )
          : button(
              pr,
              "resolve-" + t.id,
              "Resolve",
              "check",
              act((r) => resolve(r, t)),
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
