const ui = require("@opencode/ui")

/** @param {WindowContext} ctx @param {string} key @param {string} what @param {string} value */
function copyControl(ctx, key, what, value) {
  const label = "Copy " + what
  return ui.box(
    {
      key,
      role: "button",
      label,
      help: label,
      focusable: true,
      center: true,
      w: 24,
      h: 24,
      radius: 5,
      hover: "surface-hover",
      onPress: () => {
        ctx.services.System.CopyText(value)
        ctx.services.Toast.Show({ title: "Copied " + what })
      },
    },
    [ui.icon("copy", { size: 16, color: "icon-weak", hoverGroupColor: "text-strong" })],
  )
}
module.exports = { copyControl }
