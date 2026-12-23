import type { DialogHandle, Ui } from "@opencode/plugin/gui"
import { SettingsPage } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createEffect, createSignal, For, Show } from "solid-js"
import { reconcile, type SetStoreFunction } from "solid-js/store"
import type { AliasChoice, createAliases } from "../../aliases"
import { EDITABLE_PROMPTS, type PromptKey } from "../../prompts"
import type { RepoHealth } from "../../rpc/git-types"
import type { AliasSource } from "../dialog/dialog-types"
import type { OpenApp } from "../open-apps"
import { basename } from "../paths"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import type { ShowKind, StripKind } from "../session-types"
import { SEARCH_CLEAR_CHOICES } from "../stores"
import { PROMPT_NAMES, PROMPT_WHERE } from "./prompt-labels"

const FOLDER_SIZES = [13, 13.5, 14, 14.5, 15, 15.5, 16, 16.5, 17, 17.5, 18] as const

export type addSettingsPageDeps = {
  aliases: ReturnType<typeof createAliases>
  automaticOpenApp: Accessor<OpenApp | undefined>
  availableOpenApps: Accessor<OpenApp[]>
  cancelSearchClear: () => void
  changelogUpdated: () => string
  cleanUpRepo: (health: RepoHealth) => void
  ctx: GuiContext
  customPrompt: (key: PromptKey) => string | undefined
  defaultChanged: (key: PromptKey) => boolean
  defaultPrompt: (key: PromptKey) => string
  gitRpc: () => LoomClient | undefined
  gitWatcherSummary: () => string
  healthSummary: (health: RepoHealth) => string
  hiddenFolders: () => readonly string[]
  installedApps: Accessor<Set<string> | undefined>
  LinearAccountRow: () => JSX.Element
  LinearTeamsRow: () => JSX.Element
  rememberedChoice: (source: AliasSource) => AliasChoice | undefined
  repoHealth: Record<string, RepoHealth | undefined>
  repoName: (repo: string) => string
  sessionStep: () => number
  setHidden: (directory: string, value: boolean) => void
  setLimits: SetStoreFunction<Record<string, number>>
  setMaintenanceMuted: (repo: string, muted: boolean) => void
  setPrompt: (key: PromptKey, text: string | undefined) => void
  setStripFilter: (kind?: StripKind) => Record<ShowKind, boolean>
  settingsEntries: { id: string; title: string; description: string; keywords: string }[]
  showChangelog: () => DialogHandle
  showDiagnostics: () => void
  showGitWatcherSetup: () => DialogHandle
  stores: GuiStores
  ui: Ui
}

export function addSettingsPage(deps: addSettingsPageDeps) {
  const {
    aliases,
    automaticOpenApp,
    availableOpenApps,
    cancelSearchClear,
    changelogUpdated,
    cleanUpRepo,
    ctx,
    customPrompt,
    defaultChanged,
    defaultPrompt,
    gitRpc,
    gitWatcherSummary,
    healthSummary,
    hiddenFolders,
    installedApps,
    LinearAccountRow,
    LinearTeamsRow,
    rememberedChoice,
    repoHealth,
    repoName,
    sessionStep,
    setHidden,
    setLimits,
    setMaintenanceMuted,
    setPrompt,
    setStripFilter,
    settingsEntries,
    showChangelog,
    showGitWatcherSetup,
    stores,
    ui,
  } = deps

  const rememberedDescription = (source: AliasSource) => {
    const choice = rememberedChoice(source)
    return choice
      ? ctx.t("settings.rememberedDescription", { choice: aliases.choiceLabel(choice) })
      : ctx.t("settings.notRememberedDescription")
  }

  // Starts from the user's version or the default; saving the default text (or nothing) goes back to the default.
  const unsavedPrompts = new Map<PromptKey, string>()
  // Escape and a click outside keep the text for the next time; only Cancel and Save are done with it.
  const editPrompt = (key: PromptKey) => {
    const spec = EDITABLE_PROMPTS.find((item) => item.key === key)
    const start = customPrompt(key) ?? defaultPrompt(key)
    const left = unsavedPrompts.get(key)
    const [text, setText] = createSignal(left ?? start)
    const edit = (value: string) => {
      setText(value)
      if (value === start) unsavedPrompts.delete(key)
      else unsavedPrompts.set(key, value)
    }
    const finish = (handle: { close: () => void }) => {
      unsavedPrompts.delete(key)
      handle.close()
    }
    ctx.dialogs.open((handle) => (
      <ui.Dialog
        title={ctx.t("prompts.editTitle", { name: ctx.t(PROMPT_NAMES[key]) })}
        size="large"
        footer={
          <>
            <ui.Button variant="ghost" onClick={() => edit(defaultPrompt(key))}>
              {ctx.t("prompts.reset")}
            </ui.Button>
            <span class="wts-spacer-flex" />
            <ui.Button variant="ghost" onClick={() => finish(handle)}>
              {ctx.t("prompts.cancel")}
            </ui.Button>
            <ui.Button
              variant="submit"
              onClick={() => {
                setPrompt(key, text())
                finish(handle)
              }}
            >
              {ctx.t("prompts.save")}
            </ui.Button>
          </>
        }
      >
        <div class="wts-prompt-editor">
          <p class="wts-prompt-note">{ctx.t(PROMPT_WHERE[key])}</p>
          <Show when={left !== undefined && text() !== start}>
            <p class="wts-prompt-note">{ctx.t("prompts.restored")}</p>
          </Show>
          <Show when={defaultChanged(key)}>
            <p class="wts-prompt-note wts-prompt-outdated">{ctx.t("prompts.defaultChangedNote")}</p>
          </Show>
          <textarea
            class="wts-prompt-input"
            aria-label={ctx.t(PROMPT_NAMES[key])}
            value={text()}
            rows={10}
            autofocus
            onInput={(event) => edit(event.currentTarget.value)}
          />
          <p class="wts-prompt-note">
            {spec?.vars.length
              ? ctx.t("prompts.vars", { vars: spec.vars.map((name) => `{{${name}}}`).join(", ") })
              : ctx.t("prompts.noVars")}{" "}
            {ctx.t(
              key === "text.polishPrompt"
                ? "polish.context"
                : key === "changes.commitDraftPrompt"
                  ? "prompts.commitContext"
                  : key.startsWith("fix.")
                    ? "prompts.fixContext"
                    : "prompts.context",
            )}
          </p>
        </div>
      </ui.Dialog>
    ))
  }

  // Installs the macOS Quick Action behind Services › Review PR in Loom; hidden when the server isn't on macOS.
  const QuickActionRow = () => {
    const [status, setStatus] = createSignal<{ supported: boolean; installed: boolean }>()
    const [busy, setBusy] = createSignal(false)
    createEffect(() => {
      const rpc = gitRpc()
      if (!rpc) return
      void rpc
        .quickActionStatus({})
        .then((value) => setStatus(value))
        .catch(() => setStatus(undefined))
    })
    const install = async () => {
      const rpc = gitRpc()
      if (!rpc || busy()) return
      setBusy(true)
      try {
        const result = await rpc.installQuickAction({})
        if (!result.ok) throw new Error(result.output)
        setStatus({ supported: true, installed: true })
        ctx.toast.show({
          variant: "success",
          title: ctx.t("settings.quickActionDone"),
          description: ctx.t("settings.quickActionDoneDescription"),
        })
      } catch (cause) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("settings.quickActionFailed"),
          description: cause instanceof Error ? cause.message : String(cause),
        })
      } finally {
        setBusy(false)
      }
    }
    return (
      <Show when={status()?.supported}>
        <ui.SettingsRow
          id="quick-action"
          title={ctx.t("settings.quickAction")}
          description={ctx.t("settings.quickActionDescription")}
        >
          <ui.Button size="small" variant="ghost" busy={busy()} onClick={() => void install()}>
            {ctx.t(status()?.installed ? "settings.quickActionReinstall" : "settings.quickActionInstall")}
          </ui.Button>
        </ui.SettingsRow>
      </Show>
    )
  }
  ctx.add(SettingsPage, {
    id: "settings",
    title: ctx.t("settings.title"),
    icon: "sessions-stack",
    entries: settingsEntries,
    render: () => (
      <ui.SettingsLayout title={ctx.t("settings.title")}>
        <ui.SettingsSection title={ctx.t("settings.about")}>
          <ui.SettingsRow id="changelog" title={ctx.t("settings.changelog")} description={changelogUpdated()}>
            <ui.Button size="small" variant="ghost" onClick={showChangelog}>
              {ctx.t("settings.changelogOpen")}
            </ui.Button>
          </ui.SettingsRow>
          <ui.SettingsRow
            id="diagnostics"
            title={ctx.t("diagnostics.title")}
            description={ctx.t("diagnostics.description")}
          >
            <ui.Button size="small" variant="ghost" onClick={deps.showDiagnostics}>
              {ctx.t("diagnostics.open")}
            </ui.Button>
          </ui.SettingsRow>
        </ui.SettingsSection>
        <ui.SettingsSection title={ctx.t("settings.sidebar")}>
          <ui.SettingsRow
            id="left-mode"
            title={ctx.t("settings.leftMode")}
            description={ctx.t("settings.leftModeDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.leftMode")}
              hideLabel
              checked={stores.left.value.mode !== "off"}
              onChange={(on) => stores.left.set({ mode: on ? "replace" : "off" })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="polish-button"
            title={ctx.t("settings.polish")}
            description={ctx.t("settings.polishDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.polish")}
              hideLabel
              checked={stores.polishButton.value.enabled}
              onChange={(enabled) => stores.polishButton.set({ enabled })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="marquee"
            title={ctx.t("settings.marquee")}
            description={ctx.t("settings.marqueeDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.marquee")}
              hideLabel
              checked={stores.marquee.value.enabled}
              onChange={(enabled) => stores.marquee.set({ enabled })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="layout"
            title={ctx.t("settings.layout")}
            description={ctx.t("settings.layoutDescription")}
          >
            <ui.Select
              label={ctx.t("settings.layout")}
              options={(["folders", "sessions"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.layout.${value}`),
              }))}
              value={stores.layout.value.by}
              onChange={(by) => stores.layout.set({ by })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="branch-line"
            title={ctx.t("settings.branchLine")}
            description={ctx.t("settings.branchLineDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.branchLine")}
              hideLabel
              checked={stores.branchLine.value.shown}
              onChange={(shown) => stores.branchLine.set({ shown })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="git-line"
            title={ctx.t("settings.gitLine")}
            description={ctx.t("settings.gitLineDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.gitLine")}
              hideLabel
              checked={stores.gitLine.value.shown}
              onChange={(shown) => stores.gitLine.set({ shown })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="activity-time"
            title={ctx.t("settings.activityTime")}
            description={ctx.t("settings.activityTimeDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.activityTime")}
              hideLabel
              checked={stores.activityTime.value.shown}
              onChange={(shown) => stores.activityTime.set({ shown })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="strip-style"
            title={ctx.t("settings.stripStyle")}
            description={ctx.t("settings.stripStyleDescription")}
          >
            <ui.Select
              label={ctx.t("settings.stripStyle")}
              options={(["marks", "counts", "off"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.stripStyle.${value}`),
              }))}
              value={stores.activityStrip.value.shown ? stores.stripStyle.value.by : "off"}
              onChange={(value) => {
                if (value === "off") {
                  stores.activityStrip.set({ shown: false })
                  setStripFilter(undefined)
                  return
                }
                stores.activityStrip.set({ shown: true })
                stores.stripStyle.set({ by: value })
              }}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="search-clear"
            title={ctx.t("settings.searchClear")}
            description={ctx.t("settings.searchClearDescription")}
          >
            <ui.Select
              label={ctx.t("settings.searchClear")}
              options={SEARCH_CLEAR_CHOICES.map((value) => ({
                value,
                label: ctx.t(`settings.searchClear.${value}`),
              }))}
              value={stores.sidebarSearchClear.value.after}
              onChange={(after) => {
                stores.sidebarSearchClear.set({ after })
                cancelSearchClear()
              }}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="folder-size"
            title={ctx.t("settings.folderSize")}
            description={ctx.t("settings.folderSizeDescription")}
          >
            <ui.Select
              label={ctx.t("settings.folderSize")}
              options={FOLDER_SIZES.map((px) => ({
                value: String(px),
                label: `${px}px`,
              }))}
              value={String(stores.folderSize.value.px)}
              onChange={(value) => stores.folderSize.set({ px: Number(value) })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="session-order"
            title={ctx.t("settings.sessionOrder")}
            description={ctx.t("settings.sessionOrderDescription")}
          >
            <ui.Select
              label={ctx.t("settings.sessionOrder")}
              options={(["recent", "status"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.sessionOrder.${value}`),
              }))}
              value={stores.sessionOrder.value.by}
              onChange={(by) => stores.sessionOrder.set({ by })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="folder-order"
            title={ctx.t("settings.folderOrder")}
            description={ctx.t("settings.folderOrderDescription")}
          >
            <ui.Select
              label={ctx.t("settings.folderOrder")}
              options={(["name", "recent"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.folderOrder.${value}`),
              }))}
              value={stores.folderOrder.value.by}
              onChange={(by) => stores.folderOrder.set({ by })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="group-suggestions"
            title={ctx.t("settings.groupSuggestions")}
            description={ctx.t("settings.groupSuggestionsDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.groupSuggestions")}
              hideLabel
              checked={stores.groupSuggestions.value.enabled}
              onChange={(enabled) =>
                stores.groupSuggestions.update((draft) => {
                  draft.enabled = enabled
                  return undefined
                })
              }
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="per-folder"
            title={ctx.t("settings.perFolder")}
            description={ctx.t("settings.perFolderDescription")}
          >
            <ui.Select
              label={ctx.t("settings.perFolder")}
              options={(["3", "5", "10", "15", "20", "25", "30"] as const).map((value) => ({ value, label: value }))}
              value={String(sessionStep())}
              onChange={(value) => {
                setLimits(reconcile({}))
                stores.perFolder.set({ count: Number(value) })
              }}
            />
          </ui.SettingsRow>
          <Show when={ctx.desktop}>
            <ui.SettingsRow
              id="open-in"
              title={ctx.t("settings.openIn")}
              description={ctx.t("settings.openInDescription")}
            >
              <ui.Select
                label={ctx.t("settings.openIn")}
                options={[
                  {
                    value: "auto",
                    label: installedApps()
                      ? ctx.t("settings.openIn.autoResolved", {
                          app: automaticOpenApp()?.label ?? ctx.t("settings.openIn.none"),
                        })
                      : ctx.t("settings.openIn.auto"),
                  },
                  { value: "none", label: ctx.t("settings.openIn.none") },
                  ...availableOpenApps().map((app) => ({ value: app.id, label: app.label })),
                ]}
                value={stores.openIn.value.app}
                onChange={(app) => stores.openIn.set({ app })}
              />
            </ui.SettingsRow>
          </Show>
        </ui.SettingsSection>
        <ui.SettingsSection title={ctx.t("settings.sessions")}>
          <ui.SettingsRow
            id="after-archive"
            title={ctx.t("settings.afterArchive")}
            description={ctx.t("settings.afterArchiveDescription")}
          >
            <ui.Select
              label={ctx.t("settings.afterArchive")}
              options={(["previous", "next", "stay"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.afterArchive.${value}`),
              }))}
              value={stores.afterArchive.value.go}
              onChange={(go) => stores.afterArchive.set({ go })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="model-picker"
            title={ctx.t("settings.modelPicker")}
            description={ctx.t("settings.modelPickerDescription")}
          >
            <ui.Select
              label={ctx.t("settings.modelPicker")}
              options={(["nothing", "picker", "alias"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.afterCreate.${value}`),
              }))}
              value={stores.afterCreate.value.do}
              onChange={(value) => stores.afterCreate.set({ do: value })}
            />
          </ui.SettingsRow>
          <Show when={stores.afterCreate.value.do === "alias"}>
            <For each={["sidebar", "popup"] as const}>
              {(source) => (
                <ui.SettingsRow
                  id={`remembered-${source}`}
                  title={ctx.t(`settings.remembered.${source}`)}
                  description={rememberedDescription(source)}
                >
                  <Show when={rememberedChoice(source)}>
                    <ui.Button
                      size="small"
                      variant="neutral"
                      onClick={() =>
                        stores.rememberAlias.update((draft) => {
                          draft[source] = ""
                        })
                      }
                    >
                      {ctx.t("settings.askAgain")}
                    </ui.Button>
                  </Show>
                </ui.SettingsRow>
              )}
            </For>
          </Show>
        </ui.SettingsSection>
        <aliases.SettingsSection />
        <ui.SettingsSection title={ctx.t("settings.popup")}>
          <ui.SettingsRow
            id="popup-shortcut"
            title={ctx.t("settings.shortcut")}
            description={ctx.t("settings.shortcutDescription")}
          >
            <ui.Keybind keys={ctx.keybinds.keybind(`${ctx.id}.toggle`)} />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="popup-tab"
            title={ctx.t("settings.popupTab")}
            description={ctx.t("settings.popupTabDescription")}
          >
            <ui.Select
              label={ctx.t("settings.popupTab")}
              options={(["last", "all", "active"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.popupTab.${value}`),
              }))}
              value={stores.popupTab.value.open}
              onChange={(open) => stores.popupTab.set({ open })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="shift-tab"
            title={ctx.t("settings.shiftTab")}
            description={ctx.t("settings.shiftTabDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.shiftTab")}
              hideLabel
              checked={stores.shiftTab.value.enabled}
              onChange={(enabled) => stores.shiftTab.set({ enabled })}
            />
          </ui.SettingsRow>
          <Show when={ctx.desktop?.os === "macos"}>
            <QuickActionRow />
          </Show>
        </ui.SettingsSection>
        <ui.SettingsSection title={ctx.t("settings.git")}>
          <ui.SettingsRow id="git-file-watcher" title={ctx.t("settings.gitWatcher")} description={gitWatcherSummary()}>
            <ui.Button size="small" variant="ghost" onClick={showGitWatcherSetup}>
              {ctx.t("settings.gitWatcherSetup")}
            </ui.Button>
          </ui.SettingsRow>
          <ui.SettingsRow
            id="background-fetch"
            title={ctx.t("settings.fetch")}
            description={ctx.t("settings.fetchDescription")}
          >
            <ui.Select
              label={ctx.t("settings.fetch")}
              options={(["0", "1", "3", "10"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.fetch.${value}`),
              }))}
              value={String(stores.fetch.value.minutes)}
              onChange={(value) => stores.fetch.set({ minutes: Number(value) })}
            />
          </ui.SettingsRow>
          <ui.SettingsRow
            id="agent-prs"
            title={ctx.t("settings.agentPrs")}
            description={ctx.t("settings.agentPrsDescription")}
          >
            <ui.Select
              label={ctx.t("settings.agentPrs")}
              options={(["open", "suggest", "off"] as const).map((value) => ({
                value,
                label: ctx.t(`settings.agentPrs.${value}`),
              }))}
              value={stores.agentPrs.value.mode}
              onChange={(mode) => stores.agentPrs.set({ mode })}
            />
          </ui.SettingsRow>
        </ui.SettingsSection>
        <ui.SettingsSection title={ctx.t("maintenance.section")}>
          <ui.SettingsRow
            id="repo-maintenance"
            title={ctx.t("maintenance.setting")}
            description={ctx.t("maintenance.settingDescription")}
          >
            <ui.Switch
              label={ctx.t("maintenance.setting")}
              hideLabel
              checked={stores.maintenance.value.enabled}
              onChange={(enabled) => stores.maintenance.set({ ...stores.maintenance.value, enabled })}
            />
          </ui.SettingsRow>
          <Show when={stores.maintenance.value.enabled}>
            <ui.SettingsRow
              id="repo-maintenance-branches"
              title={ctx.t("maintenance.branches")}
              description={ctx.t("maintenance.branchesDescription")}
            >
              <ui.Select
                label={ctx.t("maintenance.branches")}
                options={["100", "300", "1000"].map((value) => ({ value, label: value }))}
                value={String(stores.maintenance.value.branches)}
                onChange={(value) => stores.maintenance.set({ ...stores.maintenance.value, branches: Number(value) })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="repo-maintenance-stashes"
              title={ctx.t("maintenance.stashes")}
              description={ctx.t("maintenance.stashesDescription")}
            >
              <ui.Select
                label={ctx.t("maintenance.stashes")}
                options={["20", "50", "200"].map((value) => ({ value, label: value }))}
                value={String(stores.maintenance.value.stashes)}
                onChange={(value) => stores.maintenance.set({ ...stores.maintenance.value, stashes: Number(value) })}
              />
            </ui.SettingsRow>
            <For
              each={[
                ...new Set([
                  ...Object.keys(repoHealth).filter((repo) => repoHealth[repo]),
                  ...stores.maintenanceMuted.value.repos,
                ]),
              ].sort((a, b) => repoName(a).localeCompare(repoName(b)))}
            >
              {(repo) => {
                const muted = () => stores.maintenanceMuted.value.repos.includes(repo)
                return (
                  <ui.SettingsRow
                    title={repoName(repo)}
                    description={[
                      repoHealth[repo] ? healthSummary(repoHealth[repo]) : undefined,
                      muted() ? ctx.t("maintenance.muted") : undefined,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    <span class="wts-prompt-controls">
                      <Show when={repoHealth[repo]}>
                        {(health) => (
                          <ui.Button size="small" variant="ghost" onClick={() => cleanUpRepo(health())}>
                            {ctx.t("maintenance.cleanUpShort")}
                          </ui.Button>
                        )}
                      </Show>
                      <ui.Button size="small" variant="ghost" onClick={() => setMaintenanceMuted(repo, !muted())}>
                        {ctx.t(muted() ? "maintenance.unmute" : "maintenance.mute")}
                      </ui.Button>
                    </span>
                  </ui.SettingsRow>
                )
              }}
            </For>
          </Show>
        </ui.SettingsSection>
        <ui.SettingsSection title={ctx.t("settings.linear")}>
          <LinearAccountRow />
          <ui.SettingsRow
            id="sprint-prs"
            title={ctx.t("settings.sprintPrs")}
            description={ctx.t("settings.sprintPrsDescription")}
          >
            <ui.Switch
              label={ctx.t("settings.sprintPrs")}
              hideLabel
              checked={stores.sprintPrs.value.shown}
              onChange={(shown) => stores.sprintPrs.set({ shown })}
            />
          </ui.SettingsRow>
          <Show when={stores.sprintPrs.value.shown}>
            <LinearTeamsRow />
          </Show>
        </ui.SettingsSection>
        <ui.SettingsSection title={ctx.t("prompts.title")}>
          <For each={EDITABLE_PROMPTS}>
            {(spec, index) => (
              <ui.SettingsRow
                id={index() === 0 ? "agent-prompts" : undefined}
                title={ctx.t(PROMPT_NAMES[spec.key])}
                description={ctx.t(PROMPT_WHERE[spec.key])}
              >
                <span class="wts-prompt-controls">
                  <Show when={customPrompt(spec.key)}>
                    <span class="wts-prompt-badge">{ctx.t("prompts.customized")}</span>
                    <Show when={defaultChanged(spec.key)}>
                      <span class="wts-prompt-badge wts-prompt-badge-updated">{ctx.t("prompts.defaultChanged")}</span>
                    </Show>
                    <ui.Button
                      size="small"
                      variant="ghost"
                      onClick={() =>
                        void ctx.dialogs
                          .confirm({
                            title: ctx.t("prompts.resetTitle", { name: ctx.t(PROMPT_NAMES[spec.key]) }),
                            description: ctx.t("prompts.resetDescription"),
                            confirm: ctx.t("prompts.resetShort"),
                          })
                          .then((ok) => {
                            if (ok) setPrompt(spec.key, undefined)
                          })
                      }
                    >
                      {ctx.t("prompts.resetShort")}
                    </ui.Button>
                  </Show>
                  <ui.Button size="small" variant="ghost" onClick={() => editPrompt(spec.key)}>
                    {ctx.t("prompts.edit")}
                  </ui.Button>
                </span>
              </ui.SettingsRow>
            )}
          </For>
        </ui.SettingsSection>
        <ui.SettingsSection title={ctx.t("hidden.title")}>
          <Show
            when={hiddenFolders().length > 0}
            fallback={
              <ui.SettingsRow
                id="hidden-folders"
                title={ctx.t("hidden.empty")}
                description={ctx.t("hidden.description")}
              />
            }
          >
            <For each={[...hiddenFolders()].sort((a, b) => basename(a).localeCompare(basename(b)))}>
              {(directory, index) => (
                <ui.SettingsRow
                  id={index() === 0 ? "hidden-folders" : undefined}
                  title={basename(directory)}
                  description={directory}
                >
                  <ui.Button size="small" variant="ghost" onClick={() => setHidden(directory, false)}>
                    {ctx.t("hidden.show")}
                  </ui.Button>
                </ui.SettingsRow>
              )}
            </For>
          </Show>
        </ui.SettingsSection>
      </ui.SettingsLayout>
    ),
  })
}
