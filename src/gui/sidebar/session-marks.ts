import type { ServerRef } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createMemo, untrack } from "solid-js"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { SessionRow } from "../session-types"
import type { createActivity } from "./activity"
import type { createGrouping } from "./grouping"

export type SessionMarksDeps = {
  ctx: GuiContext
  needsAttention: ReturnType<typeof createActivity>["needsAttention"]
  running: ReturnType<typeof createActivity>["running"]
  scheduleRow: (id: string) => void
  server: () => ServerRef | undefined
  SESSION_STATUS_RANK: ReturnType<typeof createGrouping>["SESSION_STATUS_RANK"]
  sessions: Accessor<SessionRow[] | undefined>
  stores: GuiStores
}

export function createSessionMarks(deps: SessionMarksDeps) {
  const { ctx, needsAttention, running, scheduleRow, server, SESSION_STATUS_RANK, sessions, stores } = deps
  const activeID = () => ctx.sessions.current()?.id

  const markedUnread = (id: string) => stores.marks.value.unread.includes(id)
  const serverUnread = (session: SessionRow) =>
    session.idle !== undefined && (session.viewed === undefined || session.idle > session.viewed)
  // A manual mark shows even on the open session; it clears the next time the session is opened.
  const unread = (session: SessionRow) =>
    markedUnread(session.id) || (session.id !== activeID() && serverUnread(session))
  // Opening a session clears its unread state, and later its status can change while it is open. Sorting by status
  // keeps its rank from just before it was opened, so the row doesn't move under the pointer; it moves once another
  // session is opened. Defined before the effect that clears the opened session's manual mark, so it sees the mark.
  const heldRank = createMemo(() => {
    const id = activeID()
    if (!id) return undefined
    return untrack(() => {
      const session = (sessions() ?? []).find((row) => row.id === id)
      if (!session) return undefined
      const kind = needsAttention(id)
        ? "waiting"
        : running(id)
          ? "running"
          : markedUnread(id) || serverUnread(session)
            ? "unread"
            : "other"
      return { id, rank: SESSION_STATUS_RANK[kind] }
    })
  })
  const setMarked = (id: string, value: boolean) =>
    stores.marks.update((draft) => {
      const index = draft.unread.indexOf(id)
      if (value && index === -1) draft.unread.push(id)
      if (!value && index !== -1) draft.unread.splice(index, 1)
      return undefined
    })
  createKeyed(activeID, (id) => {
    if (markedUnread(id)) setMarked(id, false)
  })

  const markRead = (session: SessionRow) => {
    setMarked(session.id, false)
    const ref = server()
    if (ref && serverUnread(session) && session.idle !== undefined) {
      void ref.client.session.view({ sessionID: session.id, idle: session.idle }).then(
        () => scheduleRow(session.id),
        () => ctx.toast.show({ variant: "error", title: ctx.t("markRead.failed") }),
      )
    }
  }

  const rename = async (session: SessionRow) => {
    const title = await ctx.dialogs.prompt({
      title: ctx.t("rename.title"),
      value: session.title,
    })
    const ref = server()
    if (!title || title === session.title || !ref) return
    try {
      await ref.client.session.update({ sessionID: session.id, title })
      scheduleRow(session.id)
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("rename.failed") })
    }
  }
  return { activeID, heldRank, markRead, rename, setMarked, unread }
}
