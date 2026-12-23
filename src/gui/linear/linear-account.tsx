import type { Ui } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import type { GitResult } from "../../rpc/git-types"
import type { PullRequests } from "../../rpc/github-types"
import type { LinearAuth, LinearTeamInfo } from "../../rpc/linear-types"
import type { SignInState } from "../linear-types"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import type { PrView } from "../pr-types"

// How often a missing Linear MCP server is looked for again, so connecting one later shows the Sprint list.
const LINEAR_RECHECK_MS = 5 * 60_000

/** What the last check of the connection found, or that it failed. */
export type LinearAuthState = { auth?: LinearAuth; failed?: boolean; checking?: boolean }

export type LinearAccountDeps = {
  ctx: GuiContext
  gitRpc: () => LoomClient | undefined
  prFilter: Accessor<PrView>
  prs: Accessor<PullRequests | undefined>
  prsHaveRequested: () => boolean
  setSprintTriedAt: Setter<number>
  stores: GuiStores
  ui: Ui
}

export function createLinearAccount(deps: LinearAccountDeps) {
  const { ctx, gitRpc, prFilter, prs, prsHaveRequested, setSprintTriedAt, stores, ui } = deps
  const [linearReady, setLinearReady] = createSignal<boolean>()
  let linearCheckedAt = 0
  const checkLinear = () => {
    const rpc = gitRpc()
    if (!rpc || !stores.sprintPrs.value.shown || linearReady()) return
    if (Date.now() - linearCheckedAt < LINEAR_RECHECK_MS) return
    linearCheckedAt = Date.now()
    ;(rpc.linearAvailable({}) as Promise<{ available: boolean }>)
      .then((result) => setLinearReady(result.available))
      // A server from before the Sprint list has no such method.
      .catch(() => setLinearReady(false))
  }
  const prSegments = createMemo((): PrView[] => [
    "mine",
    ...(prs()?.status === "ok" && stores.sprintPrs.value.shown && linearReady() ? (["sprint"] as const) : []),
    ...(prsHaveRequested() ? (["requested"] as const) : []),
  ])
  const prView = () => (prSegments().includes(prFilter()) ? prFilter() : "mine")
  // The user's Linear teams, once Settings has listed them; until then hidden teams drop out on the next load.
  const [linearTeamList, setLinearTeamList] = createSignal<LinearTeamInfo[]>()
  const hiddenTeamsKey = () => stores.sprintTeams.value.hidden.join(",")
  const hiddenTeamKeys = createMemo(() => {
    const hidden = new Set(stores.sprintTeams.value.hidden)
    return new Set((linearTeamList() ?? []).filter((team) => hidden.has(team.id)).map((team) => team.key))
  })
  // A changed choice of teams makes the list due, so it reloads while shown.
  let lastHiddenTeams = hiddenTeamsKey()
  createEffect(() => {
    const key = hiddenTeamsKey()
    if (key === lastHiddenTeams) return
    lastHiddenTeams = key
    setSprintTriedAt(0)
  })
  // How Loom reaches Linear, for Settings; loaded when Settings shows it and after each sign-in.
  const [linearAuthInfo, setLinearAuthInfo] = createSignal<LinearAuthState>({})
  let linearAuthChecks = 0
  // Bumped after a sign-in, so open views load Linear's teams and status again.
  const [linearAuthVersion, setLinearAuthVersion] = createSignal(0)
  const loadLinearAuth = async () => {
    const rpc = gitRpc()
    if (!rpc) return
    const check = ++linearAuthChecks
    setLinearAuthInfo((last) => ({ ...last, checking: true }))
    const auth = await rpc.linearAuth({}).catch(() => undefined)
    if (check === linearAuthChecks) setLinearAuthInfo(auth ? { auth } : { failed: true })
  }
  // The MCP server's own OAuth sign-in, as OpenCode runs it for MCP servers: the browser asks the user to grant
  // access, and OpenCode reconnects the server once it has the new credential.
  const [linearSignIn, setLinearSignIn] = createSignal<SignInState>()
  let signInTimer: ReturnType<typeof setTimeout> | undefined
  const SIGN_IN_POLL_MS = 1_000
  const SIGN_IN_FALLBACK_MS = 10 * 60_000
  // OpenCode reconnects the server in the background, so its tools and status are looked at again a few times.
  const SIGN_IN_RECHECKS_MS = [1_500, 4_000, 10_000]
  const afterLinearSignIn = () => {
    setLinearReady(undefined)
    linearCheckedAt = 0
    setSprintTriedAt(0)
    setLinearAuthVersion((version) => version + 1)
    for (const delay of SIGN_IN_RECHECKS_MS)
      setTimeout(() => {
        linearCheckedAt = 0
        checkLinear()
        void loadLinearAuth()
        setSprintTriedAt(0)
      }, delay)
  }
  const finishLinearSignIn = (status: { status: string; message?: string }) => {
    clearTimeout(signInTimer)
    setLinearSignIn(undefined)
    if (status.status === "complete") {
      ctx.toast.show({ variant: "success", title: ctx.t("linear.signedIn") })
      return afterLinearSignIn()
    }
    ctx.toast.show({
      variant: "error",
      title: ctx.t(status.status === "expired" ? "linear.signInExpired" : "linear.signInFailed"),
      ...(status.message ? { description: status.message } : {}),
    })
  }
  const checkLinearSignIn = async (attemptID: string) => {
    const current = linearSignIn()
    const rpc = gitRpc()
    if (!rpc || current?.attemptID !== attemptID) return
    const status = (await rpc.linearSignInStatus({ attemptID }).catch(() => ({ status: "pending" }))) as {
      status: string
      message?: string
    }
    if (linearSignIn()?.attemptID !== attemptID) return
    if (status.status !== "pending") return finishLinearSignIn(status)
    if (Date.now() > current.deadline) return finishLinearSignIn({ status: "expired" })
    pollLinearSignIn(attemptID)
  }
  const pollLinearSignIn = (attemptID: string) => {
    clearTimeout(signInTimer)
    signInTimer = setTimeout(() => void checkLinearSignIn(attemptID), SIGN_IN_POLL_MS)
  }
  const startLinearSignIn = async () => {
    const rpc = gitRpc()
    if (!rpc || linearSignIn()) return
    try {
      const attempt = await rpc.linearSignIn({})
      if (attempt.status !== "ok") return ctx.toast.show({ variant: "error", title: ctx.t("linear.signInUnavailable") })
      setLinearSignIn({
        attemptID: attempt.attemptID,
        url: attempt.url,
        // Some servers report expiry in seconds; anything that isn't a plausible epoch in ms gets a fixed window.
        deadline: attempt.expires > 1e12 ? attempt.expires : Date.now() + SIGN_IN_FALLBACK_MS,
        code: attempt.mode === "code" || attempt.paste,
      })
      ctx.system.openExternal(attempt.url)
      pollLinearSignIn(attempt.attemptID)
    } catch (cause) {
      ctx.toast.show({ variant: "error", title: ctx.t("linear.signInFailed"), description: String(cause) })
    }
  }
  const submitLinearCode = async (code: string) => {
    const rpc = gitRpc()
    const current = linearSignIn()
    if (!rpc || !current || !code.trim()) return
    setLinearSignIn({ ...current, busy: true, error: undefined })
    const result = (await rpc
      .linearSignInComplete({ attemptID: current.attemptID, code })
      .catch((cause: unknown) => ({ ok: false, output: String(cause) }))) as GitResult
    if (linearSignIn()?.attemptID !== current.attemptID) return
    // Success shows through the status check, which then finishes the sign-in.
    setLinearSignIn({ ...current, busy: false, error: result.ok ? undefined : result.output })
  }
  const cancelLinearSignIn = () => {
    const current = linearSignIn()
    clearTimeout(signInTimer)
    setLinearSignIn(undefined)
    if (current) void gitRpc()?.linearSignInCancel({ attemptID: current.attemptID })
  }
  onCleanup(() => clearTimeout(signInTimer))
  // Sign in, or while a sign-in runs: where it stands, with a field for a pasted code when the browser shows one.
  const LinearSignInControl = (props: { again?: boolean }) => {
    const [code, setCode] = createSignal("")
    return (
      <Show
        when={linearSignIn()}
        fallback={
          <ui.Button size="small" variant="ghost" onClick={() => void startLinearSignIn()}>
            {ctx.t(props.again ? "linear.reconnect" : "linear.signIn")}
          </ui.Button>
        }
      >
        {(current) => (
          <span class="wts-linear-signin">
            <span class="wts-linear-signin-row">
              <span class="wts-spinner" aria-hidden="true" />
              <span class="wts-muted">{ctx.t("linear.signInWaiting")}</span>
            </span>
            <span class="wts-linear-signin-row">
              <ui.Button size="small" variant="ghost" onClick={() => ctx.system.openExternal(current().url)}>
                {ctx.t("linear.signInOpen")}
              </ui.Button>
              <ui.Button size="small" variant="ghost" onClick={cancelLinearSignIn}>
                {ctx.t("linear.signInCancel")}
              </ui.Button>
            </span>
            <Show when={current().code}>
              <form
                class="wts-linear-signin-row"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitLinearCode(code())
                }}
              >
                <ui.TextInput
                  label={ctx.t("linear.signInCode")}
                  placeholder={ctx.t("linear.signInCode")}
                  value={code()}
                  onInput={setCode}
                />
                <ui.Button size="small" type="submit" busy={current().busy} disabled={!code().trim()}>
                  {ctx.t("linear.signInSubmit")}
                </ui.Button>
              </form>
              <span class="wts-muted wts-linear-signin-hint">{current().error ?? ctx.t("linear.signInCodeHint")}</span>
            </Show>
          </span>
        )}
      </Show>
    )
  }
  return {
    checkLinear,
    hiddenTeamKeys,
    hiddenTeamsKey,
    linearAuthInfo,
    linearAuthVersion,
    linearSignIn,
    LinearSignInControl,
    linearTeamList,
    loadLinearAuth,
    prSegments,
    prView,
    setLinearReady,
    setLinearTeamList,
  }
}
