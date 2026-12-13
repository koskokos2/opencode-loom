import type { Accessor } from "solid-js"
import type { createChangesWiring } from "../changes/changes-wiring"
import type { MenuEntry } from "../menu-types"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { SessionRow } from "../session-types"
import type { createGrouping } from "./grouping"
import type { createSessionMarks } from "./session-marks"

export type SessionMenuDeps = {
  archive: (session: SessionRow) => Promise<void>
  ctx: GuiContext
  fork: (session: SessionRow) => Promise<void>
  markRead: ReturnType<typeof createSessionMarks>["markRead"]
  move: (session: SessionRow) => void
  rename: ReturnType<typeof createSessionMarks>["rename"]
  sessionMatches: ReturnType<typeof createGrouping>["sessionMatches"]
  sessions: Accessor<SessionRow[] | undefined>
  setMarked: ReturnType<typeof createSessionMarks>["setMarked"]
  showChanges: ReturnType<typeof createChangesWiring>["showChanges"]
  stores: GuiStores
  unread: ReturnType<typeof createSessionMarks>["unread"]
}

export function createSessionMenu(deps: SessionMenuDeps) {
  const {
    archive,
    ctx,
    fork,
    markRead,
    move,
    rename,
    sessionMatches,
    sessions,
    setMarked,
    showChanges,
    stores,
    unread,
  } = deps
  const pinnedLocally = (id: string) => stores.pins.value.local.includes(id)
  const pinnedGlobally = (id: string) => stores.pins.value.global.includes(id)
  const setPin = (id: string, scope: "local" | "global" | undefined) =>
    stores.pins.update((draft) => {
      for (const list of [draft.local, draft.global]) {
        const index = list.indexOf(id)
        if (index !== -1) list.splice(index, 1)
      }
      if (scope) draft[scope].push(id)
      return undefined
    })
  const pinsFor = (needle: string) =>
    (sessions() ?? [])
      .filter((session) => pinnedGlobally(session.id))
      .filter((session) => sessionMatches(session, needle))
      .sort((a, b) => b.updated - a.updated)

  const sessionMenu = (session: SessionRow): MenuEntry[] => [
    unread(session)
      ? { label: ctx.t("markRead"), run: () => markRead(session) }
      : {
          label: ctx.t("markUnread"),
          run: () => setMarked(session.id, true),
        },
    "separator",
    { label: ctx.t("rename"), run: () => void rename(session) },
    { label: ctx.t("move"), run: () => move(session) },
    { label: ctx.t("fork"), run: () => void fork(session) },
    {
      label: ctx.t("changes"),
      run: () => void showChanges({ sessionID: session.id, working: true }),
    },
    "separator",
    pinnedLocally(session.id)
      ? { label: ctx.t("unpin"), run: () => setPin(session.id, undefined) }
      : { label: ctx.t("pin"), run: () => setPin(session.id, "local") },
    pinnedGlobally(session.id)
      ? {
          label: ctx.t("unpinGlobal"),
          run: () => setPin(session.id, undefined),
        }
      : {
          label: ctx.t("pinGlobal"),
          run: () => setPin(session.id, "global"),
        },
    "separator",
    { label: ctx.t("archive"), run: () => void archive(session) },
  ]

  const hiddenFolders = () => stores.folders.value.hidden
  const setHidden = (directory: string, value: boolean) =>
    stores.folders.update((draft) => {
      const index = draft.hidden.indexOf(directory)
      if (value && index === -1) draft.hidden.push(directory)
      if (!value && index !== -1) draft.hidden.splice(index, 1)
      return undefined
    })
  return { hiddenFolders, pinnedGlobally, pinnedLocally, pinsFor, sessionMenu, setHidden, setPin }
}
