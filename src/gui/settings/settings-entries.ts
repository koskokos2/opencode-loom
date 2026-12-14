import type { GuiContext } from "../plugin-context"

export type SettingsEntriesDeps = {
  changelogUpdated: () => string
  ctx: GuiContext
}

export function createSettingsEntries(deps: SettingsEntriesDeps) {
  const { changelogUpdated, ctx } = deps

  const settingsEntries = [
    {
      id: "diagnostics",
      title: ctx.t("diagnostics.title"),
      description: ctx.t("diagnostics.description"),
      keywords: "diagnostics performance requests queue status sidebar compatibility",
    },
    {
      id: "changelog",
      title: ctx.t("settings.changelog"),
      description: changelogUpdated(),
      keywords: "changelog what's new release notes updates version history loom",
    },
    {
      id: "left-mode",
      title: ctx.t("settings.leftMode"),
      description: ctx.t("settings.leftModeDescription"),
      keywords: "left sidebar show hide replace session list loom",
    },
    {
      id: "popup-shortcut",
      title: ctx.t("settings.shortcut"),
      description: ctx.t("settings.shortcutDescription"),
      keywords: "sessions pop-up hotkey keybind cmd shift e loom",
    },
    {
      id: "popup-tab",
      title: ctx.t("settings.popupTab"),
      description: ctx.t("settings.popupTabDescription"),
      keywords: "sessions pop-up tab opens all active last loom",
    },
    {
      id: "shift-tab",
      title: ctx.t("settings.shiftTab"),
      description: ctx.t("settings.shiftTabDescription"),
      keywords: "shift tab hotkey keybind sessions pop-up loom",
    },
    ...(ctx.desktop?.os === "macos"
      ? [
          {
            id: "quick-action",
            title: ctx.t("settings.quickAction"),
            description: ctx.t("settings.quickActionDescription"),
            keywords: "quick action services menu right-click slack browser pull request pr link review macos loom",
          },
        ]
      : []),
    {
      id: "background-fetch",
      title: ctx.t("settings.fetch"),
      description: ctx.t("settings.fetchDescription"),
      keywords: "git fetch background remote pull incoming ssh loom",
    },
    {
      id: "git-file-watcher",
      title: ctx.t("settings.gitWatcher"),
      description: ctx.t("settings.gitWatcherDescription"),
      keywords: "git fsmonitor file watcher status refresh interval untracked cache",
    },
    {
      id: "repo-maintenance",
      title: ctx.t("maintenance.setting"),
      description: ctx.t("maintenance.settingDescription"),
      keywords: "git maintenance gc prune cleanup branches stashes performance warning mute reminder loom",
    },
    {
      id: "agent-prs",
      title: ctx.t("settings.agentPrs"),
      description: ctx.t("settings.agentPrsDescription"),
      keywords: "pull request pr panel agent create open automatic suggest pill gh loom",
    },
    {
      id: "sprint-prs",
      title: ctx.t("settings.sprintPrs"),
      description: ctx.t("settings.sprintPrsDescription"),
      keywords: "linear sprint cycle tickets issues pull request pr mcp team loom",
    },
    {
      id: "linear-account",
      title: ctx.t("settings.linearAccount"),
      description: ctx.t("settings.linearAccountDescription"),
      keywords: "linear account sign in login oauth mcp auth credential api key loom",
    },
    {
      id: "linear-teams",
      title: ctx.t("settings.linearTeams"),
      description: ctx.t("settings.linearTeamsDescription"),
      keywords: "linear teams sprint cycle hide show filter tickets loom",
    },
    {
      id: "polish-button",
      title: ctx.t("settings.polish"),
      description: ctx.t("settings.polishDescription"),
      keywords: "polish writing grammar wand undo",
    },
    {
      id: "marquee",
      title: ctx.t("settings.marquee"),
      description: ctx.t("settings.marqueeDescription"),
      keywords: "scroll marquee long names tooltip hover animation loom",
    },
    {
      id: "layout",
      title: ctx.t("settings.layout"),
      description: ctx.t("settings.layoutDescription"),
      keywords: "session list flat folders grouped recent layout loom",
    },
    {
      id: "branch-line",
      title: ctx.t("settings.branchLine"),
      description: ctx.t("settings.branchLineDescription"),
      keywords: "git branch folder show hide loom",
    },
    {
      id: "git-line",
      title: ctx.t("settings.gitLine"),
      description: ctx.t("settings.gitLineDescription"),
      keywords: "git counts pull push changes ahead behind base dot folder loom",
    },
    {
      id: "strip-style",
      title: ctx.t("settings.stripStyle"),
      description: ctx.t("settings.stripStyleDescription"),
      keywords: "activity strip style marks counts numbers off show hide waiting running unread pr status sidebar loom",
    },
    {
      id: "search-clear",
      title: ctx.t("settings.searchClear"),
      description: ctx.t("settings.searchClearDescription"),
      keywords: "sidebar search clear reset filter query delay seconds keep loom",
    },
    {
      id: "agent-preview",
      title: ctx.t("agent.setting"),
      description: ctx.t("agent.description"),
      keywords: "agent activity hover preview session progress loom",
    },
    {
      id: "activity-time",
      title: ctx.t("settings.activityTime"),
      description: ctx.t("settings.activityTimeDescription"),
      keywords: "last activity time age updated timestamp sidebar show hide loom",
    },
    {
      id: "folder-size",
      title: ctx.t("settings.folderSize"),
      description: ctx.t("settings.folderSizeDescription"),
      keywords: "folder name font size text larger smaller sidebar loom",
    },
    {
      id: "folder-order",
      title: ctx.t("settings.folderOrder"),
      description: ctx.t("settings.folderOrderDescription"),
      keywords: "folder order sort alphabetical recent activity loom",
    },
    {
      id: "group-suggestions",
      title: ctx.t("settings.groupSuggestions"),
      description: ctx.t("settings.groupSuggestionsDescription"),
      keywords: "folder group suggest branch worktree repo loom",
    },
    {
      id: "session-order",
      title: ctx.t("settings.sessionOrder"),
      description: ctx.t("settings.sessionOrderDescription"),
      keywords: "session order sort status waiting running unread recent activity within folder loom",
    },
    {
      id: "per-folder",
      title: ctx.t("settings.perFolder"),
      description: ctx.t("settings.perFolderDescription"),
      keywords: "sessions per folder show more count limit loom",
    },
    ...(ctx.desktop
      ? [
          {
            id: "open-in",
            title: ctx.t("settings.openIn"),
            description: ctx.t("settings.openInDescription"),
            keywords: "open in cursor vscode webstorm zed sublime editor terminal finder explorer folder loom",
          },
        ]
      : []),
    {
      id: "after-archive",
      title: ctx.t("settings.afterArchive"),
      description: ctx.t("settings.afterArchiveDescription"),
      keywords: "archive next previous stay session loom",
    },
    {
      id: "model-picker",
      title: ctx.t("settings.modelPicker"),
      description: ctx.t("settings.modelPickerDescription"),
      keywords: "model picker new session alias loom",
    },
    {
      id: "model-aliases",
      title: ctx.t("aliases.title"),
      description: ctx.t("aliases.description"),
      keywords: "model alias review coding reasoning variant loom",
    },
    {
      id: "hidden-folders",
      title: ctx.t("hidden.title"),
      description: ctx.t("hidden.description"),
      keywords: "hide show folder worktree loom",
    },
    {
      id: "agent-prompts",
      title: ctx.t("prompts.title"),
      description: ctx.t("prompts.description"),
      keywords: "agent prompt instructions explain fix ask ci conflicts commit message draft customize loom",
    },
  ]
  return settingsEntries
}
