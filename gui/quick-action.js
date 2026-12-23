const { busyButtons } = require("./busy-buttons")
const { addSetting } = require("./settings-page")
/** @param {WindowContext} ctx @param {Rpc} rpc */
function quickAction(ctx, rpc) {
  const { App, Toast } = ctx.services
  if (App.Platform !== "macos") return
  let busy = false
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  async function install() {
    if (busy) return
    busy = true
    changed.Fire()
    try {
      const { supported } = await rpc("quickActionStatus", {})
      if (!supported) return Toast.Error("Quick Actions require a local macOS server.")
      const result = await rpc("installQuickAction", {})
      if (result.ok)
        Toast.Show({
          title: "Installed Review PR in Loom",
          description: "Select a GitHub PR link and choose Services → Review PR in Loom.",
        })
      else Toast.Error(result.output || "Could not install the Quick Action.")
    } catch {
      Toast.Error("Could not reach the Loom server.")
    } finally {
      busy = false
      changed.Fire()
    }
  }
  addSetting(ctx, {
    id: "review-quick-action",
    title: "Review PR in Loom",
    description:
      "The macOS service copies a selected GitHub PR link and presses ⌘⌥⇧E in OpenCode. Keep the default shortcut.",
    render: () => {
      changed.Version()
      return buttons.button({
        key: "loom-quick-action",
        text: "Install or replace",
        size: "small",
        busy,
        onPress: () => void install(),
      })
    },
  })
}
module.exports = { quickAction }
