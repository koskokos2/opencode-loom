const { labels } = require("./git-model")

/** @type {Partial<Record<Platform,string>>} */
const fileManagers = { macos: "Finder", windows: "File Explorer" }

// Mirrors the 2.5 folder menu. Desktop reports Option on the opening
// event, so choose one label and action for each position at that point.
/** @param {WindowContext} ctx @param {ReturnType<typeof import("./git-actions").installGit>} git
 * @param {string} directory @param {GitState|undefined} state @param {BranchPr|undefined} pr @param {UiEvent} [event] */
function folderCommands(ctx, git, directory, state, pr, event) {
  const { App, System } = ctx.services
  const alternate = App.Platform === "macos" ? event?.alt : event?.shift
  const editor = git.openIn.describe()
  const preferred = pr?.branch === state?.branch && pr?.state !== "merged" ? pr?.base : undefined
  const base =
    state?.branch &&
    state.base &&
    state.baseBehind !== undefined &&
    (state.branch === state.base || pr?.state !== "merged") &&
    (!preferred || preferred === state.base)
      ? state.branch === state.base
        ? `origin/${state.base}`
        : state.base
      : undefined
  const merge = alternate ? "rebase" : "merge"
  /** @type {MenuEntry[]} */
  const items = [
    alternate ? { id: "discard", title: labels.discard } : { id: "changes", title: "Changes" },
    alternate ? { id: "copy-pr", title: "Copy PR link", enabled: !!pr } : { id: "review", title: "Review PR" },
    ...(editor && editor.icon !== "folder" ? [{ id: "open-in", title: editor.label }] : []),
    alternate
      ? { id: "copy", title: "Copy path" }
      : { id: "reveal", title: `Reveal in ${fileManagers[App.Platform] || "File Manager"}` },
    { kind: "separator" },
    { id: "pull", title: labels.pull },
    { id: "push", title: labels.push },
    ...(base
      ? [
          {
            id: merge,
            title: `${labels[merge]} ${base}`,
            detail: String(state?.baseBehind),
            enabled: !!state?.baseBehind,
          },
        ]
      : []),
    { id: "switch", title: labels.switch },
    { id: "activity", title: "Git activity" },
    { kind: "separator" },
  ]
  /** @param {string} id */
  function run(id) {
    if (id === "pull" || id === "push" || id === "switch" || id === "discard" || id === "merge" || id === "rebase")
      void git.request(id, directory)
    if (id === "open-in") void git.openIn.open(directory)
    if (id === "activity") git.backups.timeline(directory)
    if (id === "worktree-remove") void git.trees.run(id, directory)
    if (id === "reveal") System.Reveal(directory)
    if (id === "copy") System.CopyText(directory)
    if (id === "copy-pr" && pr) System.CopyText(pr.url)
  }
  return { items, run }
}
module.exports = { folderCommands }
