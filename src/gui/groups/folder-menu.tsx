import type { Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, onCleanup } from "solid-js"
import { addToGroup, type FolderGroup, groupSuggestions, removeGroup, withoutMembers } from "../../folder-groups"
import { groupIconSvg } from "../../group-icons"
import type { createChangesWiring } from "../changes/changes-wiring"
import type { createBaseState } from "../git/base-state"
import type { createGitState } from "../git/git-state"
import type { createMergeAndDiscard } from "../git/merge-discard"
import type { MenuEntry } from "../menu-types"
import type { createOpenInApp } from "../open-in-app"
import { basename, GROUP_KEY_PREFIX } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { createBranchPrs } from "../prs/branch-prs"
import type { createReviewFlow } from "../review/review-flow"
import type { ProjectRow, SessionRow } from "../session-types"
import type { createGrouping } from "../sidebar/grouping"
import type { createSessionMenu } from "../sidebar/session-menu"
import { createGroupDialog } from "./group-dialog"

export type FolderMenuDeps = {
  baseState: ReturnType<typeof createBaseState>["baseState"]
  branch: ReturnType<typeof createBranchPrs>["branch"]
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  copyText: ReturnType<typeof createMergeAndDiscard>["copyText"]
  gitActivity: ReturnType<typeof createMergeAndDiscard>["gitActivity"]
  ctx: GuiContext
  deleteWorktree: (directory: string) => Promise<void>
  desktopApps: ReturnType<typeof createOpenInApp>["desktopApps"]
  discardChanges: ReturnType<typeof createMergeAndDiscard>["discardChanges"]
  folderGroups: ReturnType<typeof createGrouping>["folderGroups"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  groupFor: ReturnType<typeof createGrouping>["groupFor"]
  linkedWorktree: (directory: string) => ProjectRow | undefined
  mergeBase: ReturnType<typeof createMergeAndDiscard>["mergeBase"]
  openInApp: ReturnType<typeof createOpenInApp>["openInApp"]
  projects: Accessor<ProjectRow[]>
  pull: (directory: string) => Promise<void>
  push: (directory: string) => void
  reviewPr: ReturnType<typeof createReviewFlow>["reviewPr"]
  selectedOpenApp: ReturnType<typeof createOpenInApp>["selectedOpenApp"]
  sessions: Accessor<SessionRow[] | undefined>
  setFolderGroups: ReturnType<typeof createGrouping>["setFolderGroups"]
  setHidden: ReturnType<typeof createSessionMenu>["setHidden"]
  showChanges: ReturnType<typeof createChangesWiring>["showChanges"]
  stores: GuiStores
  switchBranch: (directory: string) => Promise<void>
  ui: Ui
}

export function createFolderMenu(deps: FolderMenuDeps) {
  const {
    baseState,
    branch,
    branchPr,
    copyText,
    ctx,
    deleteWorktree,
    desktopApps,
    discardChanges,
    folderGroups,
    gitDirectories,
    gitStates,
    groupFor,
    linkedWorktree,
    mergeBase,
    openInApp,
    projects,
    pull,
    push,
    reviewPr,
    selectedOpenApp,
    sessions,
    setFolderGroups,
    setHidden,
    showChanges,
    stores,
    switchBranch,
    ui,
  } = deps
  // Holding the menu's alternate key (⌥ on macOS, Shift elsewhere) swaps entries that have an `alt` for it.
  const folderMenu = (directory: string): MenuEntry[] => {
    const base = baseState(directory)
    const app = selectedOpenApp()
    const fileManager = desktopApps.find((item) => item.reveal)
    const pr = branchPr(directory)
    return [
      {
        label: ctx.t("changes"),
        run: () => void showChanges({ directory, working: true }),
        // Enabled whatever the sidebar's last check said; it checks again before discarding anything.
        alt: { label: ctx.t("folder.discard"), run: () => void discardChanges(directory) },
      },
      {
        label: ctx.t("review.menu"),
        run: () => void reviewPr(directory),
        alt: {
          label: ctx.t("folder.copyPrLink"),
          disabled: !pr,
          run: () => pr && copyText(pr.url, ctx.t("folder.copiedPrLink")),
        },
      },
      // With the file manager picked as the Open in app, Reveal already covers it.
      ...(app && !app.reveal && ctx.desktop
        ? [{ label: ctx.t("openIn.menu", { app: app.label }), run: () => void openInApp(directory, app) }]
        : []),
      ...(fileManager && ctx.desktop
        ? [
            {
              label: ctx.t("revealIn.menu", { app: fileManager.label }),
              run: () => void openInApp(directory, fileManager),
              alt: { label: ctx.t("folder.copyPath"), run: () => copyText(directory, ctx.t("folder.copiedPath")) },
            },
          ]
        : []),
      "separator",
      { label: ctx.t("git.pull"), run: () => void pull(directory) },
      { label: ctx.t("git.push"), run: () => push(directory) },
      ...(base
        ? [
            {
              label: ctx.t("git.mergeBase", { base: base.label }),
              count: base.count,
              disabled: !base.count,
              run: () => void mergeBase(directory, base),
              alt: {
                label: ctx.t("git.rebaseBase", { base: base.label }),
                count: base.count,
                disabled: !base.count,
                run: () => void mergeBase(directory, base, true),
              },
            },
          ]
        : []),
      { label: ctx.t("git.switch"), run: () => void switchBranch(directory) },
      { label: ctx.t("activity.title"), run: () => deps.gitActivity(directory) },
      "separator",
      groupFor(directory)
        ? {
            label: ctx.t("group.remove"),
            run: () => setFolderGroups(withoutMembers(folderGroups(), [directory])),
          }
        : { label: ctx.t("group.add"), run: () => void addFolderToGroup(directory) },
      { label: ctx.t("hideFolder"), run: () => setHidden(directory, true) },
      ...(linkedWorktree(directory)
        ? [{ label: ctx.t("worktree.delete"), run: () => void deleteWorktree(directory) }]
        : []),
    ]
  }

  // The repository a folder is a checkout of: its project, as OpenCode groups worktrees.
  const repoOf = (directory: string) =>
    projects().find((project) => project.directories.includes(directory))?.id ??
    (sessions() ?? []).find((session) => session.directory === directory)?.projectID ??
    directory
  // Visible ungrouped folders from different repos on the same non-default branch, by branch, leaving out `dismissed`.
  const sameBranchFolders = (dismissed: readonly string[]) =>
    groupSuggestions(
      gitDirectories().map((directory) => ({
        directory,
        repo: repoOf(directory),
        branch: branch(directory),
        base: gitStates()[directory]?.base,
        upstream: gitStates()[directory]?.upstream,
      })),
      folderGroups(),
      dismissed,
    )
  const suggestedGroups = createMemo(() => sameBranchFolders(stores.groupSuggestions.value.dismissed))
  const dismissGroupSuggestion = (branchName: string) =>
    stores.groupSuggestions.update((draft) => {
      if (!draft.dismissed.includes(branchName)) draft.dismissed.push(branchName)
      return undefined
    })

  // Right-click › Add to group: the folders on the same branch first, then existing groups, then a group of its own.
  const addFolderToGroup = async (directory: string) => {
    const current = branch(directory)
    const sameBranch = current
      ? (sameBranchFolders([]).find((item) => item.branch === current)?.directories ?? []).filter(
          (other) => other !== directory,
        )
      : []
    const choice = await ctx.dialogs.select<string>({
      title: ctx.t("group.addTitle", { folder: basename(directory) }),
      options: [
        ...(current && sameBranch.length > 0
          ? [
              {
                title: ctx.t("group.newWith", { folders: sameBranch.map(basename).join(", ") }),
                description: ctx.t("group.newWithDescription", { branch: current }),
                value: "same",
              },
            ]
          : []),
        ...[...folderGroups()]
          .sort((a, b) => b.created - a.created)
          .map((group) => ({
            title: group.name,
            description: ctx.plural("group.folders", group.members.length),
            value: GROUP_KEY_PREFIX + group.id,
          })),
        { title: ctx.t("group.new"), value: "new" },
      ],
    })
    if (!choice) return
    if (choice.startsWith(GROUP_KEY_PREFIX))
      return setFolderGroups(addToGroup(folderGroups(), choice.slice(GROUP_KEY_PREFIX.length), [directory]))
    openGroupDialog({ directories: choice === "same" ? [directory, ...sameBranch] : [directory] })
  }

  const groupMenu = (group: FolderGroup): MenuEntry[] => [
    { label: ctx.t("group.edit"), run: () => openGroupDialog({ group }) },
    { label: ctx.t("group.ungroup"), run: () => setFolderGroups(removeGroup(folderGroups(), group.id)) },
  ]
  // A deleted group's collapsed state goes with it.
  createEffect(() => {
    // Before both stores load, the groups read as none and every saved key would look stale.
    if (!stores.folderGroups.ready() || !stores.tree.ready()) return
    const ids = new Set(folderGroups().map((group) => group.id))
    const stale = stores.tree.value.collapsed.filter(
      (key) => key.startsWith(GROUP_KEY_PREFIX) && !ids.has(key.slice(GROUP_KEY_PREFIX.length)),
    )
    if (stale.length === 0) return
    stores.tree.update((draft) => {
      for (let index = draft.collapsed.length - 1; index >= 0; index--)
        if (stale.includes(draft.collapsed[index])) draft.collapsed.splice(index, 1)
      return undefined
    })
  })

  const GroupIconSvg = (props: { name?: string; class?: string }) => (
    <span class={props.class ?? "wts-group-svg"} aria-hidden="true" innerHTML={groupIconSvg(props.name) ?? ""} />
  )

  // Creates a group of `directories`, or edits `group`: name, colour and an optional icon.
  // Marks a scrolling list with data-fade-start / data-fade-end while there's more to scroll that way.
  const fadeEdges = (axis: "x" | "y") => (el: HTMLElement) => {
    const update = () => {
      const [at, total, shown] =
        axis === "x"
          ? [el.scrollLeft, el.scrollWidth, el.clientWidth]
          : [el.scrollTop, el.scrollHeight, el.clientHeight]
      el.toggleAttribute("data-fade-start", at > 1)
      el.toggleAttribute("data-fade-end", at + shown < total - 1)
    }
    el.addEventListener("scroll", update, { passive: true })
    const resized = new ResizeObserver(update)
    resized.observe(el)
    const changed = new MutationObserver(update)
    changed.observe(el, { childList: true, subtree: true })
    onCleanup(() => {
      resized.disconnect()
      changed.disconnect()
    })
    requestAnimationFrame(update)
  }
  const openGroupDialog = createGroupDialog({
    branch,
    ctx,
    fadeEdges,
    folderGroups,
    GroupIconSvg,
    setFolderGroups,
    ui,
  })
  return { dismissGroupSuggestion, folderMenu, GroupIconSvg, groupMenu, openGroupDialog, suggestedGroups }
}
