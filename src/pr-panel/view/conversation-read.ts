import type { Context } from "@opencode/plugin/gui"
import { createEffect, createMemo, untrack } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import { warningKind } from "../bot-comments"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import type { Older } from "./older"

export type ConversationReadDeps = {
  ctx: Context
  deps: PrPanelDeps
  older: Older
  pr: () => Details | undefined
  seenKey: () => string
  setOpenRead: SetStoreFunction<Partial<Record<string, boolean>>>
}

export function createConversationRead(input: ConversationReadDeps) {
  const { ctx, deps, older, pr, seenKey, setOpenRead } = input

  type ConvoComment = Details["conversation"][number]
  const conversation = createMemo(() => {
    const latest = pr()?.conversation ?? []
    const before = older.olderComments()
    if (before.length === 0) return latest
    const ids = new Set(latest.map((comment) => comment.id))
    return [...before.filter((comment) => !ids.has(comment.id)), ...latest].sort((a, b) => a.created - b.created)
  })
  const isOwn = (comment: { author: string }) => {
    const viewer = pr()?.viewer
    return !!viewer && comment.author === viewer
  }
  // Your own comments always count as read; an edit after a comment was marked read makes it unread again.
  const readMap = createMemo(() => new Map(deps.convoReadOf(seenKey()).map((entry) => [entry.id, entry.at] as const)))
  const readState = (comment: ConvoComment): "read" | "unread" | "edited" => {
    if (isOwn(comment)) return "read"
    const at = readMap().get(comment.id)
    if (at === undefined) return "unread"
    if (!comment.edited || comment.edited <= at) return "read"
    // Bots rewrite status comments on every push; only an edit that now reads as a warning brings one back.
    return comment.isBot && !warningKind(comment.body, true) ? "read" : "edited"
  }
  const isUnread = (comment: ConvoComment) => readState(comment) !== "read"
  const unreadComments = createMemo(() => conversation().filter(isUnread))
  createEffect(() => {
    const shown = pr()
    if (!shown || !deps.convoReady()) return
    const key = seenKey()
    const count = unreadComments().length
    const latest = Math.max(0, ...shown.conversation.map((comment) => comment.created))
    // Untracked: reading the shared state here would re-run this whenever any panel writes it.
    untrack(() => {
      deps.setConvoUnread(key, count)
      deps.setConvoLatest(key, latest)
    })
  })
  const unreadWarning = createMemo(() => unreadComments().some((comment) => !!warningKind(comment.body, comment.isBot)))
  // Stamped no earlier than the comment's own times, so a clock behind GitHub's doesn't count it as edited later.
  const readStamp = (comment: ConvoComment) => Math.max(Date.now(), comment.created, comment.edited ?? 0)
  const setRead = (comment: ConvoComment, read: boolean) => {
    if (read) deps.changeConvoRead(seenKey(), { read: [{ id: comment.id, at: readStamp(comment) }] })
    else {
      setOpenRead(comment.id, false)
      deps.changeConvoRead(seenKey(), { unread: [comment.id] })
    }
  }
  const markAllRead = () => {
    const unread = unreadComments()
    if (unread.length === 0) return
    const key = seenKey()
    const before = readMap()
    deps.changeConvoRead(key, { read: unread.map((comment) => ({ id: comment.id, at: readStamp(comment) })) })
    // Undo restores each comment's earlier state: unread, or read as of before it was edited.
    const restore = unread.flatMap((comment) => {
      const at = before.get(comment.id)
      return at === undefined ? [] : [{ id: comment.id, at }]
    })
    ctx.toast.show({
      title: ctx.plural("pr.markedRead", unread.length),
      actions: [
        {
          label: ctx.t("pr.undo"),
          run: () =>
            deps.changeConvoRead(key, {
              unread: unread.filter((comment) => !before.has(comment.id)).map((comment) => comment.id),
              read: restore,
            }),
        },
      ],
    })
  }
  return {
    conversation,
    isOwn,
    markAllRead,
    readState,
    setRead,
    unreadComments,
    unreadWarning,
  }
}
