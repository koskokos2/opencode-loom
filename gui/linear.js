const { busyButtons } = require("./busy-buttons")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { addSetting } = require("./settings-page")

/** @param {WindowContext} ctx @param {Rpc} rpc @param {ReturnType<typeof import("./pr-data").createPrData>} records */
function installLinear(ctx, rpc, records) {
  const teamList = scrollFades(ctx)
  const { Dialog, System } = ctx.services
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  const code = ctx.CreateEditor()
  /** @type {LinearAccount | undefined} */
  let account
  /** @type {LinearTeam[]} */
  let teams = []
  /** @type {Extract<Login,{status:"ok"}> | undefined} */
  let attempt
  /** @type {TaskHandle | undefined} */
  let timer
  let message = ""
  /** What is under way: reading the account, reading it again on request, or starting a sign-in.
   * @type {""|"load"|"refresh"|"sign-in"} */
  let loading = ""
  let sending = false
  let version = 0
  /** @param {number} token */
  const current = (token) => token === version
  function cancel() {
    version++
    timer?.cancel()
    timer = undefined
    code.SetText("")
    loading = ""
    sending = false
    const active = attempt
    attempt = undefined
    if (active) void rpc("linearSignInCancel", { attemptID: active.attemptID }).catch(() => undefined)
  }
  async function load(fresh = false, retries = 0) {
    timer?.cancel()
    timer = undefined
    const token = ++version
    loading = fresh ? "refresh" : "load"
    // A refresh keeps what is on screen, with its buttons, until the answer.
    if (!fresh) {
      teams = []
      account = undefined
    }
    message = ""
    changed.Fire()
    try {
      const auth = await rpc("linearAuth", {})
      if (!current(token)) return
      account = auth
      if (auth.status !== "connected") teams = []
      if (fresh || auth.status !== "connected") records.reset()
      let pending = auth.status === "pending"
      message = auth.message || ""
      if (auth.status === "connected") {
        const response = await rpc("linearTeams", { fresh })
        if (!current(token)) return
        teams = response.teams || []
        if (response.status !== "ok") {
          pending = response.status === "unavailable"
          message =
            response.message || (pending && retries < 10 ? "Waiting for Linear tools" : "Could not load Linear teams.")
        } else if (!teams.length) message = "No teams found."
      }
      if (pending && retries < 10)
        timer = task.delay(1, () => {
          // Desktop drops the pending replies of a task that is cancelled, even by itself.
          timer = undefined
          void load(false, retries + 1)
        })
    } catch {
      if (current(token)) {
        account = undefined
        teams = []
        message = "Could not read the Linear account."
      }
    } finally {
      if (current(token)) {
        loading = ""
        changed.Fire()
      }
    }
  }
  /** @param {number} token @param {number} deadline */
  async function poll(token, deadline) {
    timer = undefined
    if (!current(token) || !attempt) return
    if (System.Now() >= deadline) {
      cancel()
      message = "Sign-in expired. Start again."
      changed.Fire()
      return
    }
    try {
      const status = await rpc("linearSignInStatus", { attemptID: attempt.attemptID })
      if (!current(token)) return
      if (status.status !== "pending") {
        attempt = undefined
        cancel()
        if (status.status === "complete") {
          records.reset()
          void load()
        } else {
          message = status.message || "Sign-in failed. Start again."
          changed.Fire()
        }
        return
      }
    } catch {
      if (!current(token)) return
      message = "Could not check sign-in. Retrying…"
      changed.Fire()
    }
    timer = task.delay(1, () => void poll(token, deadline))
  }
  async function signIn() {
    if (attempt || loading) return
    timer?.cancel()
    const token = ++version
    loading = "sign-in"
    message = ""
    changed.Fire()
    try {
      const login = await rpc("linearSignIn", {})
      if (login.status === "unavailable") throw new Error("Sign-in unavailable")
      if (!current(token) || !/^https:\/\/[^/\s]+(?:\/|$)/i.test(login.url)) {
        await rpc("linearSignInCancel", { attemptID: login.attemptID })
        throw new Error("Sign-in cancelled")
      }
      attempt = login
      System.OpenExternal(login.url)
      const deadline = login.expires > 1e12 ? login.expires : System.Now() + 600000
      timer = task.delay(1, () => void poll(token, deadline))
    } catch {
      if (current(token)) {
        if (attempt) cancel()
        message = "Could not start Linear sign-in."
        changed.Fire()
      }
    } finally {
      if (current(token)) {
        loading = ""
        changed.Fire()
      }
    }
  }
  async function submit() {
    const text = code.Text().trim()
    if (!text || !attempt || sending) return
    const token = version
    sending = true
    changed.Fire()
    try {
      const result = await rpc("linearSignInComplete", { attemptID: attempt.attemptID, code: text })
      if (current(token)) {
        message = result.ok ? "" : result.output
        if (result.ok) code.SetText("")
      }
    } catch {
      if (current(token)) message = "Could not submit the code."
    } finally {
      if (current(token)) {
        sending = false
        changed.Fire()
      }
    }
  }
  function render() {
    changed.Version()
    const hidden = new Set(records.teams.Get().hidden)
    const status =
      account?.status === "none" ? "No Linear MCP server configured" : account?.status.replace("_", " ") || ""
    const user = account?.viewer?.name || account?.account
    const children = [
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ...(loading === "load"
          ? [ui.loader({ size: 10 }), ui.text("Checking your account", { size: 13, color: "text-muted", grow: 1 })]
          : [
              ui.text([user, status].filter(Boolean).join(" · "), {
                grow: 1,
                minW: 0,
                truncate: true,
                weight: "medium",
              }),
            ]),
        ...(attempt
          ? [
              ui.button({
                key: "loom-login-cancel",
                text: "Cancel",
                size: "small",
                onPress: () => {
                  cancel()
                  void load()
                },
              }),
            ]
          : [
              buttons.button({
                key: "loom-login-refresh",
                text: "Refresh",
                size: "small",
                busy: loading === "refresh",
                disabled: !!loading,
                onPress: () => void load(true),
              }),
              ...(account?.canSignIn
                ? [
                    buttons.button({
                      key: "loom-login",
                      text: user ? "Reconnect" : "Sign in",
                      size: "small",
                      busy: loading === "sign-in",
                      disabled: !!loading,
                      onPress: () => void signIn(),
                    }),
                  ]
                : []),
            ]),
      ]),
    ]
    if (attempt) {
      children.push(ui.text("Complete sign-in in your browser.", { size: 13 }))
      if (attempt.mode === "code" || attempt.paste)
        children.push(
          ui.row({ gap: 6, w: "full", align: "center" }, [
            ui.field({
              key: "loom-login-code",
              editor: code,
              placeholder: "Code or redirect URL",
              grow: 1,
              minW: 0,
              onSubmit: () => void submit(),
            }),
            buttons.button({
              key: "loom-login-submit",
              text: "Submit",
              size: "small",
              busy: sending,
              onPress: () => void submit(),
            }),
          ]),
        )
    }
    if (message) children.push(ui.text(message, { size: 13, color: "text-muted" }))
    children.push(
      ui.row({ align: "center", w: "full" }, [
        ui.text("Show Sprint in pull requests", { grow: 1 }),
        ui.switch({
          key: "loom-sprint-enabled",
          label: "Show Sprint",
          checked: records.enabled.Get().shown,
          onChange: () => records.enabled.Set({ shown: !records.enabled.Get().shown }),
        }),
      ]),
    )
    for (const team of teams) {
      children.push(
        ui.row({ align: "center", w: "full", gap: 6 }, [
          ui.text([team.name, team.cycle].filter(Boolean).join(" · "), { grow: 1, minW: 0, truncate: true }),
          ui.switch({
            key: "loom-team-" + team.id,
            label: team.name,
            checked: !hidden.has(team.id),
            onChange: () => {
              const next = new Set(records.teams.Get().hidden)
              if (next.has(team.id)) next.delete(team.id)
              else next.add(team.id)
              records.teams.Set({ hidden: Array.from(next) })
            },
          }),
        ]),
      )
    }
    return teamList.frame({ key: "loom-linear-list", w: "full", h: "full", pad: 16, gap: 14, scrollY: true }, children)
  }
  function open() {
    if (Dialog.IsOpen("linear")) return
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    Dialog.Open("linear")
    void load()
  }
  ctx.AddDialog({ id: "linear", title: "Linear account and teams", size: "large", render, onDismiss: cancel })
  addSetting(ctx, {
    id: "linear-account",
    title: "Linear account and teams",
    description: "Connect Linear and choose which teams appear in Sprint.",
    render: () => ui.button({ text: "Manage", size: "small", onPress: open }),
  })
  ctx.AddCommand({ id: "linear", title: "Loom: Linear account and teams", run: open })
  ctx.Disposing.Connect(cancel)
  return open
}
module.exports = { installLinear }
