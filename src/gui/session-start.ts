import type { ServerRef } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { onCleanup } from "solid-js"
import type { GuiContext } from "./plugin-context"
import { SERVER } from "./plugin-context"
import type { SessionRow } from "./session-types"
import type { createGrouping } from "./sidebar/grouping"

export type SessionStartDeps = {
  ctx: GuiContext
  expandDirectory: ReturnType<typeof createGrouping>["expandDirectory"]
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  scheduleLoad: (withProjects: boolean) => void
  server: () => ServerRef | undefined
  sessions: Accessor<SessionRow[] | undefined>
  sessionsLive: Accessor<boolean>
  whenRouted: (sessionID: string, run: () => void) => void
}

export function createSessionStart(deps: SessionStartDeps) {
  const { ctx, expandDirectory, newSession, scheduleLoad, server, sessions, sessionsLive, whenRouted } = deps

  // Tracks sessions created solely to open the Git changes panel, so their collapsed folders stay collapsed.
  const changesCreating = new Map<string, number>()
  const changesSessions = new Set<string>()
  createKeyed(
    () => server()?.data,
    (data) => {
      onCleanup(
        data.on("session.created", (event) => {
          if (event.data.parentID) return
          const directory = event.data.location.directory
          if (!directory) return
          if (changesSessions.has(event.data.sessionID) || (changesCreating.get(directory) ?? 0) > 0) return
          expandDirectory(directory)
        }),
      )
    },
  )

  // A draft from ctx.layout.draft runs in the app's default workspace (usually the main checkout), not the
  // directory it was opened from, so the session is created up front in the folder itself. An unused session
  // already in the folder is reopened instead, so repeated clicks don't pile up empty sessions.
  // A create still running for a folder answers repeat requests, since its session isn't listed yet to be reused.
  const sessionCreating = new Map<string, Promise<string | undefined>>()
  const startNewSession = async (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => {
    const ref = server()
    if (!ref) return
    // A saved row may have been used or archived since, so only the server's list offers one to reuse.
    const unused = (sessionsLive() ? (sessions() ?? []) : [])
      .filter((session) => session.directory === directory && session.empty && session.id !== options?.skip)
      .sort((a, b) => b.updated - a.updated)
      .at(0)
    if (unused) {
      if (!options?.keepCollapsed) expandDirectory(directory)
      ctx.tabs.open({ server: SERVER, id: unused.id }, { focus: true })
      return unused.id
    }
    if (options?.keepCollapsed) changesCreating.set(directory, (changesCreating.get(directory) ?? 0) + 1)
    try {
      const created = await ref.client.session.create({
        location: { directory },
      })
      if (options?.keepCollapsed) {
        changesSessions.add(created.id)
        setTimeout(() => changesSessions.delete(created.id), 5000)
      } else {
        expandDirectory(directory)
      }
      ctx.tabs.open({ server: SERVER, id: created.id }, { focus: true })
      scheduleLoad(false)
      return created.id
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("newSession.failed") })
    } finally {
      if (options?.keepCollapsed) {
        const left = (changesCreating.get(directory) ?? 1) - 1
        if (left > 0) changesCreating.set(directory, left)
        else changesCreating.delete(directory)
      }
    }
  }

  // Quotes `text` into a fresh session in the folder and sends it with `comment` as the prompt. The composer can't
  // send until the model catalog loads, so this waits for it; if it never gets there, the quote stays attached for
  // the user to send.
  const sendToNewSession = async (
    directory: string,
    quote: { text: string; comment: string; label: string; subject: string },
  ) => {
    const sessionID = await newSession(directory)
    if (!sessionID) return
    whenRouted(sessionID, () => {
      const box = ctx.screen.current()?.composer
      if (!box) return
      const commentID = `${ctx.id}:fix-${Date.now()}`
      box.attach({
        type: "quote",
        commentID,
        text: quote.text,
        comment: quote.comment,
        source: { label: quote.label, icon: "console", subject: quote.subject },
      })
      const started = Date.now()
      const timer = setInterval(() => {
        if (ctx.sessions.current()?.id !== sessionID) return clearInterval(timer)
        if (box.delivery()) {
          clearInterval(timer)
          box.send(commentID)
        } else if (Date.now() - started > 10000) {
          clearInterval(timer)
          box.focus(commentID)
        }
      }, 100)
    })
  }
  return { sendToNewSession, sessionCreating, startNewSession }
}
