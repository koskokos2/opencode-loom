import type { ServerRef, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createSignal, onCleanup } from "solid-js"
import { type AliasChoice, createAliases } from "../../aliases"
import type { FolderGroup } from "../../folder-groups"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { ReviewTarget } from "../pr-types"
import type { ProjectRow, SessionRow } from "../session-types"
import type { AliasSource, DialogTab } from "./dialog-types"
import { createMoveStep } from "./move-step"
import { createNewList } from "./new-list"

const RECENT_MODELS = 5

export type NewSessionFlowDeps = {
  askAliasKey: Accessor<boolean>
  backFromMoveStep: () => void
  branch: (directory: string) => string | undefined
  BranchPrIcon: (props: {
    directory: string
    onPick?: () => void
    placement?: "top" | "bottom"
    showRepo?: boolean
  }) => JSX.Element
  ClearSearch: (props: { set: (value: string) => void }) => JSX.Element
  ctx: GuiContext
  currentDialog: () => { close(): void } | undefined
  EmptyState: (props: { children: JSX.Element; actions?: JSX.Element }) => JSX.Element
  endReviewStep: (target: ReviewTarget | undefined) => void
  finishMove: (session: SessionRow, directory?: string) => Promise<void>
  folderActivity: Accessor<Map<string, { count: number; latest: number }>>
  folderMatches: (directory: string, needle: string) => boolean
  gitDirectories: Accessor<string[]>
  groupFor: (directory: string) => FolderGroup | undefined
  labelNow: Accessor<number>
  newFolders: Accessor<string[]>
  newQuery: Accessor<string>
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  openDialog: (tab?: DialogTab) => void
  openModelPicker: (id: string) => void
  projects: Accessor<ProjectRow[]>
  server: () => ServerRef | undefined
  sessions: Accessor<SessionRow[] | undefined>
  setMoveStep: Setter<SessionRow | undefined>
  setNewQuery: Setter<string>
  stores: GuiStores
  ui: Ui
  whenRouted: (sessionID: string, run: () => void) => void
}

export function createNewSessionFlow(deps: NewSessionFlowDeps) {
  const {
    askAliasKey,
    backFromMoveStep,
    branch,
    BranchPrIcon,
    ClearSearch,
    ctx,
    currentDialog,
    EmptyState,
    endReviewStep,
    finishMove,
    folderActivity,
    folderMatches,
    gitDirectories,
    groupFor,
    labelNow,
    newFolders,
    newQuery,
    newSession,
    openDialog,
    openModelPicker,
    projects,
    server,
    sessions,
    setMoveStep,
    setNewQuery,
    stores,
    ui,
    whenRouted,
  } = deps
  const aliases = createAliases(ctx, {
    data: () => server()?.data,
    list: () => stores.aliases.value.list,
    // The distinct models of the most recently active sessions, newest first.
    recent: () => {
      const seen = new Set<string>()
      return [...(sessions() ?? [])]
        .sort((a, b) => b.updated - a.updated)
        .flatMap((row) => {
          if (!row.model) return []
          const key = `${row.model.providerID}:${row.model.modelID}`
          if (seen.has(key)) return []
          seen.add(key)
          return [row.model]
        })
        .slice(0, RECENT_MODELS)
    },
    set: (list) => {
      stores.aliases.set({ list })
      // A deleted alias stops being remembered, so the step asks again.
      stores.rememberAlias.update((draft) => {
        for (const source of ["sidebar", "popup"] as const) {
          const value = draft[source]
          if (value.startsWith("alias:") && !list.some((alias) => `alias:${alias.id}` === value)) draft[source] = ""
        }
      })
    },
  })
  // With aliases to offer, picking a folder shows them in the pop-up before the session is created.
  const [aliasFolder, setAliasFolder] = createSignal<string>()
  // Set when the step opened the pop-up itself (from the sidebar), so Escape closes it rather than showing the tabs.
  const [aliasOpenedPopup, setAliasOpenedPopup] = createSignal(false)
  const wantsAliasStep = () => stores.afterCreate.value.do === "alias" && stores.aliases.value.list.length > 0
  // The sidebar's + and the pop-up each keep their own "don't ask again" choice.
  const aliasSource = (): AliasSource => (aliasOpenedPopup() ? "sidebar" : "popup")
  const rememberedChoice = (source: AliasSource) => {
    const value = stores.rememberAlias.value[source]
    return value ? aliases.decode(value) : undefined
  }

  // The app's own prompt autofocus yields to any element that took focus while the session loaded, so the prompt is
  // focused here too once the session shows and the pop-up has let go.
  const focusPrompt = (sessionID: string) =>
    whenRouted(sessionID, () =>
      requestAnimationFrame(() => {
        if (ctx.sessions.current()?.id === sessionID) ctx.screen.current()?.composer.focus()
      }),
    )
  // The pop-up returns focus to what had it before only while nothing outside it has focus, so parking focus on an
  // invisible element right after closing keeps the old row from ringing until the new session's prompt takes over.
  let focusSink: HTMLElement | undefined
  onCleanup(() => focusSink?.remove())
  const closeForSession = (close: (() => void) | undefined) => {
    if (!close) return
    close()
    if (!focusSink?.isConnected) {
      focusSink = document.createElement("div")
      focusSink.tabIndex = -1
      focusSink.className = "wts-focus-sink"
      document.body.append(focusSink)
    }
    focusSink.focus({ preventScroll: true })
  }
  const startSession = async (directory: string) => {
    const id = await newSession(directory)
    if (!id) return
    if (stores.afterCreate.value.do === "picker") openModelPicker(id)
    else focusPrompt(id)
  }
  // Whether `ask` would change anything for this source: the step is on and a choice skips it.
  const canAskAlias = (source: AliasSource) => wantsAliasStep() && !!rememberedChoice(source)
  // `close` closes whatever the folder was picked from, when the session is created straight away. `ask` shows the
  // alias step even when a choice has been remembered.
  const pickFolder = (directory: string, close?: () => void, options?: { ask?: boolean }) => {
    if (!wantsAliasStep()) {
      closeForSession(close)
      void startSession(directory)
      return
    }
    const remembered = options?.ask ? undefined : rememberedChoice(currentDialog() ? "popup" : "sidebar")
    if (remembered) {
      closeForSession(close)
      void finishWithAlias(directory, remembered)
      return
    }
    endReviewStep(undefined)
    setMoveStep(undefined)
    setAliasOpenedPopup(!currentDialog())
    if (!currentDialog()) openDialog()
    setAliasFolder(directory)
  }
  const finishWithAlias = async (directory: string, choice: AliasChoice) => {
    closeForSession(currentDialog() && (() => currentDialog()?.close()))
    const id = await newSession(directory)
    if (!id) return
    if (choice.type === "picker") return openModelPicker(id)
    if (choice.type === "alias") whenRouted(id, () => aliases.apply(choice.alias))
    focusPrompt(id)
  }
  const NewList = createNewList({
    askAliasKey,
    branch,
    BranchPrIcon,
    canAskAlias,
    ClearSearch,
    ctx,
    EmptyState,
    folderActivity,
    groupFor,
    labelNow,
    newFolders,
    newQuery,
    pickFolder,
    setNewQuery,
    stores,
    ui,
  })
  const MoveStep = createMoveStep({
    backFromMoveStep,
    branch,
    BranchPrIcon,
    ClearSearch,
    ctx,
    EmptyState,
    finishMove,
    folderActivity,
    folderMatches,
    gitDirectories,
    groupFor,
    labelNow,
    projects,
    sessions,
    stores,
    ui,
  })
  return {
    aliases,
    aliasFolder,
    aliasOpenedPopup,
    aliasSource,
    canAskAlias,
    finishWithAlias,
    MoveStep,
    NewList,
    pickFolder,
    rememberedChoice,
    setAliasFolder,
    setAliasOpenedPopup,
  }
}
