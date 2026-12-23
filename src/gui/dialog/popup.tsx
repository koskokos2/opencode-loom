import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createEffect, createMemo, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { createAliases } from "../../aliases"
import type { Lane } from "../../requests"
import type { PullRequests } from "../../rpc/github-types"
import type { createContextMenu } from "../context-menu"
import type { createGitState } from "../git/git-state"
import type { createLinearAccount } from "../linear/linear-account"
import { basename } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { PrView, ReviewTarget } from "../pr-types"
import type { createBranchPrs } from "../prs/branch-prs"
import type { createPrList } from "../prs/pr-list"
import { PRS_REFRESH_MS } from "../prs/refresh"
import type { createReviewFlow } from "../review/review-flow"
import type { createInbox } from "./inbox"
import type { createMoves } from "../sessions/moves"
import type { createFilterState } from "../sidebar/filter-state"
import type { createSidebarSearch } from "../sidebar/search"
import type { createTree } from "../sidebar/tree"
import { DIALOG_TABS } from "../stores"
import type { DialogTab } from "./dialog-types"
import type { createHints } from "./hints"
import { POPUP_HINT_USES } from "./hints"
import type { createNewSessionFlow } from "./new-session"
import type { createQueries } from "./queries"
import { createRowHighlight } from "./row-highlight"

// Rows PageUp and PageDown move the pop-up's highlight.
const PAGE_ROWS = 8

export type PopupDeps = {
  Palette: () => JSX.Element
  inbox: ReturnType<typeof createInbox>
  aliases: ReturnType<typeof createAliases>
  aliasFolder: ReturnType<typeof createNewSessionFlow>["aliasFolder"]
  aliasOpenedPopup: ReturnType<typeof createNewSessionFlow>["aliasOpenedPopup"]
  aliasSource: ReturnType<typeof createNewSessionFlow>["aliasSource"]
  backFromMoveStep: ReturnType<typeof createMoves>["backFromMoveStep"]
  backFromPrStep: ReturnType<typeof createReviewFlow>["backFromPrStep"]
  backFromReviewStep: ReturnType<typeof createReviewFlow>["backFromReviewStep"]
  branchPrsOff: ReturnType<typeof createBranchPrs>["branchPrsOff"]
  ctx: GuiContext
  dialogQuery: Accessor<string>
  dialogSelection: ReturnType<typeof createHints>["dialogSelection"]
  dialogTab: ReturnType<typeof createHints>["dialogTab"]
  endPrStep: () => void
  endReviewStep: (target: ReviewTarget | undefined) => void
  finishWithAlias: ReturnType<typeof createNewSessionFlow>["finishWithAlias"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  HintFooter: ReturnType<typeof createHints>["HintFooter"]
  KeyHints: ReturnType<typeof createHints>["KeyHints"]
  loadPrs: (lane?: Lane) => Promise<void>
  makeSearch: ReturnType<typeof createSidebarSearch>["makeSearch"]
  menu: ReturnType<typeof createContextMenu>["menu"]
  MessageSearch: (props: { onPick?: () => void }) => JSX.Element
  messageScope: ReturnType<typeof createQueries>["messageScope"]
  moveOpenedPopup: ReturnType<typeof createMoves>["moveOpenedPopup"]
  moveStep: ReturnType<typeof createMoves>["moveStep"]
  MoveStep: ReturnType<typeof createNewSessionFlow>["MoveStep"]
  NewList: ReturnType<typeof createNewSessionFlow>["NewList"]
  PrList: ReturnType<typeof createPrList>
  prs: Accessor<PullRequests | undefined>
  prSegments: ReturnType<typeof createLinearAccount>["prSegments"]
  prsLoadedAt: Accessor<number>
  prStep: ReturnType<typeof createReviewFlow>["prStep"]
  PrStep: ReturnType<typeof createReviewFlow>["PrStep"]
  prStepOpenedPopup: ReturnType<typeof createReviewFlow>["prStepOpenedPopup"]
  prView: ReturnType<typeof createLinearAccount>["prView"]
  refreshWorktrees: () => void
  rememberedChoice: ReturnType<typeof createNewSessionFlow>["rememberedChoice"]
  reviewOpenedPopup: ReturnType<typeof createReviewFlow>["reviewOpenedPopup"]
  reviewStep: ReturnType<typeof createReviewFlow>["reviewStep"]
  ReviewStep: ReturnType<typeof createReviewFlow>["ReviewStep"]
  SearchContext: ReturnType<typeof createFilterState>["SearchContext"]
  setActiveQuery: Setter<string>
  setAliasFolder: ReturnType<typeof createNewSessionFlow>["setAliasFolder"]
  setAliasOpenedPopup: ReturnType<typeof createNewSessionFlow>["setAliasOpenedPopup"]
  setAskAliasKey: ReturnType<typeof createReviewFlow>["setAskAliasKey"]
  setDialogQuery: Setter<string>
  setDialogTab: ReturnType<typeof createHints>["setDialogTab"]
  setDialogTabSignal: ReturnType<typeof createHints>["setDialogTabSignal"]
  setMenuFromKeyboard: ReturnType<typeof createContextMenu>["setMenuFromKeyboard"]
  setMessageScope: Setter<string>
  setMessagesQuery: Setter<string>
  setMoveOpenedPopup: ReturnType<typeof createMoves>["setMoveOpenedPopup"]
  setMoveStep: ReturnType<typeof createMoves>["setMoveStep"]
  setNewQuery: Setter<string>
  setNoCheckoutKey: ReturnType<typeof createReviewFlow>["setNoCheckoutKey"]
  setPrFilter: Setter<PrView>
  setPrQuery: Setter<string>
  setPrStepOpenedPopup: ReturnType<typeof createReviewFlow>["setPrStepOpenedPopup"]
  setReviewOpenedPopup: ReturnType<typeof createReviewFlow>["setReviewOpenedPopup"]
  stores: GuiStores
  tabQuery: ReturnType<typeof createHints>["tabQuery"]
  TabVisibility: ReturnType<typeof createHints>["TabVisibility"]
  Tree: ReturnType<typeof createTree>
  ui: Ui
  visibleTabs: Accessor<("active" | "prs" | "new" | "all" | "messages")[]>
}

export function createPopup(deps: () => PopupDeps) {
  let dialog: { close(): void } | undefined
  const currentDialog = () => dialog
  // `tab` opens on that tab regardless of the Opens on setting.
  const openDialog = (requestedTab?: DialogTab) => {
    const {
      inbox,
      Palette,
      aliases,
      aliasFolder,
      aliasOpenedPopup,
      aliasSource,
      backFromMoveStep,
      backFromPrStep,
      backFromReviewStep,
      branchPrsOff,
      ctx,
      dialogQuery,
      dialogSelection,
      dialogTab,
      endPrStep,
      endReviewStep,
      finishWithAlias,
      gitDirectories,
      HintFooter,
      KeyHints,
      loadPrs,
      makeSearch,
      menu,
      MessageSearch,
      messageScope,
      moveOpenedPopup,
      moveStep,
      MoveStep,
      NewList,
      PrList,
      prs,
      prSegments,
      prsLoadedAt,
      prStep,
      PrStep,
      prStepOpenedPopup,
      prView,
      refreshWorktrees,
      rememberedChoice,
      reviewOpenedPopup,
      reviewStep,
      ReviewStep,
      SearchContext,
      setActiveQuery,
      setAliasFolder,
      setAliasOpenedPopup,
      setAskAliasKey,
      setDialogQuery,
      setDialogTab,
      setDialogTabSignal,
      setMenuFromKeyboard,
      setMessageScope,
      setMessagesQuery,
      setMoveOpenedPopup,
      setMoveStep,
      setNewQuery,
      setNoCheckoutKey,
      setPrFilter,
      setPrQuery,
      setPrStepOpenedPopup,
      setReviewOpenedPopup,
      stores,
      tabQuery,
      TabVisibility,
      Tree,
      ui,
      visibleTabs,
    } = deps()
    if (dialog) return dialog.close()
    setDialogQuery("")
    setActiveQuery("")
    setNewQuery("")
    setPrQuery("")
    setMessagesQuery("")
    // A project chosen for history search is forgotten, so a later search doesn't stay narrowed to it unnoticed.
    setMessageScope("all")
    refreshWorktrees()
    const start = stores.popupTab.value.open
    const preferred =
      start === "last" ? stores.popupLast.value.tab : start === "active" && inbox.visible().length ? "active" : "all"
    setDialogTabSignal(
      requestedTab
        ? { tab: requestedTab, direct: !visibleTabs().includes(requestedTab) }
        : { tab: visibleTabs().includes(preferred) ? preferred : visibleTabs()[0] },
    )
    // Keeps the PRs tab's count current without visiting it, at most once per PRS_REFRESH_MS, and only while gh
    // works (the branch PR icons find out at startup).
    const ghWorks = prs()?.status === "ok" || (prs() === undefined && !branchPrsOff())
    if (ghWorks && gitDirectories().length > 0 && Date.now() - prsLoadedAt() > PRS_REFRESH_MS)
      void loadPrs("background")
    dialog = ctx.dialogs.open((handle) => {
      // Built per opening, so the pop-up's grouped list isn't kept current while it's closed.
      const dialogSearch = makeSearch(dialogQuery, setDialogQuery, false)
      let usedKeyboard = false
      let visibilityDialog: { close(): void } | undefined
      const openTabVisibility = () => {
        visibilityDialog ??= ctx.dialogs.open(() => {
          onCleanup(() => (visibilityDialog = undefined))
          return <TabVisibility />
        })
      }
      onCleanup(() => {
        dialog = undefined
        visibilityDialog?.close()
        setAliasOpenedPopup(false)
        setAliasFolder(undefined)
        setReviewOpenedPopup(false)
        endReviewStep(undefined)
        setPrStepOpenedPopup(false)
        endPrStep()
        setMoveOpenedPopup(false)
        setMoveStep(undefined)
        const uses = stores.popupHints.value.uses
        if (usedKeyboard && uses < POPUP_HINT_USES) stores.popupHints.set({ uses: uses + 1 })
      })
      let root: HTMLDivElement | undefined
      const consume = (event: KeyboardEvent) => {
        event.preventDefault()
        event.stopPropagation()
        usedKeyboard = true
      }
      // Rename, Fork and confirmations open as dialogs stacked on the pop-up; keys aimed at them are theirs.
      const elsewhere = (event: Event) => {
        const owner = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null
        return !!owner && !!root && !owner.contains(root)
      }
      // The app handles Escape on the window before these handlers, except inside [data-owns-escape]. The pop-up
      // claims it while a row's menu is open, while the alias step can go back, and while the search has text.
      const ownsEscape = () =>
        menu() !== undefined ||
        (moveStep()
          ? !moveOpenedPopup()
          : reviewStep()
            ? !reviewOpenedPopup()
            : prStep()
              ? !prStepOpenedPopup()
              : aliasFolder()
                ? !aliasOpenedPopup()
                : tabQuery(dialogTab())[0]().length > 0)

      const moveTab = (direction: -1 | 1) => {
        const tabs = visibleTabs()
        const current = tabs.indexOf(dialogTab())
        const next =
          current < 0 ? (direction === 1 ? 0 : tabs.length - 1) : (current + tabs.length + direction) % tabs.length
        setDialogTab(tabs[next])
      }
      // Tab and Shift+Tab switch between the pop-up's tabs instead of moving focus; Cmd/Ctrl+1–5 jump to one.
      const cycleTabs = (event: KeyboardEvent) => {
        if (event.isComposing || elsewhere(event)) return
        // Cmd/Ctrl+W closes the whole pop-up, even from a row's menu or the alias step.
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "w") {
          consume(event)
          return handle.close()
        }
        if (menu()) return
        if (event.key === "Escape") {
          if (moveStep()) {
            consume(event)
            return backFromMoveStep()
          }
          if (reviewStep()) {
            consume(event)
            return backFromReviewStep()
          }
          if (prStep()) {
            consume(event)
            return backFromPrStep()
          }
          if (aliasFolder()) {
            consume(event)
            if (aliasOpenedPopup()) return handle.close()
            return setAliasFolder(undefined)
          }
          const [query, set] = tabQuery(dialogTab())
          if (!query()) return
          consume(event)
          set("")
          return
        }
        if (aliasFolder() || reviewStep() || prStep() || moveStep()) return
        if (event.key === "F6" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          consume(event)
          if (!event.repeat) openTabVisibility()
          return
        }
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && /^[1-5]$/.test(event.key)) {
          consume(event)
          setDialogTab(DIALOG_TABS[Number(event.key) - 1])
          return
        }
        if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey) return
        consume(event)
        moveTab(event.shiftKey ? -1 : 1)
      }
      document.addEventListener("keydown", cycleTabs, true)
      onCleanup(() => document.removeEventListener("keydown", cycleTabs, true))

      // Enter acts like a click on the highlighted row; so does Space while the search is empty.
      const buttonOf = (element: HTMLElement) =>
        element instanceof HTMLButtonElement ? element : element.querySelector<HTMLElement>(".wts-worktree-toggle")
      const row = createRowHighlight(
        () => root,
        (element, held) =>
          buttonOf(element)?.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, ...held }),
          ),
      )
      const MOVES: Partial<Record<string, number>> = {
        ArrowDown: 1,
        ArrowUp: -1,
        PageDown: PAGE_ROWS,
        PageUp: -PAGE_ROWS,
        Home: -Infinity,
        End: Infinity,
      }
      let fromKeys = false
      const navigate = (event: KeyboardEvent) => {
        // A held Enter repeats without the modifiers once those are released.
        if (event.repeat && event.key === "Enter" && row.waiting()) return consume(event)
        row.stay()
        if (menu() || event.isComposing || elsewhere(event)) return
        row.settle()
        const highlighted = row.current()
        const menuKey =
          (event.shiftKey && event.key === "F10") ||
          event.key === "ContextMenu" ||
          ((event.metaKey || event.ctrlKey) && event.key === ".")
        if (menuKey && highlighted) {
          consume(event)
          const rect = highlighted.getBoundingClientRect()
          setMenuFromKeyboard(true)
          fromKeys = true
          highlighted.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 24,
              clientY: rect.bottom,
            }),
          )
          fromKeys = false
          setMenuFromKeyboard(false)
          return
        }
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
          const search = root?.querySelector<HTMLInputElement>(".wts-search input")
          if (!search) return
          consume(event)
          search.focus()
          search.select()
          return
        }
        if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "Enter")) return
        if (event.target instanceof Element && event.target.closest(".wts-tabs-end")) return
        const field = event.target instanceof HTMLInputElement ? event.target : undefined
        // ⌥↵ in a search box with a message toggle flips the toggle rather than opening the highlighted row.
        if (event.altKey && field?.closest("[data-wts-message-toggle]")) return
        const move = MOVES[event.key]
        if (move !== undefined) {
          // Home and End keep moving the caret in a search that has text.
          if (!Number.isFinite(move) && field?.value) return
          const list = row.rows()
          if (list.length === 0) return
          consume(event)
          const last = list.length - 1
          const next = row.position(list, move) + move
          const wrapped = Math.abs(move) === 1 ? (next + list.length) % list.length : next
          row.highlight(list[Math.max(0, Math.min(last, wrapped))], "keys")
          return
        }
        // On the PRs tab, Left and Right first move through its lists, then on to the next tab.
        const segments = prSegments()
        const at = segments.indexOf(prView())
        const toward =
          event.key === "ArrowLeft" ? segments[at - 1] : event.key === "ArrowRight" ? segments[at + 1] : undefined
        if (
          toward &&
          !field?.value &&
          dialogTab() === "prs" &&
          !aliasFolder() &&
          !reviewStep() &&
          !prStep() &&
          !moveStep()
        ) {
          consume(event)
          setPrFilter(toward)
          return
        }
        // A highlight left by the pointer doesn't take Left and Right away from switching tabs.
        if (
          (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
          row.source() !== "keys" &&
          !aliasFolder() &&
          !reviewStep() &&
          !prStep() &&
          !moveStep()
        ) {
          if (field?.value) return
          consume(event)
          moveTab(event.key === "ArrowLeft" ? -1 : 1)
          return
        }
        // The rows of the last search stay on screen until the next one is answered, so Enter waits for that answer.
        if (event.key === "Enter" && (highlighted ? row.source() === "first" : field) && row.pending()) {
          consume(event)
          row.openFirst(event)
          return
        }
        if (!highlighted) return
        // Space types into the search unless a key or the pointer moved the highlight; Enter always takes it.
        if (event.key === "Enter" || (event.key === " " && !field?.value && row.source() !== "first")) {
          consume(event)
          if (row.unseen()) return
          // ⌥ may have gone down before the pop-up was listening for it.
          if (event.key === "Enter") setAskAliasKey(event.altKey)
          buttonOf(highlighted)?.click()
        }
      }
      const typed = (event: Event) => {
        if (elsewhere(event)) return
        const input = event.target
        if (!(input instanceof HTMLInputElement) || input.type === "checkbox" || !root?.contains(input)) return
        row.restart()
      }
      const listChanged = new MutationObserver(row.listChanged)
      onMount(() => {
        if (root) listChanged.observe(root, { childList: true, subtree: true })
      })
      onCleanup(() => listChanged.disconnect())
      const pointed = (event: PointerEvent) => row.pointed(event, !!menu())
      const clicked = (event: MouseEvent) => {
        if (!fromKeys) row.clicked(event)
      }
      // ⇧ or ⌥ held on its own previews opening without checkout; typing (a capital letter, ⇧⇥) drops the preview
      // so the list doesn't flicker, while moving and Enter keep it.
      const NO_CHECKOUT_KEEPS = new Set(["Enter", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"])
      const modifiers = (event: KeyboardEvent) => {
        if (elsewhere(event)) return
        // An open menu uses ⌥ to show its alternate entries.
        if (menu()) return released()
        if (event.key === "Shift" || event.key === "Alt") {
          setAskAliasKey(event.altKey)
          return setNoCheckoutKey(event.type === "keydown" || event.shiftKey || event.altKey)
        }
        if (event.type === "keydown" && !NO_CHECKOUT_KEEPS.has(event.key)) released()
      }
      const released = () => {
        setNoCheckoutKey(false)
        setAskAliasKey(false)
      }
      document.addEventListener("keydown", navigate, true)
      document.addEventListener("input", typed, true)
      document.addEventListener("click", clicked, true)
      document.addEventListener("contextmenu", clicked, true)
      document.addEventListener("scroll", row.scrolled, true)
      document.addEventListener("keydown", modifiers, true)
      document.addEventListener("keyup", modifiers, true)
      window.addEventListener("blur", released)
      onCleanup(() => {
        row.dispose()
        cancelAnimationFrame(focusFrame)
        document.removeEventListener("keydown", navigate, true)
        document.removeEventListener("input", typed, true)
        document.removeEventListener("click", clicked, true)
        document.removeEventListener("contextmenu", clicked, true)
        document.removeEventListener("scroll", row.scrolled, true)
        document.removeEventListener("keydown", modifiers, true)
        document.removeEventListener("keyup", modifiers, true)
        window.removeEventListener("blur", released)
        released()
      })
      // Each tab has its own search box, so switching tabs (or leaving the alias step) puts the caret in the new one,
      // unless focus has moved to a dialog stacked on top.
      let focusFrame = 0
      const focusSearch = () => {
        cancelAnimationFrame(focusFrame)
        focusFrame = requestAnimationFrame(() => {
          const active = document.activeElement
          const owner = active instanceof Element ? active.closest('[role="dialog"]') : null
          if (owner && root && !owner.contains(root)) return
          root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()
        })
      }
      let shownTab = dialogTab()
      let shownStep: unknown
      // What the person chose to list. The PR and History lists have their own switches within a tab.
      const listing = createMemo(() =>
        JSON.stringify([tabQuery(dialogTab())[0](), dialogSearch.messages(), prView(), messageScope()]),
      )
      createEffect(() => {
        const { tab, direct } = dialogSelection()
        const tabs = visibleTabs()
        if (!tabs.includes(tab) && !direct) return setDialogTab(tabs[0])
        if (direct && tabs.includes(tab)) return setDialogTabSignal({ tab })
        const step = moveStep() ?? aliasFolder() ?? reviewStep() ?? prStep()
        listing()
        if (tab !== shownTab || (shownStep && !step)) focusSearch()
        row.restart()
        shownTab = tab
        shownStep = step
      })
      return (
        <ui.Dialog title={ctx.t("title")} size="fit">
          <SearchContext.Provider value={dialogSearch}>
            <div class="wts-dialog" ref={root} data-owns-escape={ownsEscape() ? "" : undefined} onPointerMove={pointed}>
              <Show
                when={moveStep()}
                keyed
                fallback={
                  <Show
                    when={reviewStep()}
                    fallback={
                      <Show
                        when={prStep()}
                        fallback={
                          <Show
                            when={aliasFolder()}
                            fallback={
                              <>
                                <div class="wts-tabs">
                                  <div class="wts-tablist" role="tablist" aria-label={ctx.t("title")}>
                                    <For
                                      each={DIALOG_TABS.filter(
                                        (tab) => visibleTabs().includes(tab) || dialogTab() === tab,
                                      )}
                                    >
                                      {(tab) => (
                                        <button
                                          type="button"
                                          role="tab"
                                          id={`wts-tab-${tab}`}
                                          class="wts-tab"
                                          aria-selected={dialogTab() === tab}
                                          aria-controls="wts-tabpanel"
                                          tabIndex={dialogTab() === tab ? 0 : -1}
                                          onClick={() => setDialogTab(tab)}
                                        >
                                          {ctx.t(`dialog.${tab}`)}
                                          <Show when={tab === "active" && inbox.count()}>
                                            {(count) => (
                                              <span
                                                class="wts-tab-count"
                                                aria-label={ctx.plural("dialog.tabCount.active", count())}
                                              >
                                                {count()}
                                              </span>
                                            )}
                                          </Show>
                                        </button>
                                      )}
                                    </For>
                                  </div>
                                  <span class="wts-tabs-end">
                                    <KeyHints />
                                    <ui.Tooltip placement="bottom" value={ctx.t("dialog.tabVisibility")} keys={["F6"]}>
                                      <ui.IconButton
                                        icon="eye"
                                        size="small"
                                        variant="ghost-muted"
                                        label={ctx.t("dialog.tabVisibility")}
                                        onClick={openTabVisibility}
                                      />
                                    </ui.Tooltip>
                                  </span>
                                </div>
                                <div
                                  class="wts-tabpanel"
                                  id="wts-tabpanel"
                                  role="tabpanel"
                                  aria-labelledby={`wts-tab-${dialogTab()}`}
                                >
                                  <Switch>
                                    <Match when={dialogTab() === "all"}>
                                      <Tree flat onPick={handle.close} Results={Palette} />
                                    </Match>
                                    <Match when={dialogTab() === "active"}>
                                      <inbox.List
                                        onPick={handle.close}
                                        onTab={setDialogTab}
                                        loadPrs={loadPrs}
                                        prsComing={() => !branchPrsOff()}
                                      />
                                    </Match>
                                    <Match when={dialogTab() === "new"}>
                                      <NewList onPick={handle.close} />
                                    </Match>
                                    <Match when={dialogTab() === "prs"}>
                                      <PrList />
                                    </Match>
                                    <Match when={dialogTab() === "messages"}>
                                      <MessageSearch onPick={handle.close} />
                                    </Match>
                                  </Switch>
                                </div>
                              </>
                            }
                          >
                            {(folder) => (
                              <aliases.Step
                                folder={basename(folder())}
                                onBack={() => {
                                  setAliasOpenedPopup(false)
                                  setAliasFolder(undefined)
                                }}
                                onPick={(choice, remember) => {
                                  const source = aliasSource()
                                  // Unticking the box when the step was asked for over a remembered choice forgets it.
                                  if (remember || stores.rememberAlias.value[source]) {
                                    stores.rememberAlias.update((draft) => {
                                      draft[source] = remember ? aliases.encode(choice) : ""
                                    })
                                  }
                                  void finishWithAlias(folder(), choice)
                                }}
                                remembered={!!rememberedChoice(aliasSource())}
                                rememberHint={ctx.t(`aliases.rememberHint.${aliasSource()}`)}
                                end={<KeyHints />}
                              />
                            )}
                          </Show>
                        }
                      >
                        {(step) => <PrStep step={step()} end={<KeyHints />} />}
                      </Show>
                    }
                  >
                    {(step) => <ReviewStep step={step()} end={<KeyHints />} />}
                  </Show>
                }
              >
                {(session) => <MoveStep session={session} end={<KeyHints />} />}
              </Show>
              <HintFooter />
            </div>
          </SearchContext.Provider>
        </ui.Dialog>
      )
    })
  }
  return { currentDialog, openDialog }
}
