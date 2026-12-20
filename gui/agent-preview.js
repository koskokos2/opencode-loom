const ui = require("@opencode/ui")
const { savedValue } = require("./stores")
const { status } = require("./model")
const { titleScroll } = require("./title-scroll")
const { relativeTime, RELATIVE_TIME_TICK_MS } = require("./generated/agent-activity")

/** @param {WindowContext} ctx @param {TreeData} data */
function installPreview(ctx, data) {
  const { Sessions, Tabs, Dialog, Store, System } = ctx.services
  const { agents } = data
  const titles = titleScroll(ctx)
  const preference = savedValue(Store, "agentPreview", { mode: "hover" })
  const time = savedValue(Store, "activityTime", { shown: false })
  const labels = ctx.CreateSignal()
  /** @type {TaskHandle | undefined} */
  let refresh
  ctx.Disposing.Connect(() => refresh?.cancel())
  ctx.AddSetting({
    id: "activity-time",
    title: "Show last activity time",
    description: "Show how long ago an idle session last ran. Always shown in All.",
    render: () =>
      ui.switch({
        label: "Show last activity time",
        checked: time.Get().shown,
        onChange: () => time.Set({ shown: !time.Get().shown }),
      }),
  })
  /** @param {boolean} dialog */
  function version(dialog) {
    const showTime = dialog || time.Get().shown
    if (showTime && !refresh)
      refresh = task.delay(RELATIVE_TIME_TICK_MS / 1000, () => {
        refresh = undefined
        labels.Fire()
      })
    return [
      agents.clockVersion(),
      agents.detail.Version(),
      preference.Version(),
      showTime ? labels.Version() : -1,
      titles.version(),
    ]
  }
  /** @param {Item} item @param {boolean} dialog */
  function lastActive(item, dialog) {
    return item.updated && (dialog || time.Get().shown) ? relativeTime(item.updated, System.Now()) : ""
  }
  let selected = ""
  ctx.AddSetting({
    id: "agent-preview",
    title: "Agent activity previews",
    description: "Show a summary on hover or click a session’s status mark to see details.",
    render: () =>
      ui.select({
        label: "Agent activity previews",
        value: preference.Get().mode,
        options: [
          { value: "hover", label: "Hover and click" },
          { value: "click", label: "Click only" },
          { value: "off", label: "Off" },
        ],
        onChange: ({ value }) => {
          if (value) preference.Set({ mode: value })
        },
      }),
  })
  /** @param {Item} item @param {Set<string>} marks */
  function summary(item, marks) {
    const id = item.id
    const kind = status(item, marks)
    const run = agents.observed().run(id)
    const elapsed = agents.elapsed(id)
    const state =
      kind === "waiting"
        ? item.status === "waiting-question"
          ? "Waiting for an answer"
          : "Waiting for permission"
        : kind === "running"
          ? "Running"
          : kind === "error"
            ? "Failed"
            : kind === "unread"
              ? "Unread"
              : "Idle"
    const tools = agents.observed().tools(id)
    const last = run?.last ? `${run.failed ? "Failed" : "Last tool"}: ${run.last}` : ""
    const hint =
      run && run.failures > 1
        ? `${run.failed} failed ${run.failures} times in a row`
        : kind === "running" && System.Now() - (run?.at ?? agents.running.get(id)?.start ?? System.Now()) >= 300000
          ? "No progress observed for five minutes"
          : ""
    return [
      [state, elapsed, run?.model].filter(Boolean).join(" · "),
      tools.length && elapsed ? `Using ${tools.slice(0, 3).join(", ")}` : last,
      hint,
    ].filter(Boolean)
  }
  /** @param {string} id */
  function open(id) {
    Dialog.Close()
    Tabs.Open({ sessionId: id, server: "local" })
  }
  function render() {
    const { groups, pinned } = data.groups()
    agents.detail.Version()
    agents.clockVersion()
    const pin = pinned.find((p) => p.item.id === selected)
    const group = pin?.group || groups.find((g) => g.items.some((i) => i.id === selected))
    const item = pin?.item || group?.items.find((i) => i.id === selected)
    if (!item || !group) return ui.text("This session is no longer listed.", { pad: 12 })
    const session = Sessions.Get(item.id, "local")
    const run = agents.observed().run(item.id)
    const lines = summary(item, data.unread())
    const children = agents.children.get(item.id) || []
    const model = session?.usageModelId || session?.modelId
    const info = [
      !run?.model && model ? model : "",
      run?.tokens
        ? `${run.tokens} observed tokens`
        : session?.usage
          ? `${session.usage.input + session.usage.output} tokens in last step`
          : "",
      run?.cost ? `$${run.cost.toFixed(4)} observed` : session?.cost ? `$${session.cost.toFixed(4)} total` : "",
    ].filter(Boolean)
    const active = children.filter((c) => c.busy || c.status?.startsWith("waiting") || c.status === "busy")
    const waiting = active.find((c) => c.status?.startsWith("waiting"))
    const body = [
      ui.text(group.name, { size: 12, color: "text-muted", help: group.path }),
      ui.text(item.title, { size: 17, weight: "semibold", truncate: true }),
      ...lines.map((line) => ui.text(line, { size: 13, wrap: true, w: "full" })),
      ...(info.length ? [ui.text(info.join(" · "), { color: "text-muted", size: 12, wrap: true, w: "full" })] : []),
    ]
    if (!run) body.push(ui.text("No steps observed in this window yet.", { color: "text-muted", size: 13 }))
    if (run?.tests.length)
      body.push(
        ui.text(
          `Test commands: ${run.tests.filter((t) => t.ok).length} passed · ${run.tests.filter((t) => !t.ok).length} failed`,
          { size: 13 },
        ),
      )
    for (const section of [
      { label: "Tasks", rows: run?.tasks },
      { label: "Reported files", rows: run?.files.map((file) => file.path) },
    ]) {
      if (!section.rows?.length) continue
      body.push(ui.text(section.label, { size: 13, weight: "semibold", mt: 6 }))
      for (const text of section.rows.slice(-20)) body.push(ui.text(text, { size: 13, truncate: true, help: text }))
      if (section.rows.length > 20) body.push(ui.text("Showing the last 20", { size: 12, color: "text-muted" }))
    }
    if (active.length) body.push(ui.text("Active subagents", { size: 13, weight: "semibold", mt: 6 }))
    for (const child of active.slice(0, 20))
      body.push(
        ui.button({
          key: "loom-child-" + child.id,
          text: child.title || "Subagent",
          size: "small",
          variant: "ghost",
          onPress: () => open(child.id),
        }),
      )
    return ui.col({ key: "loom-agent-preview", w: "full", pad: 14, gap: 14 }, [
      ui.col({ w: "full", maxH: 360, gap: 6, scrollY: true }, body),
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.button({
          key: "loom-agent-open",
          text: item.status?.startsWith("waiting") ? "Open request" : "Open session",
          size: "small",
          onPress: () => open(waiting?.id || item.id),
        }),
        ui.button({
          key: "loom-agent-changes",
          text: "Changes",
          size: "small",
          variant: "ghost",
          onPress: () => void data.changes.working(group.path, item.id),
        }),
        ui.button({
          key: "loom-agent-close",
          text: "Close",
          size: "small",
          variant: "ghost",
          onPress: () => Dialog.Close(),
        }),
      ]),
    ])
  }
  ctx.AddDialog({ id: "agent-activity", title: "Agent activity", size: "normal", render })
  const enabled = () => preference.Get().mode !== "off"
  /** @param {string} id */
  function show(id) {
    if (!enabled()) return
    selected = id
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    Dialog.Open("agent-activity")
  }
  /** @param {Item} item @param {Set<string>} marks */
  function help(item, marks) {
    if (item.draft || preference.Get().mode !== "hover") return item.title
    return [item.title, ...summary(item, marks)].join("\n")
  }
  return { show, enabled, help, version, lastActive, titles }
}
module.exports = { installPreview }
