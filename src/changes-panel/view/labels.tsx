import type { Context, IconName, Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createMemo, For, Show, untrack } from "solid-js"
import type { BranchCommits, ChangedFile } from "../../rpc/git-types"
import type { ChangesPanelDeps } from "../deps"
import { BRANCH_TAIL } from "../layout"
import { type CommitView, MODE_ICONS, type WorkMode } from "../modes"
import type { createFileList } from "./files"

export type LabelsDeps = {
  commits: Accessor<BranchCommits | undefined>
  commitView: Accessor<string | undefined>
  ctx: Context
  deps: ChangesPanelDeps
  filesVersion: Accessor<number>
  fold: Accessor<number>
  menuOpen: Accessor<boolean>
  remote: () => boolean
  remoteFiles: { loaded: boolean; files: ChangedFile[]; headSha?: string; truncated: boolean }
  setCommitView: Setter<string | undefined>
  setMenuOpen: Setter<boolean>
  totals: ReturnType<typeof createFileList>["totals"]
  turnFiles: { loaded: boolean; files: ChangedFile[] }
  turnView: Accessor<boolean>
  ui: Ui
  workMode: Accessor<"unstaged" | "staged" | "all">
}

export function createLabels(input: LabelsDeps) {
  const {
    commits,
    commitView,
    ctx,
    deps,
    filesVersion,
    fold,
    menuOpen,
    remote,
    remoteFiles,
    setCommitView,
    setMenuOpen,
    totals,
    turnFiles,
    turnView,
    ui,
    workMode,
  } = input

  const Label = (labelProps: { icon: IconName; name: string; added: number; deleted: number }) => (
    <>
      <ui.Icon name={labelProps.icon} size="small" class="wcp-mode-icon" />
      <span class="wcp-mode-name">{labelProps.name}</span>
      <Show when={labelProps.added}>
        <span class="wcp-added">+{labelProps.added}</span>
      </Show>
      <Show when={labelProps.deleted}>
        <span class="wcp-deleted">−{labelProps.deleted}</span>
      </Show>
    </>
  )
  const ModeLabel = (labelProps: { value: WorkMode }) => (
    <Label
      icon={MODE_ICONS[labelProps.value]}
      name={ctx.t(`changes.mode.${labelProps.value}`)}
      added={totals(labelProps.value).added}
      deleted={totals(labelProps.value).deleted}
    />
  )
  const commitOf = (sha: string) => commits()?.commits.find((entry) => entry.sha === sha)
  const viewedCommit = () => {
    const view = commitView()
    return view && view !== "all" ? commitOf(view) : undefined
  }
  const turnTotals = createMemo(() => {
    void filesVersion()
    return untrack(() =>
      turnFiles.files.reduce(
        (sum, file) => ({ added: sum.added + file.stagedAdded, deleted: sum.deleted + file.stagedDeleted }),
        { added: 0, deleted: 0 },
      ),
    )
  })
  const TurnLabel = () => (
    <Label icon="brain" name={ctx.t("changes.mode.turn")} added={turnTotals().added} deleted={turnTotals().deleted} />
  )
  const CurrentLabel = () => (
    <Show when={!turnView()} fallback={<TurnLabel />}>
      <CurrentGitLabel />
    </Show>
  )
  const remoteTotals = createMemo(() => {
    void filesVersion()
    return untrack(() =>
      remoteFiles.files.reduce(
        (sum, file) => ({ added: sum.added + file.stagedAdded, deleted: sum.deleted + file.stagedDeleted }),
        { added: 0, deleted: 0 },
      ),
    )
  })
  const allTotals = () =>
    remote() ? remoteTotals() : { added: commits()?.added ?? 0, deleted: commits()?.deleted ?? 0 }
  const CurrentGitLabel = () => (
    <Show when={commitView()} fallback={<ModeLabel value={workMode()} />}>
      <Label
        icon={deps.icons.commit}
        name={viewedCommit()?.subject ?? ctx.t("changes.allCommits")}
        added={viewedCommit()?.added ?? allTotals().added}
        deleted={viewedCommit()?.deleted ?? allTotals().deleted}
      />
    </Show>
  )
  // Branch names share prefixes and differ at the end, so the start shrinks and the tail always shows.
  const BranchName = (nameProps: { name: string }) => {
    const tail = () => nameProps.name.slice(-Math.min(BRANCH_TAIL, Math.floor(nameProps.name.length / 2)))
    const head = () => nameProps.name.slice(0, nameProps.name.length - tail().length)
    return (
      <span class="wcp-branch-name" title={nameProps.name}>
        <span class="wcp-branch-start">{head()}</span>
        <span class="wcp-branch-end">{tail()}</span>
      </span>
    )
  }
  // How long ago a commit was made, such as "now", "5m", "3h" or "2d", like session times in the sidebar.
  const commitAge = (time: number) => {
    const minutes = Math.round((Date.now() - time) / 60_000)
    if (minutes < 1) return ctx.t("changes.commitNow")
    if (minutes < 60) return `${minutes}m`
    const hours = Math.round(minutes / 60)
    if (hours < 24) return `${hours}h`
    const days = Math.round(hours / 24)
    if (days < 30) return `${days}d`
    const months = Math.round(days / 30)
    return months < 12 ? `${months}mo` : `${Math.round(months / 12)}y`
  }
  const currentName = () =>
    turnView()
      ? ctx.t("changes.mode.turn")
      : commitView()
        ? (viewedCommit()?.subject ?? ctx.t("changes.allCommits"))
        : ctx.t(`changes.mode.${workMode()}`)
  const ModeButton = () => (
    <button
      type="button"
      class="wcp-mode-button"
      aria-label={ctx.t("changes.modeLabel")}
      aria-expanded={menuOpen()}
      data-compact={fold() >= 3 ? "" : undefined}
      onClick={() => setMenuOpen(!menuOpen())}
    >
      <CurrentLabel />
      <ui.Icon name="chevron-down" size="small" class="wcp-chevron" />
    </button>
  )
  const pickCommit = (view: CommitView) => {
    setCommitView(view)
    setMenuOpen(false)
  }
  const AllCommitsOption = () => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={commitView() === "all"}
      class="wcp-mode-option"
      onClick={() => pickCommit("all")}
    >
      <span class="wcp-mode-name wcp-mode-strong">{ctx.t("changes.allCommits")}</span>
      <span class="wcp-added">+{allTotals().added}</span>
      <span class="wcp-deleted">−{allTotals().deleted}</span>
      <span class="wcp-spacer" />
      <Show when={commitView() === "all"}>
        <ui.Icon name="check-small" size="small" />
      </Show>
    </button>
  )
  const CommitOptions = () => (
    <Show
      when={!remote()}
      fallback={
        <>
          <div class="wcp-menu-note">{ctx.t("changes.remoteCommits")}</div>
          <AllCommitsOption />
        </>
      }
    >
      <Show
        when={(commits()?.commits.length ?? 0) > 0}
        fallback={
          <div class="wcp-menu-note">
            {commits()?.base ? ctx.t("changes.noCommits", { base: commits()?.base ?? "" }) : ctx.t("changes.noBase")}
          </div>
        }
      >
        <Show when={commits()?.base}>
          {(base) => <div class="wcp-menu-note">{ctx.t("changes.comparedWith", { base: base() })}</div>}
        </Show>
        <AllCommitsOption />
        <div class="wcp-more-sep" role="separator" />
        <For each={commits()?.commits ?? []}>
          {(entry) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={commitView() === entry.sha}
              class="wcp-mode-option"
              title={`${entry.sha.slice(0, 10)} ${entry.subject}${
                entry.time ? `\n${new Date(entry.time).toLocaleString()}` : ""
              }`}
              onClick={() => pickCommit(entry.sha)}
            >
              <span class="wcp-commit-sha">{entry.sha.slice(0, 7)}</span>
              <span class="wcp-mode-name wcp-subject">{entry.subject}</span>
              <Show when={entry.added}>
                <span class="wcp-added">+{entry.added}</span>
              </Show>
              <Show when={entry.deleted}>
                <span class="wcp-deleted">−{entry.deleted}</span>
              </Show>
              <span class="wcp-spacer" />
              <Show when={entry.time}>{(time) => <span class="wcp-commit-age">{commitAge(time())}</span>}</Show>
              <Show when={commitView() === entry.sha}>
                <ui.Icon name="check-small" size="small" />
              </Show>
            </button>
          )}
        </For>
      </Show>
    </Show>
  )
  return { BranchName, CommitOptions, currentName, ModeButton, ModeLabel, TurnLabel, viewedCommit }
}
