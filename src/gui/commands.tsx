import { Command, MenuItem } from "@opencode/plugin/gui"
import type { Setter } from "solid-js"
import { onCleanup } from "solid-js"
import type { createChangesWiring } from "./changes/changes-wiring"
import type { createContextMenu } from "./context-menu"
import type { createHints } from "./dialog/hints"
import type { createMessageSearch } from "./dialog/message-search"
import type { createPopup } from "./dialog/popup"
import type { GuiContext, GuiStores, LoomClient } from "./plugin-context"
import { PR_LINK } from "./prs/pr-links"

export type addCommandsDeps = {
  ctx: GuiContext
  currentDialog: ReturnType<typeof createPopup>["currentDialog"]
  gitChanges: ReturnType<typeof createChangesWiring>["gitChanges"]
  gitRpc: () => LoomClient | undefined
  menu: ReturnType<typeof createContextMenu>["menu"]
  openDialog: ReturnType<typeof createPopup>["openDialog"]
  setDialogTab: ReturnType<typeof createHints>["setDialogTab"]
  setDialogTabSignal: ReturnType<typeof createHints>["setDialogTabSignal"]
  setPrQuery: Setter<string>
  showMessageSearch: (text?: string) => void
  stores: GuiStores
  visibleTabs: ReturnType<typeof createMessageSearch>["visibleTabs"]
}

export function addCommands(deps: addCommandsDeps) {
  const {
    ctx,
    currentDialog,
    gitChanges,
    gitRpc,
    menu,
    openDialog,
    setDialogTab,
    setDialogTabSignal,
    setPrQuery,
    showMessageSearch,
    stores,
    visibleTabs,
  } = deps

  ctx.add(MenuItem, (): MenuItem => {
    const session = ctx.sessions.current()
    return {
      menu: "session.panel",
      id: "changes",
      title: ctx.t("changes.title"),
      icon: "review",
      opened: !!session && ctx.layout.state(gitChanges.panelKey, session) !== "closed",
      run: () => {
        if (session) ctx.layout.open(gitChanges.panelKey, session)
      },
    }
  })

  ctx.add(Command, (): Command => ({
    id: "toggle",
    title: ctx.t("command.toggle"),
    group: ctx.t("title"),
    section: "navigation",
    bind: "mod+shift+e",
    run: () => openDialog(),
  }))

  // Opens the PRs tab for a pasted link; a PR link already on the clipboard (say, copied from chat) replaces the
  // search. The macOS Quick Action presses this shortcut after copying the link, so keep the two in step.
  ctx.add(Command, (): Command => ({
    id: "review-pr",
    title: ctx.t("command.reviewPr"),
    group: ctx.t("title"),
    section: "navigation",
    bind: "mod+alt+shift+e",
    run: () => {
      if (!currentDialog()) openDialog("prs")
      else if (visibleTabs().includes("prs")) setDialogTab("prs")
      else setDialogTabSignal({ tab: "prs", direct: true })
      // The app can refuse a clipboard read just after the window comes forward, as it does when the Quick
      // Action presses this shortcut, so the server reads it first. It only can on macOS.
      void (async () => {
        const server = await gitRpc()
          ?.readClipboard({})
          .catch(() => "")
        const text =
          typeof server === "string" && PR_LINK.test(server)
            ? server
            : // oxlint-disable-next-line typescript/no-unnecessary-condition -- there is no clipboard API outside secure contexts
              await navigator.clipboard?.readText().catch(() => "")
        if (text && PR_LINK.test(text)) setPrQuery(text.trim())
      })()
    },
  }))
  ctx.add(Command, (): Command => ({
    id: "search-messages",
    title: ctx.t("command.searchMessages"),
    group: ctx.t("title"),
    section: "navigation",
    run: () => showMessageSearch(),
  }))

  // Shares OpenCode's Search sessions shortcut by default. The shortcut belongs to the sidebar only while its search
  // box is on screen; otherwise the command declines it and OpenCode's own search runs.
  const sidebarSearchInput = () => {
    const input = document.querySelector<HTMLInputElement>(".wts-left[data-ready] .wts-search input")
    return input && input.offsetParent !== null ? input : undefined
  }
  const focusSidebarSearch = () => {
    const input = sidebarSearchInput()
    if (!input) return false
    input.focus()
    input.select()
  }
  ctx.add(Command, (): Command => ({
    id: "search-sidebar",
    title: ctx.t("command.searchSidebar"),
    group: ctx.t("title"),
    section: "navigation",
    bind: "mod+shift+f",
    enabled: stores.left.value.mode !== "off",
    run: focusSidebarSearch,
  }))
  // Both commands sit on the same keys and OpenCode runs whichever it registered first, so the sidebar's takes the
  // key on the window, before OpenCode's keymap sees it.
  const sidebarSearchKey = (event: KeyboardEvent) => {
    if (event.isComposing || currentDialog() || stores.left.value.mode === "off") return
    if (!ctx.keybinds.matches(`${ctx.id}.search-sidebar`, event)) return
    if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return
    if (focusSidebarSearch() === false) return
    event.preventDefault()
    event.stopPropagation()
  }
  window.addEventListener("keydown", sidebarSearchKey, true)
  onCleanup(() => window.removeEventListener("keydown", sidebarSearchKey, true))

  // Shift+Tab also opens the pop-up, except where it still has a job: moving back through form fields, and inside
  // dialogs, menus and lists. The message box and plain page focus are taken over; the open pop-up cycles its tabs.
  const shiftTab = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.isComposing || currentDialog() || menu() || !stores.shiftTab.value.enabled) return
    const target = event.target instanceof Element ? event.target : undefined
    if (target?.closest('input, select, textarea, [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"]'))
      return
    event.preventDefault()
    event.stopPropagation()
    openDialog()
  }
  document.addEventListener("keydown", shiftTab, true)
  onCleanup(() => document.removeEventListener("keydown", shiftTab, true))
}
