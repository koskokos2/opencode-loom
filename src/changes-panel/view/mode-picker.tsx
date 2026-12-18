import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { For, Show } from "solid-js"
import type { ChangesPanelDeps } from "../deps"
import { MODES } from "../modes"
import type { createLabels } from "./labels"
import type { createToolbar } from "./toolbar"

export type ModePickerDeps = {
  CommitOptions: ReturnType<typeof createLabels>["CommitOptions"]
  commitsOpen: ReturnType<typeof createToolbar>["commitsOpen"]
  commitView: Accessor<string | undefined>
  ctx: Context
  currentName: ReturnType<typeof createLabels>["currentName"]
  deps: ChangesPanelDeps
  fold: ReturnType<typeof createToolbar>["fold"]
  menuOpen: ReturnType<typeof createToolbar>["menuOpen"]
  ModeButton: ReturnType<typeof createLabels>["ModeButton"]
  ModeLabel: ReturnType<typeof createLabels>["ModeLabel"]
  prKey: string | undefined
  readOnly: () => boolean
  setCommitsOpen: ReturnType<typeof createToolbar>["setCommitsOpen"]
  setCommitView: Setter<string | undefined>
  setMenuOpen: ReturnType<typeof createToolbar>["setMenuOpen"]
  setModeEl: (element: HTMLDivElement) => HTMLDivElement
  setTurnView: Setter<boolean>
  setWorkMode: Setter<"all" | "unstaged" | "staged">
  TurnLabel: ReturnType<typeof createLabels>["TurnLabel"]
  turnView: Accessor<boolean>
  ui: Ui
  workMode: Accessor<"all" | "unstaged" | "staged">
}

export function createModePicker(input: ModePickerDeps) {
  const {
    CommitOptions,
    commitsOpen,
    commitView,
    ctx,
    currentName,
    deps,
    fold,
    menuOpen,
    ModeButton,
    ModeLabel,
    prKey,
    setCommitsOpen,
    setCommitView,
    setMenuOpen,
    setModeEl,
    setTurnView,
    setWorkMode,
    TurnLabel,
    turnView,
    ui,
    workMode,
  } = input

  const ModePicker = () => (
    <div class="wcp-mode" ref={setModeEl}>
      <Show when={fold() >= 3} fallback={<ModeButton />}>
        <ui.Tooltip value={currentName()}>
          <ModeButton />
        </ui.Tooltip>
      </Show>
      <Show when={menuOpen()}>
        <div class="wcp-mode-menu" role="menu">
          <Show when={!prKey} fallback={<CommitOptions />}>
            <For each={MODES}>
              {(value) => (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={!turnView() && !commitView() && workMode() === value}
                  class="wcp-mode-option"
                  onPointerEnter={() => setCommitsOpen(false)}
                  onClick={() => {
                    setWorkMode(value)
                    setCommitView(undefined)
                    setTurnView(false)
                    setMenuOpen(false)
                  }}
                >
                  <ModeLabel value={value} />
                  <span class="wcp-spacer" />
                  <Show when={!turnView() && !commitView() && workMode() === value}>
                    <ui.Icon name="check-small" size="small" />
                  </Show>
                </button>
              )}
            </For>
            <Show when={deps.lastTurn}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={turnView()}
                class="wcp-mode-option"
                title={ctx.t("changes.mode.turnHint")}
                onPointerEnter={() => setCommitsOpen(false)}
                onClick={() => {
                  setCommitView(undefined)
                  setTurnView(true)
                  setMenuOpen(false)
                }}
              >
                <TurnLabel />
                <span class="wcp-spacer" />
                <Show when={turnView()}>
                  <ui.Icon name="check-small" size="small" />
                </Show>
              </button>
            </Show>
            <div class="wcp-commits-item">
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={commitsOpen()}
                class="wcp-mode-option"
                classList={{ "wcp-open": commitsOpen() }}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse") setCommitsOpen(true)
                }}
                onClick={(event) => setCommitsOpen(event.detail > 0 || !commitsOpen())}
              >
                <ui.Icon name={deps.icons.commit} size="small" class="wcp-mode-icon" />
                <span class="wcp-mode-name">{ctx.t("changes.commits")}</span>
                <span class="wcp-spacer" />
                <Show when={commitView()}>
                  <ui.Icon name="check-small" size="small" />
                </Show>
                <ui.Icon name="chevron-right" size="small" class="wcp-chevron" />
              </button>
              <Show when={commitsOpen()}>
                <div class="wcp-mode-menu wcp-submenu" role="menu">
                  <CommitOptions />
                </div>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
  return ModePicker
}
