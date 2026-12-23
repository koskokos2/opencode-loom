const { savedValue } = require("./stores")
const { addSetting } = require("./settings-page")

// Terminal apps can execute a file passed to them. Only offer known macOS
// editors and Finder for files, including when Desktop adds another app.
const editors = new Set([
  "vscode",
  "cursor",
  "zed",
  "textmate",
  "antigravity",
  "xcode",
  "android-studio",
  "sublime-text",
  "webstorm",
])
const terminals = new Set(["terminal", "iterm2", "ghostty", "warp"])
/** @param {OpenInApp} app */
const fileApp = (app) => app.id === "finder" || editors.has(app.id)

/** @param {string} file */
function localFile(file) {
  return (
    !file.includes("\0") &&
    !file.includes("\\") &&
    !/^[a-z]:/i.test(file) &&
    file.split("/").every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
  )
}

/** An absolute folder and its separator, on macOS, Linux or Windows. @param {string} directory */
function absolute(directory) {
  if (directory.startsWith("/")) return { root: directory.replace(/\/+$/, "") || "/", separator: "/" }
  if (!/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/])/i.test(directory)) return
  const root = directory.replace(/[\\/]+$/, "")
  // Without its separator, a drive means that drive's current folder.
  return { root: root.length === 2 ? root + "\\" : root, separator: "\\" }
}

/** @param {OpenInApp[]} apps @param {string} choice */
function preferredApp(apps, choice) {
  if (choice === "automatic") return apps.find((app) => app.id === "cursor") ?? apps.find((app) => app.id === "vscode")
  return apps.find((app) => app.id === choice)
}

/** @param {WindowContext} ctx @param {()=>boolean} disposed */
function installOpenFolder(ctx, disposed) {
  const { Dialog, Toast, System, Workspace, Store } = ctx.services
  const selection = savedValue(Store, "openIn", { app: "auto" })
  // Desktop's first call starts background detection and can return only
  // Finder. Start it before restoring a saved panel or opening a chooser.
  if (selection.Get().app !== "none") Workspace.OpenInApps()
  addSetting(ctx, {
    id: "open-in",
    title: "Open folder in",
    description:
      "Also applies to files in Git changes and PR threads. Automatic uses Cursor, then VS Code. Terminals open folders only.",
    render: () => {
      const ui = require("@opencode/ui")
      const apps = Workspace.OpenInApps()
      const { app } = selection.Get()
      const options = [
        { value: "auto", label: "Choose each time" },
        { value: "automatic", label: `Automatic (${preferredApp(apps, "automatic")?.name ?? "Off"})` },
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
  /** @returns {import("../src/changes-panel/page-state").EditorAction | undefined} */
  function describe() {
    const { app } = selection.Get()
    if (app === "none") return
    const apps = Workspace.OpenInApps()
    const chosen = preferredApp(apps, app)
    if (!chosen) {
      if (app === "automatic") return
      return { label: "Open in editor", icon: "editor", files: true }
    }
    const icon = chosen.id === "finder" ? "folder" : terminals.has(chosen.id) ? "terminal" : "editor"
    return { label: "Open in " + chosen.name, icon, files: fileApp(chosen) }
  }
  /** @param {string} directory @param {string} [file] @param {()=>boolean} [current] */
  async function open(directory, file, current = () => true) {
    const { app } = selection.Get()
    const folder = absolute(directory)
    if (app === "none" || !folder || disposed() || !current()) return
    if (file !== undefined && !localFile(file)) return
    const { root, separator } = folder
    const path = file
      ? (root.endsWith(separator) ? root : root + separator) + file.replaceAll("/", separator)
      : directory
    const inFolder = () => Workspace.Relative(path, root)?.replaceAll(separator, "/") === file
    const valid = () => !disposed() && current() && selection.Get().app === app
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    try {
      const apps = Workspace.OpenInApps()
      const preferred = preferredApp(apps, app)
      if ((!preferred && app === "automatic") || (file && preferred && !fileApp(preferred))) return
      if (file) {
        const stat = await Workspace.StatAsync(path)
        if (!valid()) return
        if (!stat.exists || stat.isDir || !inFolder())
          return Toast.Error("This file is unavailable in the current checkout.")
      }
      const choices = file ? apps.filter(fileApp) : apps
      const id = preferred
        ? preferred.id
        : await Dialog.SelectAsync({
            title: "Open in editor",
            body: path,
            options: [
              ...choices.map((item) => ({ value: item.id, label: item.name })),
              { value: "copy-path", label: "Copy path" },
            ],
          })
      if (!id || !valid() || (file && !inFolder())) return
      if (id === "copy-path") System.CopyText(path)
      else if (choices.some((item) => item.id === id)) {
        if (id === "finder") System.Reveal(path)
        else Workspace.OpenIn(id, path)
      }
    } catch {
      if (valid())
        Toast.Error(
          file
            ? "Could not open this file in the current checkout."
            : "Could not open this folder. Try Reveal or Copy path.",
        )
    }
  }
  return { open, describe, changed: selection.Changed }
}
module.exports = { installOpenFolder, localFile }
