const ui = require("@opencode/ui")
const { savedValue } = require("./stores")

/** @param {WindowContext} ctx @param {()=>boolean} disposed */
function installOpenFolder(ctx, disposed) {
  const { Dialog, Toast, System, Workspace, Store } = ctx.services
  const selection = savedValue(Store, "openIn", { app: "auto" })
  ctx.AddSetting({
    id: "open-in",
    title: "Open folder in",
    render: () => {
      const apps = Workspace.OpenInApps()
      const { app } = selection.Get()
      const options = [
        { value: "auto", label: "Choose each time" },
        ...apps.map((item) => ({ value: item.id, label: item.name })),
        { value: "none", label: "Off" },
      ]
      if (!options.some((option) => option.value === app)) options.push({ value: app, label: "Unavailable · " + app })
      return ui.select({
        key: "loom-editor-default",
        label: "Open folder in",
        options,
        value: app,
        onChange: ({ value }) => {
          if (value) selection.Set({ app: value })
        },
      })
    },
  })
  /** @param {string} directory */
  async function open(directory) {
    const { app } = selection.Get()
    if (app === "none") return
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    try {
      const apps = Workspace.OpenInApps()
      const preferred = app !== "auto" && apps.find((item) => item.id === app)
      const id = preferred
        ? preferred.id
        : await Dialog.SelectAsync({
            title: "Open in editor",
            body: directory,
            options: [
              ...apps.map((item) => ({ value: item.id, label: item.name })),
              { value: "copy-path", label: "Copy path" },
            ],
          })
      if (!id || disposed()) return
      if (id === "copy-path") System.CopyText(directory)
      else if (apps.some((item) => item.id === id)) Workspace.OpenIn(id, directory)
    } catch {
      if (!disposed()) Toast.Error("Could not open this folder. Try Reveal or Copy path.")
    }
  }
  return { open, enabled: () => selection.Get().app !== "none" }
}
module.exports = { installOpenFolder }
