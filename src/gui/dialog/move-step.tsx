import { activityMeta, activityTitle } from "./folder-activity"
import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createMemo, createSignal, For, onMount, Show } from "solid-js"
import type { FolderGroup } from "../../folder-groups"
import { basename, FOLDER_NAMES } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import { ScrollingText } from "../scrolling-text"
import type { ProjectRow, SessionRow } from "../session-types"

export type MoveStepDeps = {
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
  EmptyState: (props: { children: JSX.Element; actions?: JSX.Element }) => JSX.Element
  finishMove: (session: SessionRow, directory?: string) => Promise<void>
  folderActivity: Accessor<Map<string, { count: number; latest: number }>>
  folderMatches: (directory: string, needle: string) => boolean
  gitDirectories: Accessor<string[]>
  groupFor: (directory: string) => FolderGroup | undefined
  labelNow: Accessor<number>
  projects: Accessor<ProjectRow[]>
  sessions: Accessor<SessionRow[] | undefined>
  stores: GuiStores
  ui: Ui
}

export function createMoveStep(deps: MoveStepDeps) {
  const {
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
  } = deps

  // Lists folders like the New tab: the session's own folder first (disabled), then its project's, then the rest.
  const MoveStep = (props: { session: SessionRow; end?: JSX.Element }) => {
    const [search, setSearch] = createSignal("")
    const folders = createMemo(() => {
      const needle = search().trim().toLowerCase()
      const activity = folderActivity()
      const source = props.session.directory
      const own = new Set([
        ...(projects().find((project) => project.id === props.session.projectID)?.directories ?? []),
        ...(sessions() ?? []).flatMap((row) => (row.projectID === props.session.projectID ? [row.directory] : [])),
      ])
      return gitDirectories()
        .filter((directory) => !needle || folderMatches(directory, needle))
        .sort(
          (a, b) =>
            Number(b === source) - Number(a === source) ||
            Number(own.has(b)) - Number(own.has(a)) ||
            (activity.get(b)?.latest ?? 0) - (activity.get(a)?.latest ?? 0) ||
            FOLDER_NAMES.compare(basename(a), basename(b)) ||
            a.localeCompare(b),
        )
    })
    let root: HTMLDivElement | undefined
    onMount(() => requestAnimationFrame(() => root?.querySelector<HTMLInputElement>(".wts-search input")?.focus()))
    return (
      <div class="wts" ref={root}>
        <div class="wla-step-head">
          <ui.IconButton
            icon="chevron-left"
            size="small"
            variant="ghost-muted"
            label={ctx.t("aliases.back")}
            onClick={backFromMoveStep}
          />
          <span class="wla-step-title">{ctx.t("move.title", { title: props.session.title })}</span>
          <span class="wts-tabs-end">{props.end}</span>
        </div>
        <div class="wts-search">
          <ui.TextInput
            type="search"
            label={ctx.t("dialog.searchFolders")}
            placeholder={ctx.t("dialog.searchFolders")}
            value={search()}
            onInput={setSearch}
            autofocus
          />
        </div>
        <Show
          when={folders().length > 0}
          fallback={
            <EmptyState actions={<Show when={search().trim()}>{<ClearSearch set={setSearch} />}</Show>}>
              {ctx.t("dialog.noFolders")}
            </EmptyState>
          }
        >
          <div class="wts-list wts-active-list" role="listbox" aria-label={ctx.t("dialog.searchFolders")}>
            <Show
              when={
                !search().trim() &&
                projects().some(
                  (p) => p.id === props.session.projectID && p.directories.includes(props.session.directory),
                )
              }
            >
              <button
                type="button"
                role="option"
                class="wts-row wts-new-row wts-move-row"
                data-wts-key="new"
                title={ctx.t("move.explain")}
                onClick={() => void finishMove(props.session)}
              >
                <ui.Icon name="plus" size="small" />
                {ctx.t("move.new")}
              </button>
            </Show>
            <For each={folders()}>
              {(directory) => {
                const activity = () => folderActivity().get(directory)
                const current = () => directory === props.session.directory
                return (
                  <button
                    type="button"
                    role="option"
                    class="wts-row wts-new-row wts-move-row"
                    data-wts-key={directory}
                    data-color={groupFor(directory)?.color}
                    disabled={current()}
                    title={directory}
                    onClick={() => void finishMove(props.session, directory)}
                  >
                    <ui.Icon name="folder" size="small" class="wts-folder-icon" />
                    <span class="wts-stack">
                      <ScrollingText text={basename(directory)} />
                      <Show when={stores.branchLine.value.shown && branch(directory)}>
                        {(name) => (
                          <span class="wts-meta">
                            <BranchPrIcon directory={directory} />
                            <ScrollingText text={name()} class="wts-subtext wts-branch" />
                          </span>
                        )}
                      </Show>
                    </span>
                    <span
                      class="wts-muted wts-move-meta"
                      title={current() ? undefined : activityTitle(ctx, activity(), labelNow())}
                    >
                      {current() ? ctx.t("move.current") : activityMeta(activity(), labelNow())}
                    </span>
                  </button>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    )
  }
  return MoveStep
}
