const ui = require("@opencode/ui")
/** @param {WindowContext} ctx @param {Rpc} rpc */
function quickAction(ctx, rpc) {
  const { App, Dialog, Toast } = ctx.services
  if (App.Platform !== "macos") return
  let busy = false
  async function install() {
    if (busy) return
    busy = true
    try {
      const { installed, supported } = await rpc("quickActionStatus", {})
      if (!supported) return Toast.Error("Quick Actions require a local macOS server.")
      if (
        !(await Dialog.ConfirmAsync({
          title: `${installed ? "Replace" : "Install"} Review PR in Loom?`,
          body: "Adds a macOS service that copies a selected PR link and presses ⌘⌥⇧E in OpenCode. Keep the default Review PR shortcut. If macOS blocks the keystroke, press it yourself or allow the service in Privacy & Security → Accessibility.",
          confirmLabel: installed ? "Replace" : "Install",
          destructive: installed,
        }))
      )
        return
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
    }
  }
  ctx.AddSetting({
    id: "review-quick-action",
    title: "Review PR in Loom",
    description: "Install or replace the macOS Quick Action for selected GitHub links.",
    render: () => ui.button({ text: "Set up", size: "small", onPress: () => void install() }),
  })
}
module.exports = { quickAction }
