const { actions, labels } = require("./git-model")

/** @param {WindowContext} ctx @param {ReturnType<typeof import("./git-actions").installGit>} git
 * @param {string} directory @param {GitState|undefined} state @param {UiEvent} [event] */
function folderCommands(ctx, git, directory, state, event) {
  const { App, System } = ctx.services
  const active = git.running.get(directory)
  const alternate = App.Platform === "macos" ? event?.alt : event?.shift
  const commands = state ? actions(state) : []
  // Rune menus capture modifiers at opening and offer both choices.
  if (alternate) commands.sort((a, b) => Number(b === "rebase") - Number(a === "rebase"))
  const paths = [
    { id: "reveal", title: "Reveal" },
    { id: "copy", title: "Copy path" },
  ]
  /** @type {MenuEntry[]} */
  const items = [
    ...(active
      ? [{ id: "output", title: "Show Git output" }]
      : commands.map((action) => ({ id: action, title: labels[action], danger: action === "discard" }))),
    ...(state ? [{ id: "activity", title: "Git activity" }] : []),
    { kind: "separator" },
    ...git.trees.items(directory),
    { id: "watcher", title: "Git status and setup" },
    ...(git.openIn.enabled() ? [{ id: "open-in", title: "Open in editor" }] : []),
    ...(alternate ? paths.reverse() : paths),
  ]
  /** @param {string} id */
  function run(id) {
    const command = commands.find((action) => action === id)
    if (command) void git.request(command, directory)
    if (id === "output" && active) git.show(active)
    if (id === "open-in") void git.openIn.open(directory)
    if (id === "watcher") git.watcher(directory)
    if (id === "activity") git.backups.timeline(directory)
    if (id === "worktree-create" || id === "worktree-remove") void git.trees.run(id, directory)
    if (id === "reveal") System.Reveal(directory)
    if (id === "copy") System.CopyText(directory)
  }
  return { items, run }
}
module.exports = { folderCommands }
