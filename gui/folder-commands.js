const { actions, labels } = require("./git-model")

/** @param {WindowContext} ctx @param {ReturnType<typeof import("./git-actions").installGit>} git
 * @param {string} directory @param {GitState|undefined} state @param {BranchPr|undefined} pr @param {UiEvent} [event] */
function folderCommands(ctx, git, directory, state, pr, event) {
  const { App, System } = ctx.services
  const active = git.running.get(directory)
  const alternate = App.Platform === "macos" ? event?.alt : event?.shift
  const commands = state ? actions(state) : []
  // Desktop supplies Option at opening. Keep the other action reachable
  // without reopening the menu or adding a second row for every variant.
  /** @type {MenuEntry[]} */
  const more = []
  /** @param {MenuEntry} primary @param {MenuEntry|undefined} other */
  function pair(primary, other) {
    if (!other) return primary
    more.push(alternate ? primary : other)
    return alternate ? other : primary
  }
  const base = pr?.branch === state?.branch && pr?.state !== "merged" ? pr?.base || state?.base : state?.base
  const trees = git.trees.items(directory)
  const editor = git.openIn.describe()
  /** @type {Record<string,string>} */
  const icons = {
    pull: "arrow-down-to-line",
    push: "arrow-up",
    switch: "branch",
    merge: "branch-out",
    rebase: "branch-out",
  }
  /** @type {Record<string,string|undefined>} */
  const details = {
    pull: state?.behind ? `↓ ${state.behind}` : undefined,
    push: state?.ahead ? `↑ ${state.ahead}` : undefined,
    switch: state?.branch,
    merge: base && `origin/${base}`,
    rebase: base && `origin/${base}`,
  }
  /** @type {MenuEntry[]} */
  const items = [
    pair(
      { id: "changes", title: "Changes", icon: "review", detail: state?.changes ? String(state.changes) : undefined },
      !active && commands.includes("discard")
        ? { id: "discard", title: labels.discard, icon: "outline-trash", danger: true }
        : undefined,
    ),
    pair(
      { id: "review", title: "Review PR", icon: "github" },
      pr ? { id: "copy-pr", title: "Copy PR link", icon: "copy", detail: `#${pr.number}` } : undefined,
    ),
    ...(pr ? [{ id: "open-pr", title: `Open PR #${pr.number}`, icon: "github" }] : []),
    ...(editor && editor.icon !== "folder"
      ? [
          {
            id: "open-in",
            title: editor.label,
            icon: editor.icon === "terminal" ? "terminal" : "opencode-worktree-sidebar:loom-open-in",
          },
        ]
      : []),
    pair({ id: "reveal", title: "Reveal in Finder", icon: "folder" }, { id: "copy", title: "Copy path", icon: "copy" }),
    { kind: "separator" },
    ...(active
      ? [{ id: "output", title: "Show Git output" }]
      : commands
          .filter((action) => action !== "discard" && action !== "rebase")
          .map((action) => {
            const entry = { id: action, title: labels[action], icon: icons[action], detail: details[action] }
            return action === "merge"
              ? pair(entry, { id: "rebase", title: labels.rebase, icon: icons.rebase, detail: details.rebase })
              : entry
          })),
    ...(state ? [{ id: "activity", title: "Git activity", icon: "clock" }] : []),
    { id: "watcher", title: "Git status and setup", icon: "settings-gear" },
    { kind: "separator" },
    ...trees.filter((t) => !t.danger),
  ]
  if (state?.branch) more.push({ id: "copy-branch", title: "Copy branch name", icon: "copy" })
  more.push(
    { kind: "separator" },
    { id: "since", title: "Since I last looked", icon: "clock" },
    { id: "refresh", title: "Refresh Git status", icon: "refresh" },
  )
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
    if (id === "copy-branch" && state?.branch) System.CopyText(state.branch)
    if (id === "copy-pr" && pr) System.CopyText(pr.url)
  }
  return { items, more, destructive: trees.filter((t) => t.danger), run }
}
module.exports = { folderCommands }
