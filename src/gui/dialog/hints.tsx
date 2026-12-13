import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createSignal, For, Show } from "solid-js"
import type { Hint } from "../menu-types"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { PrStepState, PrView, ReviewStepState } from "../pr-types"
import type { SessionRow } from "../session-types"
import { DIALOG_TABS } from "../stores"
import type { AliasSource, DialogTab } from "./dialog-types"

export const POPUP_HINT_USES = 3

export type HintsDeps = {
  activeQuery: Accessor<string>
  aliasFolder: Accessor<string | undefined>
  aliasOpenedPopup: Accessor<boolean>
  canAskAlias: (source: AliasSource) => boolean
  ctx: GuiContext
  dialogQuery: Accessor<string>
  isMac: boolean
  messagesQuery: Accessor<string>
  moveOpenedPopup: Accessor<boolean>
  moveStep: Accessor<SessionRow | undefined>
  newQuery: Accessor<string>
  prQuery: Accessor<string>
  prSegments: Accessor<PrView[]>
  prStep: Accessor<PrStepState | undefined>
  prStepOpenedPopup: Accessor<boolean>
  reviewOpenedPopup: Accessor<boolean>
  reviewStep: Accessor<ReviewStepState | undefined>
  setActiveQuery: Setter<string>
  setDialogQuery: Setter<string>
  setMessagesQuery: Setter<string>
  setNewQuery: Setter<string>
  setPrQuery: Setter<string>
  stores: GuiStores
  ui: Ui
  visibleTabs: Accessor<("active" | "prs" | "new" | "all" | "messages")[]>
}

export function createHints(deps: HintsDeps) {
  const {
    activeQuery,
    aliasFolder,
    aliasOpenedPopup,
    canAskAlias,
    ctx,
    dialogQuery,
    isMac,
    messagesQuery,
    moveOpenedPopup,
    moveStep,
    newQuery,
    prQuery,
    prSegments,
    prStep,
    prStepOpenedPopup,
    reviewOpenedPopup,
    reviewStep,
    setActiveQuery,
    setDialogQuery,
    setMessagesQuery,
    setNewQuery,
    setPrQuery,
    stores,
    ui,
    visibleTabs,
  } = deps

  // An optional second set of keys does the same thing, shown as "keys / other keys".
  const noCheckoutHint = (): Hint => [[isMac ? "⇧" : "Shift", "↵"], "hints.noCheckout", [isMac ? "⌥" : "Alt", "↵"]]
  // The pop-up's keyboard shortcuts: all of them in the keyboard button's tooltip, the essentials in the footer.
  const hintList = (essentials = false): Hint[] => {
    if (moveStep())
      return [
        [["↑", "↓"], "hints.move"],
        [["↵"], "hints.moveHere"],
        [["esc"], moveOpenedPopup() ? "hints.close" : "hints.back"],
      ]
    const step = reviewStep()
    if (step)
      return [
        [["↑", "↓"], "hints.move"],
        [["↵"], "hints.review"],
        ...(step.candidates.some((item) => item.onBranch) ? [] : [noCheckoutHint()]),
        [["esc"], reviewOpenedPopup() ? "hints.close" : "hints.back"],
      ]
    if (prStep())
      return [
        [["↑", "↓"], "hints.move"],
        [["↵"], "hints.choosePr"],
        [["esc"], prStepOpenedPopup() ? "hints.close" : "hints.back"],
      ]
    if (aliasFolder())
      return [
        [["↑", "↓"], "hints.move"],
        [["↵"], "hints.create"],
        [["esc"], aliasOpenedPopup() ? "hints.close" : "hints.back"],
      ]
    const tabs: Hint = [["⇥"], "hints.tabs"]
    const move: Hint = [["↑", "↓"], "hints.move"]
    const open: Hint = [["↵"], "hints.open"]
    const actions: Hint = [ctx.keybinds.keys("mod+."), "hints.menu"]
    const prFilterKeys: Hint[] =
      dialogTab() === "prs" && prSegments().length > 1 ? [[["←", "→"], "hints.prFilter"]] : []
    const askAlias: Hint[] =
      dialogTab() === "new" && canAskAlias("popup") ? [[[isMac ? "⌥" : "Alt", "↵"], "hints.askAlias"]] : []
    if (essentials) return [tabs, ...prFilterKeys, move, open, ...askAlias, actions]
    return [
      tabs,
      [[...ctx.keybinds.keys("mod+1").slice(0, -1), `1–${DIALOG_TABS.length}`], "hints.jump"],
      [["F6"], "hints.tabVisibility"],
      ...prFilterKeys,
      move,
      open,
      ...askAlias,
      actions,
      [ctx.keybinds.keys("mod+f"), "hints.search"],
      ...(dialogTab() === "all" ? [[[isMac ? "⌥" : "Alt", "↵"], "hints.messages"] as Hint] : []),
      ...(dialogTab() === "messages"
        ? ([
            [["→", "←"], "hints.preview"],
            [[isMac ? "⌥" : "Alt", "P"], "hints.scope"],
          ] as Hint[])
        : []),
      [["esc"], "hints.back"],
      [ctx.keybinds.keys("mod+w"), "hints.close"],
    ]
  }
  const HintItems = (props: { essentials?: boolean }) => (
    <For each={hintList(props.essentials)}>
      {([keys, label, other]) => (
        <span class="wts-hint">
          <ui.Keybind keys={[...keys]} />
          <Show when={other}>
            {(alternative) => (
              <>
                /<ui.Keybind keys={[...alternative()]} />
              </>
            )}
          </Show>
          {ctx.t(label)}
        </span>
      )}
    </For>
  )
  const KeyHints = () => (
    <ui.Tooltip
      placement="bottom"
      value={
        <div class="wts-hints">
          <HintItems />
        </div>
      }
    >
      <ui.IconButton icon={ctx.icons.keyboard} size="small" variant="ghost-muted" label={ctx.t("hints.title")} />
    </ui.Tooltip>
  )
  // Shown until the keyboard has been used in the pop-up POPUP_HINT_USES times, then only the tooltip remains.
  const HintFooter = () => (
    <Show when={stores.popupHints.value.uses < POPUP_HINT_USES}>
      <div class="wts-hint-footer">
        <HintItems essentials />
        <button type="button" class="wts-hint-hide" onClick={() => stores.popupHints.set({ uses: POPUP_HINT_USES })}>
          {ctx.t("hints.hide")}
        </button>
      </div>
    </Show>
  )

  const [dialogSelection, setDialogTabSignal] = createSignal<{ tab: DialogTab; direct?: boolean }>({ tab: "all" })
  const dialogTab = () => dialogSelection().tab
  const setDialogTab = (tab: DialogTab) => {
    if (!visibleTabs().includes(tab)) return
    setDialogTabSignal({ tab })
    if (stores.popupLast.value.tab !== tab) stores.popupLast.set({ tab })
  }
  const TabVisibility = () => (
    <ui.Dialog title={ctx.t("dialog.tabVisibility")} description={ctx.t("dialog.tabVisibilityDescription")}>
      <div class="wts-tab-visibility">
        <For each={DIALOG_TABS}>
          {(tab) => (
            <ui.Switch
              label={ctx.t(`dialog.${tab}`)}
              checked={visibleTabs().includes(tab)}
              disabled={visibleTabs().length === 1 && visibleTabs()[0] === tab}
              onChange={(shown) => {
                const tabs = visibleTabs()
                if (!shown && tabs.length === 1 && tabs[0] === tab) return
                stores.popupTabVisibility.set({
                  hidden: DIALOG_TABS.filter((item) => (item === tab ? !shown : !tabs.includes(item))),
                })
              }}
            />
          )}
        </For>
      </div>
    </ui.Dialog>
  )
  const tabQuery = (tab: DialogTab): [() => string, (value: string) => void] =>
    tab === "all"
      ? [dialogQuery, setDialogQuery]
      : tab === "active"
        ? [activeQuery, setActiveQuery]
        : tab === "new"
          ? [newQuery, setNewQuery]
          : tab === "prs"
            ? [prQuery, setPrQuery]
            : [messagesQuery, setMessagesQuery]
  return { dialogSelection, dialogTab, HintFooter, KeyHints, setDialogTab, setDialogTabSignal, tabQuery, TabVisibility }
}
