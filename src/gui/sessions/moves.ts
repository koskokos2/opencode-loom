import type { ServerRef } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createSignal, onCleanup } from "solid-js"
import type { DialogTab } from "../dialog/dialog-types"
import type { createNewSessionFlow } from "../dialog/new-session"
import type { GuiContext, GuiStores } from "../plugin-context"
import { SERVER } from "../plugin-context"
import { loomRpc } from "../../rpc-client"
import { serverError } from "../format"
import type { ReviewTarget } from "../pr-types"
import type { SessionRow } from "../session-types"
import type { createGrouping } from "../sidebar/grouping"
import type { createSessionMarks } from "../sidebar/session-marks"
import type { createSessionMenu } from "../sidebar/session-menu"
import type { createSessionTabs } from "../sidebar/session-tabs"

const WHOLE_CONVERSATION = "whole-conversation"

// How recently the view may have left a session for its archive event to still count as archiving the open session.
const CLOSED_TAB_WINDOW_MS = 3_000

export type MovesDeps = {
  activeID: ReturnType<typeof createSessionMarks>["activeID"]
  ctx: GuiContext
  currentDialog: () => { close(): void } | undefined
  endPrStep: () => void
  endReviewStep: (target: ReviewTarget | undefined) => void
  expandDirectory: ReturnType<typeof createGrouping>["expandDirectory"]
  markArchived: ReturnType<typeof createSessionTabs>["markArchived"]
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  openDialog: (tab?: DialogTab) => void
  openSession: (id: string) => void
  pinnedGlobally: ReturnType<typeof createSessionMenu>["pinnedGlobally"]
  pinnedLocally: ReturnType<typeof createSessionMenu>["pinnedLocally"]
  scheduleLoad: (withProjects: boolean) => void
  server: () => ServerRef | undefined
  sessionOrder: ReturnType<typeof createGrouping>["sessionOrder"]
  sessions: Accessor<SessionRow[] | undefined>
  setAliasFolder: ReturnType<typeof createNewSessionFlow>["setAliasFolder"]
  stores: GuiStores
}

export function createMoves(deps: MovesDeps) {
  const {
    activeID,
    ctx,
    currentDialog,
    endPrStep,
    endReviewStep,
    expandDirectory,
    markArchived,
    newSession,
    openDialog,
    openSession,
    pinnedGlobally,
    pinnedLocally,
    scheduleLoad,
    server,
    sessionOrder,
    sessions,
    setAliasFolder,
    stores,
  } = deps

  // Asks where to move a session, as a step in the pop-up (opening it when needed).
  const [moveStep, setMoveStep] = createSignal<SessionRow>()
  // Set when the step opened the pop-up itself, so going back closes it rather than showing the tabs.
  const [moveOpenedPopup, setMoveOpenedPopup] = createSignal(false)
  const backFromMoveStep = () => {
    if (moveOpenedPopup()) return currentDialog()?.close()
    setMoveStep(undefined)
  }
  const move = (session: SessionRow) => {
    endReviewStep(undefined)
    endPrStep()
    setAliasFolder(undefined)
    setMoveOpenedPopup(!currentDialog())
    setMoveStep(session)
    if (!currentDialog()) openDialog()
  }
  // A running session moves at its next step.
  const moving = new Set<string>()
  const finishMove = async (session: SessionRow, directory?: string) => {
    const ref = server()
    if (!ref || moving.has(session.id)) return
    moving.add(session.id)
    const create = !directory
    try {
      if (
        create &&
        !(await ctx.dialogs.confirm({
          title: ctx.t("move.new"),
          description: ctx.t("move.explain"),
          confirm: ctx.t("move.confirm"),
        }))
      )
        return
      if (moveStep()?.id !== session.id) return
      backFromMoveStep()
      if (!directory) {
        const created = await ref.client.worktree.create({
          from: session.directory,
          projectID: session.projectID,
          branch: "HEAD",
        })
        directory = created.directory
        scheduleLoad(true)
      }
      await ref.client.session.move({ sessionID: session.id, directory })
      expandDirectory(directory)
      scheduleLoad(create)
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: ctx.t(directory ? "move.failed" : "review.worktreeFailed"),
        description: [create && directory, serverError(cause).message].filter(Boolean).join(" · "),
      })
    } finally {
      moving.delete(session.id)
    }
  }

  // Mirrors the app's "Fork from message": the fork keeps the history above the chosen prompt and opens with that
  // prompt back in its composer. "Whole conversation" copies everything and starts with an empty composer.
  const fork = async (session: SessionRow) => {
    const ref = server()
    if (!ref) return
    try {
      await ref.data.session.message.sync(session.id)
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("fork.failed") })
      return
    }
    const prompts = ref.data.session.message
      .list(session.id)
      .flatMap((message) => (message.type === "user" && message.text ? [message] : []))
      .reverse()
    const choice = await ctx.dialogs.select<string>({
      title: ctx.t("fork.title"),
      placeholder: ctx.t("fork.placeholder"),
      options: [
        { title: ctx.t("fork.all"), value: WHOLE_CONVERSATION },
        ...prompts.map((message) => ({
          title: message.text.replace(/\s+/g, " ").slice(0, 200),
          description: new Date(message.time.created).toLocaleString(undefined, {
            dateStyle: "short",
            timeStyle: "short",
          }),
          value: message.id,
        })),
      ],
    })
    if (choice === undefined) return
    const prompt = prompts.find((message) => message.id === choice)?.text
    const pending = ctx.toast.show({
      variant: "loading",
      title: ctx.t("fork.running"),
      persistent: true,
    })
    try {
      const forked = await ref.client.session.fork({
        sessionID: session.id,
        before: choice === WHOLE_CONVERSATION ? undefined : choice,
      })
      ctx.tabs.open({ server: SERVER, id: forked.id }, { focus: true })
      if (prompt) whenRouted(forked.id, () => ctx.screen.current()?.composer.setText(prompt))
      scheduleLoad(false)
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("fork.failed") })
    } finally {
      pending.dismiss()
    }
  }

  const setArchived = (sessionID: string, archived: boolean) =>
    server()
      ?.client.session.update({ sessionID, archived })
      .then(() => scheduleLoad(false))

  // Session order within a folder as the sidebar lists it: locally pinned first, then by the Session order setting.
  const folderOrder = (directory: string) => {
    const inFolder = (sessions() ?? [])
      .filter((session) => session.directory === directory && !pinnedGlobally(session.id))
      .sort(sessionOrder)
    return [
      ...inFolder.filter((session) => pinnedLocally(session.id)),
      ...inFolder.filter((session) => !pinnedLocally(session.id)),
    ]
  }

  // Sessions this window showed, most recent last, for going back to the previous one after an archive.
  const visited: string[] = []
  // The session shown before the latest switch, with the history as it was then: OpenCode's own archive closes the
  // session's tab, so its archive event arrives after the view has already moved on.
  let lastSwitch: { from: string | undefined; history: string[]; at: number } | undefined
  let shown: string | undefined
  createEffect(() => {
    const id = activeID()
    if (id === shown) return
    lastSwitch = { from: shown, history: [...visited], at: Date.now() }
    shown = id
    if (!id) return
    const index = visited.indexOf(id)
    if (index !== -1) visited.splice(index, 1)
    visited.push(id)
    if (visited.length > 50) visited.shift()
  })

  // Archiving the open session goes where the setting says: the session open before it, or the one below it in the
  // folder; failing that, a neighbour in the folder, else a new session there. Or it stays put.
  // Where to go once `session` is archived, worked out while it is still listed.
  // `skip` is a deleted folder, which the previous session must not be in.
  const previousSession = (session: SessionRow, history: readonly string[], skip?: string) => {
    if (stores.afterArchive.value.go !== "previous") return undefined
    const listed = new Set((sessions() ?? []).filter((row) => row.directory !== skip).map((row) => row.id))
    return [...history].reverse().find((id) => id !== session.id && listed.has(id))
  }
  const leaveTarget = (session: SessionRow, history: readonly string[] = visited) => {
    const order = folderOrder(session.directory)
    const index = order.findIndex((row) => row.id === session.id)
    const neighbour =
      index === -1 ? order.at(0) : (order.at(index + 1) ?? (index > 0 ? order.at(index - 1) : undefined))
    return {
      stay: stores.afterArchive.value.go === "stay",
      target: previousSession(session, history) ?? neighbour?.id,
      elsewhere: previousSession(session, history, session.directory),
    }
  }
  // The folders the server lists for each project whose worktrees changed.
  const folders = new Map<string, Promise<string[] | undefined>>()
  // The main folder of the session's project, if the session's own folder was deleted.
  const replacement = async ({ projectID, directory }: SessionRow) => {
    const client = server()?.client
    const known = await folders.get(projectID)
    if (!client || !known || known.includes(directory)) return undefined
    const main = (await client.project.list()).find((project) => project.id === projectID)?.canonical
    if (!main || main === directory) return undefined
    // A folder inside a checkout isn't listed either.
    const { states } = await loomRpc(client).gitState({ directories: [directory], fresh: true })
    return states.length ? undefined : main
  }
  // A subagent's page belongs to the session above it, whose archive closes both.
  const isIn = (page: string | undefined, id: string) =>
    page === id || (!!page && server()?.data.session.root(page) === id)
  const showing = (id: string) => isIn(activeID(), id)
  const leftJustNow = (id: string) =>
    !!lastSwitch && isIn(lastSwitch.from, id) && Date.now() - lastSwitch.at < CLOSED_TAB_WINDOW_MS
  const leave = (session: SessionRow, plan: ReturnType<typeof leaveTarget>) => {
    if (plan.stay) return
    const go = (main?: string) => {
      const target = main ? plan.elsewhere : plan.target
      if (target) openSession(target)
      else if (main) void newSession(main)
      else void newSession(session.directory, { skip: session.id })
    }
    if (!folders.has(session.projectID)) return go()
    void replacement(session)
      .catch(() => undefined)
      .then((main) => {
        // The app may close the tab and show another during the wait.
        if (showing(session.id) || leftJustNow(session.id)) go(main)
      })
  }

  // Archives started here move on themselves; others (the app's ⌘⇧S, another window) are caught by the event.
  const archivingHere = new Set<string>()
  createKeyed(
    () => server()?.data,
    (data) => {
      onCleanup(() => folders.clear())
      onCleanup(
        data.on("worktree.updated", ({ data: { projectID } }) => {
          const listing = server()?.client.worktree.list({ projectID })
          if (!listing) return
          folders.set(
            projectID,
            listing.then(
              (list) => list.map((worktree) => worktree.directory),
              () => undefined,
            ),
          )
        }),
      )
      onCleanup(
        data.on("session.archived", (event) => {
          const id = event.data.sessionID
          if (archivingHere.has(id)) return
          const session = (sessions() ?? []).find((row) => row.id === id)
          if (!session) return
          const history = showing(id) ? visited : leftJustNow(id) ? lastSwitch?.history : undefined
          if (history) leave(session, leaveTarget(session, history))
        }),
      )
    },
  )

  const archiveRunning = new Set<string>()
  const archive = async (session: SessionRow) => {
    if (archiveRunning.has(session.id)) return
    const plan = leaveTarget(session)
    const hadTab = ctx.tabs.list().some((tab) => tab.session?.id === session.id)
    archivingHere.add(session.id)
    archiveRunning.add(session.id)
    try {
      await setArchived(session.id, true)
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("archive.failed") })
      return
    } finally {
      archiveRunning.delete(session.id)
      setTimeout(() => archivingHere.delete(session.id), 5_000)
    }
    if (showing(session.id)) leave(session, plan)
    ctx.toast.show({
      title: ctx.t("archive.done", { title: session.title }),
      actions: [
        {
          label: ctx.t("archive.undo"),
          run: () =>
            void setArchived(session.id, false)?.then(
              () => {
                // Archiving closed the tab; cleared here first so the unarchive event can't race the reopen.
                markArchived(session.id, false)
                if (hadTab) ctx.tabs.open({ server: SERVER, id: session.id })
              },
              () =>
                ctx.toast.show({
                  variant: "error",
                  title: ctx.t("unarchive.failed"),
                }),
            ),
        },
      ],
    })
  }

  const whenRouted = (sessionID: string, run: () => void) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (ctx.sessions.current()?.id === sessionID) {
        clearInterval(timer)
        run()
      } else if (Date.now() - started > 5000) clearInterval(timer)
    }, 50)
  }
  return {
    archive,
    archivingHere,
    backFromMoveStep,
    finishMove,
    fork,
    move,
    moveOpenedPopup,
    moveStep,
    setArchived,
    setMoveOpenedPopup,
    setMoveStep,
    visited,
    whenRouted,
  }
}
