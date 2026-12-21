const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { savedValue } = require("./stores")
const { status } = require("./model")
const { titleScroll } = require("./title-scroll")
const { activityHover } = require("./activity-hover")
const { relativeTime, formatElapsed, RELATIVE_TIME_TICK_MS } = require("./generated/agent-activity")

/** @param {string[]} tasks */
function taskRows(tasks) {
  if (!tasks.length) return []
  const done = tasks.filter((task) => task.startsWith("✓ ")).length
  const progress = ui.box(
    {
      key: "loom-task-progress",
      w: "full",
      h: 6,
      radius: 3,
      fill: "surface-3",
      clip: true,
      label: `${done} of ${tasks.length} tasks complete`,
    },
    [ui.box({ h: 6, w: `${(100 * done) / tasks.length}%`, fill: "status-info", radius: 3 }, [])],
  )
  return [progress, ...tasks.map((task) => ui.text(task, { size: 13, w: "full", wrap: true }))]
}

/** @param {WindowContext} ctx @param {TreeData} data */
function installPreview(ctx, data) {
  const card = scrollFades(ctx)
  const dialogBody = scrollFades(ctx, "surface-1")
  const { Sessions, Tabs, Dialog, Store, System, Popover } = ctx.services
  const changed = ctx.CreateSignal()
  let expanded = false
  let anchored = false
  const { agents } = data
  const titles = titleScroll(ctx)
  const preference = savedValue(Store, "agentPreview", { mode: "hover" })
  const hover = activityHover(
    ctx,
    () => preference.Get().mode === "hover",
    (id) => {
      if (selected !== id) expanded = false
      selected = id
      anchored = true
      return render()
    },
  )
  preference.Changed.Connect(hover.hide)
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
    description: "Hover a session for activity details or click its status mark to pin the card.",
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
    return {
      state,
      elapsed,
      run,
      tool: tools.length && elapsed ? `Using ${tools.slice(0, 3).join(", ")}` : last,
      hint,
    }
  }
  function close() {
    hover.hide()
    if (anchored) {
      if (Popover.IsOpen("activity-card")) Popover.Close()
    } else Dialog.Close()
  }
  /** @param {string} id */
  function open(id) {
    close()
    Tabs.Open({ sessionId: id, server: "local" })
  }
  function render() {
    changed.Version()
    const { groups, pinned } = data.groups()
    agents.detail.Version()
    agents.clockVersion()
    const pin = pinned.find((p) => p.item.id === selected)
    const group = pin?.group || groups.find((g) => g.items.some((i) => i.id === selected))
    const item = pin?.item || group?.items.find((i) => i.id === selected)
    if (!item || !group)
      return ui.box({ pad: 12, fill: "bg-base", radius: 12 }, [ui.text("This session is no longer listed.")])
    const session = Sessions.Get(item.id, "local")
    const { state, tool, hint, run, elapsed } = summary(item, data.unread())
    const lastActivity =
      run &&
      (elapsed
        ? formatElapsed(Math.max(0, System.Now() - run.at)) + " ago"
        : ctx.services.I18n.Date(run.at, "monthDayTime"))
    const children = agents.children.get(item.id) || []
    const model = session?.usageModelId || session?.modelId
    const info = [
      run?.model || model || "",
      run?.tokens
        ? `${run.tokens} observed tokens`
        : session?.usage
          ? `${session.usage.input + session.usage.output} tokens in last step`
          : "",
      run?.cost ? `$${run.cost.toFixed(4)} observed` : session?.cost ? `$${session.cost.toFixed(4)} total` : "",
    ].filter(Boolean)
    const active = children.filter((c) => c.busy || c.status?.startsWith("waiting") || c.status === "busy")
    const waiting = active.find((c) => c.status?.startsWith("waiting"))
    const header = ui.row({ w: "full", align: "center", gap: 8 }, [
      ui.text(item.title, {
        key: "loom-agent-title",
        grow: 1,
        minW: 0,
        weight: "semibold",
        size: 13,
        wrap: true,
        maxLines: 2,
        help: item.title + "\n" + group.path,
      }),
      ...(elapsed ? [ui.text(elapsed, { key: "loom-agent-time", size: 12, color: "text-muted", tabular: true })] : []),
      ui.iconButton({
        key: "loom-agent-close",
        label: "Close",
        icon: "close-small",
        size: "small",
        variant: "ghost-muted",
        onPress: close,
      }),
    ])
    const body = [
      ui.text(state, {
        key: "loom-agent-state",
        size: 13,
        color: waiting || item.status?.startsWith("waiting") ? "status-warning" : "text-base",
      }),
      ...(tool ? [ui.text(tool, { size: 13, wrap: true, w: "full" })] : []),
      ui.text(lastActivity ? `${group.name} · Last activity · ${lastActivity}` : group.name, {
        size: 12,
        color: "text-muted",
        help: group.path,
        wrap: true,
        w: "full",
      }),
      ...(hint ? [ui.text(hint, { size: 13, wrap: true, w: "full", color: "status-warning" })] : []),
    ]
    if (!run) body.push(ui.text("No steps observed in this window yet.", { color: "text-muted", size: 13 }))
    if (run) body.push(...taskRows(run.tasks))
    if (run?.files.length) {
      const label = `Files reported this run · ${run.files.length}`
      body.push(
        ui.row(
          {
            key: "loom-agent-files",
            w: "full",
            role: "button",
            focusable: true,
            label,
            align: "center",
            gap: 4,
            hover: "surface-hover",
            radius: 4,
            h: 22,
            onPress: () => {
              expanded = !expanded
              changed.Fire()
            },
          },
          [
            ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-base" }),
            ui.text(label, { size: 13 }),
          ],
        ),
      )
      if (expanded)
        for (const file of run.files)
          body.push(ui.text(file.path, { size: 12, w: "full", wrap: true, help: file.path }))
    }
    if (run?.tests.length)
      body.push(
        ui.text(
          `Test commands: ${run.tests.filter((t) => t.ok).length} passed · ${run.tests.filter((t) => !t.ok).length} failed`,
          { size: 12, color: "text-muted", wrap: true, w: "full" },
        ),
      )
    for (const child of active.slice(0, 20))
      body.push(
        ui.button({
          key: "loom-child-" + child.id,
          text: "↳ " + (child.title || "Subagent"),
          size: "small",
          variant: "ghost",
          onPress: () => open(child.id),
        }),
      )
    if (info.length) body.push(ui.text(info.join(" · "), { color: "text-muted", size: 12, wrap: true, w: "full" }))
    const bodyHeight = anchored ? hover.bodyHeight() : 320
    return ui.col(
      {
        key: "loom-agent-preview",
        w: anchored ? 320 : "full",
        pad: 14,
        gap: 6,
        radius: anchored ? 12 : 0,
        fill: anchored ? "bg-base" : undefined,
        border: anchored ? "border-weak" : undefined,
      },
      [
        header,
        (anchored ? card : dialogBody).frame(
          { key: "loom-agent-list", w: "full", maxH: bodyHeight, gap: 6, scrollY: true },
          body,
        ),
        ui.row({ w: "full", gap: 8, mt: 6, align: "center", justify: "end" }, [
          ui.button({
            key: "loom-agent-changes",
            text: "Changes",
            size: "small",
            variant: "ghost",
            onPress: () => {
              close()
              void data.changes.working(group.path, item.id)
            },
          }),
          ui.button({
            key: "loom-agent-open",
            text: waiting || item.status?.startsWith("waiting") ? "Open request" : "Open session",
            size: "small",
            variant: "neutral",
            onPress: () => open(waiting?.id || item.id),
          }),
        ]),
      ],
    )
  }
  ctx.AddDialog({ id: "agent-activity", title: "Agent activity", size: "small", render })
  ctx.AddPopover({ id: "activity-card", title: "Agent activity", width: 320, render })
  const enabled = () => preference.Get().mode !== "off"
  /** @param {string} id @param {string} [anchorKey] */
  function show(id, anchorKey) {
    if (!enabled()) return
    hover.hide()
    selected = id
    expanded = false
    anchored = !!anchorKey
    // Anchor to the row: the timer itself disappears when the agent finishes.
    if (anchorKey)
      return Popover.Open({
        id: "activity-card",
        anchorKey,
        triggerKey: anchorKey,
        side: "right",
        align: "center",
        gap: 8,
      })
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    Dialog.Open("agent-activity")
  }
  /** @param {Item} item @param {boolean} dialog */
  function help(item, dialog) {
    if (dialog || item.draft || preference.Get().mode !== "hover") return item.title
  }
  return { show, enabled, help, version, lastActive, titles, hover }
}
module.exports = { installPreview }
