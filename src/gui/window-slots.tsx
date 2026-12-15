import type { Ui } from "@opencode/plugin/gui"
import { Command, Slot, TitlebarItem } from "@opencode/plugin/gui"
import { LeftSidebarTree } from "../left-sidebar"
import type { createChangesWiring } from "./changes/changes-wiring"
import type { createPopup } from "./dialog/popup"
import type { GuiContext, GuiStores } from "./plugin-context"
import type { createSessionList } from "./sessions/session-list"
import type { createTree } from "./sidebar/tree"

export type addWindowSlotsDeps = {
  ctx: GuiContext
  expandedPanels: ReturnType<typeof createChangesWiring>["expandedPanels"]
  load: ReturnType<typeof createSessionList>["load"]
  openDialog: ReturnType<typeof createPopup>["openDialog"]
  refreshWorktrees: ReturnType<typeof createSessionList>["refreshWorktrees"]
  stores: GuiStores
  settings: { showDiagnostics: () => void }
  Tree: ReturnType<typeof createTree>
  ui: Ui
}

export function addWindowSlots(deps: addWindowSlotsDeps) {
  const { ctx, expandedPanels, load, openDialog, refreshWorktrees, stores, Tree, ui } = deps

  // Reported once per window; the built-in sidebar is already back by the time this runs.
  let sidebarErrorReported = false
  const reportSidebarError = (error: unknown) => {
    // The details go to the developer console; the toast below only says the sidebar fell back.
    // oxlint-disable-next-line no-console
    console.error("[opencode-loom] left sidebar failed", error)
    if (sidebarErrorReported) return
    sidebarErrorReported = true
    ctx.toast.show({
      variant: "error",
      title: ctx.t("left.failed"),
      description: ctx.t("left.failedDescription"),
      actions: [{ label: ctx.t("diagnostics.title"), run: () => void deps.settings.showDiagnostics() }],
    })
  }

  // Full width applies to whatever tab the side region shows, and follows the session rather than the tab.
  ctx.add(Slot, {
    at: "session.panel.end",
    render: (input) => {
      const expanded = () => expandedPanels.get(input.session.id) && ctx.layout.side.opened(input.session)
      const label = () => ctx.t(expanded() ? "panel.exitFullWidth" : "panel.fullWidth")
      return (
        <span class="wts-panel-expand" data-expanded={expanded() ? "" : undefined}>
          <ui.Tooltip placement="bottom" value={label()}>
            <ui.IconButton
              icon={expanded() ? ctx.icons.collapseH : ctx.icons.expandH}
              size="large"
              variant="ghost-muted"
              label={label()}
              onClick={() => expandedPanels.set(input.session.id, !expanded())}
            />
          </ui.Tooltip>
        </span>
      )
    },
  })

  // The header button keeps focus after a click, so without this only Enter on that button toggles it again.
  ctx.add(Command, (): Command => {
    const session = ctx.sessions.current()
    const opened = !!session && ctx.layout.side.opened(session)
    const expanded = opened && expandedPanels.get(session.id)
    return {
      id: "full-width",
      title: ctx.t(expanded ? "panel.exitFullWidth" : "panel.fullWidth"),
      group: ctx.t("title"),
      section: "session",
      bind: "mod+shift+enter",
      enabled: opened,
      run: () => {
        if (session) expandedPanels.set(session.id, !expanded)
      },
    }
  })

  ctx.add(Slot, {
    at: "window.bottom",
    render: () => (
      <LeftSidebarTree mode={stores.left.value.mode} hideNav={stores.nav.value.hidden} onError={reportSidebarError}>
        <Tree flat />
      </LeftSidebarTree>
    ),
  })

  ctx.add(Command, () => ({
    id: "toggle-nav",
    title: ctx.t(stores.nav.value.hidden ? "command.nav.show" : "command.nav.hide"),
    group: ctx.t("title"),
    run: () => stores.nav.set({ hidden: !stores.nav.value.hidden }),
  }))

  ctx.add(Command, () => ({
    id: "hidden-folders",
    title: ctx.t("command.hidden"),
    group: ctx.t("title"),
    run: () => ctx.layout.settings("settings"),
  }))

  ctx.add(Command, () => ({
    id: "left-sidebar",
    title: ctx.t(stores.left.value.mode === "off" ? "command.leftShow" : "command.leftHide"),
    group: ctx.t("title"),
    run: () => stores.left.set({ mode: stores.left.value.mode === "off" ? "replace" : "off" }),
  }))

  // Drafts and Home get a Sessions button; sessions and the Settings screen don't need one.
  ctx.add(TitlebarItem, (): TitlebarItem | undefined =>
    ctx.sessions.current() || ctx.router.path().startsWith("/settings")
      ? undefined
      : {
          id: "tree",
          label: ctx.t("title"),
          icon: "sessions-stack",
          run: openDialog,
        },
  )

  ctx.add(Command, () => ({
    id: "refresh",
    title: ctx.t("command.refresh"),
    group: ctx.t("title"),
    run: () => {
      refreshWorktrees()
      void load(true)
    },
  }))
}
