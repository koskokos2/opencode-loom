import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { For, Show } from "solid-js"
import type { FolderGroup } from "../../folder-groups"
import { relativeTime } from "../format"
import { basename } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import { ScrollingText } from "../scrolling-text"
import type { AliasSource } from "./dialog-types"

export type NewListDeps = {
  askAliasKey: Accessor<boolean>
  branch: (directory: string) => string | undefined
  BranchPrIcon: (props: {
    directory: string
    onPick?: () => void
    placement?: "top" | "bottom"
    showRepo?: boolean
  }) => JSX.Element
  canAskAlias: (source: AliasSource) => boolean
  ClearSearch: (props: { set: (value: string) => void }) => JSX.Element
  ctx: GuiContext
  EmptyState: (props: { children: JSX.Element; actions?: JSX.Element }) => JSX.Element
  folderActivity: Accessor<Map<string, { count: number; latest: number }>>
  groupFor: (directory: string) => FolderGroup | undefined
  labelNow: Accessor<number>
  newFolders: Accessor<string[]>
  newQuery: Accessor<string>
  pickFolder: (directory: string, close?: () => void, options?: { ask?: boolean }) => void
  setNewQuery: Setter<string>
  stores: GuiStores
  ui: Ui
}

export function createNewList(deps: NewListDeps) {
  const {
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
  } = deps

  const NewList = (props: { onPick?: () => void }) => (
    <div class="wts">
      <div class="wts-search">
        <ui.TextInput
          type="search"
          label={ctx.t("search")}
          placeholder={ctx.t("dialog.searchFolders")}
          value={newQuery()}
          onInput={setNewQuery}
        />
      </div>
      <Show
        when={newFolders().length > 0}
        fallback={
          <EmptyState actions={<Show when={newQuery().trim()}>{<ClearSearch set={setNewQuery} />}</Show>}>
            {ctx.t("dialog.noFolders")}
          </EmptyState>
        }
      >
        <div
          class="wts-list wts-active-list"
          role="listbox"
          aria-label={ctx.t("dialog.new")}
          data-wts-ask={askAliasKey() && canAskAlias("popup") ? "" : undefined}
        >
          <For each={newFolders()}>
            {(directory) => {
              const activity = () => folderActivity().get(directory)
              return (
                <button
                  type="button"
                  role="option"
                  class="wts-row wts-new-row"
                  data-color={groupFor(directory)?.color}
                  title={directory}
                  onClick={(event) => {
                    pickFolder(directory, props.onPick, { ask: event.altKey || askAliasKey() })
                  }}
                >
                  <ui.Icon name="folder" size="small" class="wts-folder-icon" />
                  <span class="wts-stack">
                    <ScrollingText text={basename(directory)} />
                    <Show when={stores.branchLine.value.shown && branch(directory)}>
                      {(current) => (
                        <span class="wts-meta">
                          <BranchPrIcon directory={directory} onPick={props.onPick} />
                          <ScrollingText text={current()} class="wts-subtext wts-branch" />
                        </span>
                      )}
                    </Show>
                  </span>
                  <span
                    class="wts-muted wts-new-meta"
                    title={
                      activity()
                        ? ctx.plural("dialog.folderSessions", activity()!.count, {
                            time: relativeTime(activity()!.latest, labelNow()),
                          })
                        : ctx.t("dialog.noSessionsYet")
                    }
                  >
                    {activity() ? `${activity()!.count} · ${relativeTime(activity()!.latest, labelNow())}` : "—"}
                  </span>
                  <ui.Icon name="plus" size="small" class="wts-new-plus" />
                  <span class="wts-muted wts-new-ask">{ctx.t("dialog.askAlias")}</span>
                </button>
              )
            }}
          </For>
        </div>
      </Show>
    </div>
  )
  return NewList
}
