import type { ServerRef, Ui } from "@opencode/plugin/gui"
import { createMemo, createSignal, Show } from "solid-js"
import changelog from "../../../CHANGELOG.md?raw"
import { changelogForDialog, latestChangelogDate, longDate } from "../../changelog"
import type { GitWatcher } from "../../rpc/git-types"
import type { LinearTeamInfo } from "../../rpc/linear-types"
import { formatElapsed } from "../format"
import type { createGitState } from "../git/git-state"
import type { TeamsState } from "../linear-types"
import type { createLinearAccount } from "../linear/linear-account"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import type { createActivity } from "../sidebar/activity"
import { createGitWatcherSetup } from "./git-watcher-setup"
import { createLinearSettings } from "./linear-settings"

export type SettingsHelpersDeps = {
  ctx: GuiContext
  gitActivity: ReturnType<typeof createGitState>["gitActivity"]
  gitCheckFailed: ReturnType<typeof createGitState>["gitCheckFailed"]
  gitChecks: ReturnType<typeof createGitState>["gitChecks"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitRefreshInterval: ReturnType<typeof createGitState>["gitRefreshInterval"]
  gitRpc: () => LoomClient | undefined
  linearAuthInfo: ReturnType<typeof createLinearAccount>["linearAuthInfo"]
  linearAuthVersion: ReturnType<typeof createLinearAccount>["linearAuthVersion"]
  linearSignIn: ReturnType<typeof createLinearAccount>["linearSignIn"]
  LinearSignInControl: ReturnType<typeof createLinearAccount>["LinearSignInControl"]
  linearTeamList: ReturnType<typeof createLinearAccount>["linearTeamList"]
  loadLinearAuth: ReturnType<typeof createLinearAccount>["loadLinearAuth"]
  now: ReturnType<typeof createActivity>["now"]
  readGitBatches: ReturnType<typeof createGitState>["readGitBatches"]
  server: () => ServerRef | undefined
  setLinearTeamList: ReturnType<typeof createLinearAccount>["setLinearTeamList"]
  stores: GuiStores
  ui: Ui
}

export function createSettingsHelpers(deps: SettingsHelpersDeps) {
  const {
    ctx,
    gitActivity,
    gitCheckFailed,
    gitChecks,
    gitDirectories,
    gitRefreshInterval,
    gitRpc,
    linearAuthInfo,
    linearAuthVersion,
    linearSignIn,
    LinearSignInControl,
    linearTeamList,
    loadLinearAuth,
    now,
    readGitBatches,
    server,
    setLinearTeamList,
    stores,
    ui,
  } = deps

  // The user's Linear teams, listed afresh when Settings or the teams dialog opens, showing the last list meanwhile.
  const [teamsState, setTeamsState] = createSignal<TeamsState>({ status: "loading" })
  const loadLinearTeams = async (fresh: boolean) => {
    const rpc = gitRpc()
    if (!rpc) return setTeamsState({ status: "error", message: ctx.t("prs.failed", { message: "" }) })
    setTeamsState({ status: "loading" })
    try {
      const result = (await rpc.linearTeams({ fresh })) as
        { status: "ok"; teams: LinearTeamInfo[] } | { status: "unavailable" | "needs-auth" | "error"; message?: string }
      if (result.status !== "ok")
        return setTeamsState(
          result.status === "unavailable" || result.status === "needs-auth"
            ? { status: "unavailable" }
            : { status: "error", message: result.message?.split("\n")[0] ?? "" },
        )
      setLinearTeamList(result.teams)
      setTeamsState({ status: "ok" })
    } catch (cause) {
      setTeamsState({ status: "error", message: String(cause) })
    }
  }
  // Teams with a current cycle first, as only they can add tickets.
  const sortedTeams = () =>
    [...(linearTeamList() ?? [])].sort((a, b) => Number(!a.cycle) - Number(!b.cycle) || a.name.localeCompare(b.name))
  const setTeamShown = (id: string, shown: boolean) => {
    const hidden = stores.sprintTeams.value.hidden.filter((item) => item !== id)
    stores.sprintTeams.set({ hidden: shown ? hidden : [...hidden, id] })
  }
  const teamsMessage = () => {
    const current = teamsState()
    if (current.status === "unavailable") return ctx.t("settings.linearUnavailable")
    if (current.status === "error") return ctx.t("settings.linearTeamsFailed", { message: current.message })
    if (current.status === "loading" && !linearTeamList()) return ctx.t("settings.linearTeamsLoading")
    if (current.status === "ok" && sortedTeams().length === 0) return ctx.t("settings.linearTeamsNone")
    return undefined
  }
  const { LinearAccountRow, LinearTeamsRow } = createLinearSettings({
    ctx,
    linearAuthInfo,
    linearAuthVersion,
    linearSignIn,
    LinearSignInControl,
    linearTeamList,
    loadLinearAuth,
    loadLinearTeams,
    setTeamShown,
    sortedTeams,
    stores,
    teamsMessage,
    teamsState,
    ui,
  })

  const gitCheckAge = (time: number) => ctx.t("settings.gitWatcherLastChecked", { time: formatElapsed(now() - time) })
  const lastGitCheck = createMemo(() => Math.max(0, ...Object.values(gitChecks).map((check) => check?.checkedAt ?? 0)))
  const gitWatcherSummary = () => {
    const count = gitDirectories().length
    if (count === 0) return ctx.t("settings.gitWatcherEmpty")
    const active = gitActivity().size
    const folders = ctx.t("settings.gitWatcherSummary", { active, idle: count - active })
    const checked = lastGitCheck()
    return checked ? ctx.t("settings.gitWatcherSummaryChecked", { folders, time: gitCheckAge(checked) }) : folders
  }
  const watcherScope = (scope: string) => {
    if (["local", "global", "worktree", "system", "command"].includes(scope))
      return ctx.t(`settings.gitWatcher.scope.${scope}`)
    return ctx.t("settings.gitWatcherScope", { scope })
  }
  const WatcherState = (props: { watcher: GitWatcher }) => {
    const off = () => props.watcher.config === "off" && props.watcher.daemon === "stopped"
    const tone = () =>
      props.watcher.daemon === "running" ? "good" : props.watcher.config === "configured" ? "attention" : "muted"
    const detail = () =>
      [
        off() ? undefined : ctx.t(`settings.gitWatcher.config.${props.watcher.config}`),
        props.watcher.scope ? watcherScope(props.watcher.scope) : undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    return (
      <>
        <span class="wts-git-badge" data-tone={tone()}>
          {off()
            ? ctx.t("settings.gitWatcher.config.off")
            : ctx.t(`settings.gitWatcher.daemon.${props.watcher.daemon}`)}
        </span>
        <Show when={detail()}>{(text) => <span class="wts-git-detail">{text()}</span>}</Show>
      </>
    )
  }
  const changelogDate = latestChangelogDate(changelog)
  const changelogUpdated = () =>
    changelogDate
      ? ctx.t("settings.changelogUpdated", { date: longDate(changelogDate) })
      : ctx.t("settings.changelogDescription")
  const showChangelog = () =>
    ctx.dialogs.open(() => (
      <ui.Dialog size="x-large" title={ctx.t("settings.changelog")} description={changelogUpdated()}>
        <ui.Markdown text={changelogForDialog(changelog)} />
      </ui.Dialog>
    ))
  const showGitWatcherSetup = createGitWatcherSetup({
    ctx,
    gitActivity,
    gitCheckAge,
    gitCheckFailed,
    gitChecks,
    gitDirectories,
    gitRefreshInterval,
    now,
    readGitBatches,
    server,
    ui,
    WatcherState,
  })
  return { changelogUpdated, gitWatcherSummary, LinearAccountRow, LinearTeamsRow, showChangelog, showGitWatcherSetup }
}
