const ui = require("@opencode/ui")
const { savedValue } = require("./stores")
const { relativeTime, RELATIVE_TIME_TICK_MS } = require("./generated/agent-activity")
const { addSetting } = require("./settings-page")

/** @param {WindowContext} ctx @param {TreeData} data */
function installActivityTime(ctx, data) {
  const { Store, System } = ctx.services
  const { agents } = data
  const time = savedValue(Store, "activityTime", { shown: false })
  const labels = ctx.CreateSignal()
  /** @type {TaskHandle | undefined} */
  let refresh
  ctx.Disposing.Connect(() => refresh?.cancel())
  addSetting(ctx, {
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
    return [agents.clockVersion(), showTime ? labels.Version() : -1]
  }
  /** @param {Item} item @param {boolean} dialog */
  function lastActive(item, dialog) {
    return item.updated && (dialog || time.Get().shown) ? relativeTime(item.updated, System.Now()) : ""
  }
  return { version, lastActive }
}
module.exports = { installActivityTime }
