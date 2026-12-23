import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createEffect, For, onCleanup, Show } from "solid-js"
import type { LinearAuth, LinearTeamInfo } from "../../rpc/linear-types"
import type { SignInState, TeamsState } from "../linear-types"
import type { LinearAuthState } from "../linear/linear-account"
import type { GuiContext, GuiStores } from "../plugin-context"

export type LinearSettingsDeps = {
  ctx: GuiContext
  linearAuthInfo: Accessor<LinearAuthState>
  linearAuthVersion: Accessor<number>
  linearSignIn: Accessor<SignInState | undefined>
  LinearSignInControl: (props: { again?: boolean }) => JSX.Element
  linearTeamList: Accessor<LinearTeamInfo[] | undefined>
  loadLinearAuth: () => Promise<void>
  loadLinearTeams: (
    fresh: boolean,
  ) => Promise<{ status: "error"; message: string } | { status: "unavailable"; message?: undefined } | undefined>
  setTeamShown: (id: string, shown: boolean) => void
  sortedTeams: () => LinearTeamInfo[]
  stores: GuiStores
  teamsMessage: () => string | undefined
  teamsState: Accessor<TeamsState>
  ui: Ui
}

export function createLinearSettings(deps: LinearSettingsDeps) {
  const {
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
  } = deps

  // Which MCP server and sign-in Loom reaches Linear through, and who that is in Linear.
  const LinearAccountRow = () => {
    createEffect(() => {
      linearAuthVersion()
      void loadLinearAuth()
    })
    const method = (auth: LinearAuth) =>
      auth.method === "env"
        ? ctx.t("settings.linearMethod.env", { name: auth.account ?? "" })
        : auth.method
          ? ctx.t(`settings.linearMethod.${auth.method}`)
          : ctx.t("settings.linearMethod.none")
    const description = () => {
      const { auth, failed } = linearAuthInfo()
      if (failed) return ctx.t("settings.linearAuthFailed")
      if (!auth) return ctx.t("settings.linearAuthLoading")
      const server = auth.server ?? ""
      if (auth.status === "none") return ctx.t("settings.linearUnavailable")
      if (auth.status === "needs_auth") return ctx.t("settings.linearAuth.needsAuth", { server })
      if (auth.status === "pending") return ctx.t("settings.linearAuth.pending", { server })
      if (auth.status === "disabled") return ctx.t("settings.linearAuth.disabled", { server })
      if (auth.status === "failed")
        return ctx.t("settings.linearAuth.failed", { server, message: auth.message?.split("\n")[0] ?? "" })
      const viewer = auth.viewer
        ? ctx.t("settings.linearAuth.viewer", {
            viewer: auth.viewer.email ? `${auth.viewer.name} (${auth.viewer.email})` : auth.viewer.name,
          })
        : ""
      // A credential label that only repeats the server's name says nothing new.
      const credential =
        auth.account && auth.method !== "env" && auth.account !== server
          ? ctx.t("settings.linearAuth.credential", { account: auth.account })
          : ""
      return [viewer, ctx.t("settings.linearAuth.connected", { server, method: method(auth) }), credential]
        .filter(Boolean)
        .join(" ")
    }
    return (
      <ui.SettingsRow id="linear-account" title={ctx.t("settings.linearAccount")} description={description()}>
        <Show when={linearAuthInfo().failed}>
          <ui.Button
            size="small"
            variant="ghost"
            busy={linearAuthInfo().checking}
            onClick={() => void loadLinearAuth()}
          >
            {ctx.t("retry")}
          </ui.Button>
        </Show>
        <Show when={linearAuthInfo().auth?.canSignIn || linearSignIn()}>
          <LinearSignInControl again={linearAuthInfo().auth?.status === "connected"} />
        </Show>
      </ui.SettingsRow>
    )
  }

  const LinearTeamsDialog = () => (
    <ui.Dialog title={ctx.t("settings.linearTeams")} description={ctx.t("settings.linearTeamsDescription")}>
      <div class="wts-linear-teams">
        <Show when={teamsMessage()}>{(message) => <p class="wts-muted">{message()}</p>}</Show>
        <Show when={teamsState().status !== "unavailable"}>
          <For each={sortedTeams()}>
            {(team) => (
              // A <label> here would hand the switch's click back to it, toggling it twice.
              <div class="wts-linear-team">
                <span class="wts-stack">
                  <span class="wts-label">{team.name}</span>
                  <span class="wts-subtext">
                    {team.cycle
                      ? ctx.t("settings.linearTeamCycle", { key: team.key, cycle: team.cycle })
                      : ctx.t("settings.linearTeamNoCycle", { key: team.key })}
                  </span>
                </span>
                <ui.Switch
                  label={team.name}
                  hideLabel
                  checked={!stores.sprintTeams.value.hidden.includes(team.id)}
                  onChange={(shown) => setTeamShown(team.id, shown)}
                />
              </div>
            )}
          </For>
        </Show>
        <div class="wts-linear-teams-foot">
          <ui.Button
            size="small"
            variant="ghost"
            busy={teamsState().status === "loading"}
            onClick={() => void loadLinearTeams(true)}
          >
            {ctx.t("settings.linearTeamsRefresh")}
          </ui.Button>
        </div>
      </div>
    </ui.Dialog>
  )
  let teamsDialog: { close(): void } | undefined
  const openLinearTeams = () => {
    teamsDialog ??= ctx.dialogs.open(() => {
      onCleanup(() => (teamsDialog = undefined))
      return <LinearTeamsDialog />
    })
  }

  // One row in Settings: how many teams are shown, with the choice in a dialog.
  const LinearTeamsRow = () => {
    createEffect(() => {
      linearAuthVersion()
      void loadLinearTeams(true)
    })
    const summary = () => {
      const teams = sortedTeams()
      const hidden = new Set(stores.sprintTeams.value.hidden)
      return ctx.t("settings.linearTeamsSummary", {
        shown: teams.filter((team) => !hidden.has(team.id)).length,
        total: teams.length,
      })
    }
    return (
      <ui.SettingsRow id="linear-teams" title={ctx.t("settings.linearTeams")} description={teamsMessage() ?? summary()}>
        <ui.Button
          size="small"
          variant="ghost"
          disabled={teamsState().status === "unavailable" || !linearTeamList()?.length}
          onClick={openLinearTeams}
        >
          {ctx.t("settings.linearTeamsChoose")}
        </ui.Button>
      </ui.SettingsRow>
    )
  }
  return { LinearAccountRow, LinearTeamsRow }
}
