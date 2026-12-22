const { relativeTime } = require("./generated/agent-activity")
const { recentFolders } = require("./picker-folders")

/** Visible folders a session can move to: its own project's first, each part by recent activity.
 * @param {TreeData} data @param {Folder} source @param {number} now */
function moveTargets(data, source, now) {
  const project = data.projects().find((p) => p.directories.includes(source.path))
  const own = new Set(project?.directories)
  const folders = recentFolders(data.groups(), data).filter(({ group }) => group.path !== source.path)
  const sorted = [
    ...folders.filter(({ group }) => own.has(group.path)),
    ...folders.filter(({ group }) => !own.has(group.path)),
  ]
  const names = sorted.map(({ group }) => group.name)
  const showBranch = data.prefs.branch.Get().shown
  return {
    project,
    options: sorted.map(({ group, count, latest }) => ({
      value: group.path,
      label: group.name,
      description: [
        showBranch && data.git.get(group.path)?.branch,
        count && `${count} ${count === 1 ? "session" : "sessions"}, ${relativeTime(latest, now)}`,
        names.filter((name) => name === group.name).length > 1 && group.path,
      ]
        .filter(Boolean)
        .join(" · "),
    })),
  }
}
module.exports = { moveTargets }
