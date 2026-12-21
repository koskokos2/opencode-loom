const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { installTimeline } = require("./git-timeline")

/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./recovery").recovery>} recovery
 * @param {(directory:string)=>boolean} busy @param {Set<string>} locks */
function installBackup(ctx, data, recovery, busy, locks) {
  const backupList = scrollFades(ctx)
  const { Dialog, Toast, Tabs } = ctx.services
  const changed = ctx.CreateSignal()
  const timeline = installTimeline(ctx, data, recovery, inspect)
  /** @type {RpcResults["gitInspectBackup"]|undefined} */
  let preview
  let version = 0
  let path = ""
  let backup = ""
  let expanded = ""
  let error = ""
  let disposed = false
  const isDisposed = () => disposed
  function clear() {
    version++
    preview = undefined
    expanded = ""
    error = ""
  }
  ctx.Disposing.Connect(() => {
    disposed = true
    clear()
  })
  /** @param {string} directory @param {string} sha */
  function inspect(directory, sha) {
    clear()
    const token = version
    path = directory
    backup = sha
    if (Dialog.IsOpen("git-activity") || Dialog.IsOpen("git-output")) Dialog.Close()
    Dialog.Open("git-backup")
    void data.rpc("gitInspectBackup", { directory, sha }).then(
      (result) => {
        if (token !== version) return
        preview = result
        changed.Fire()
      },
      () => {
        if (token !== version) return
        error = "Could not read this backup. Refresh Git activity to check whether it is still available."
        changed.Fire()
      },
    )
  }
  /** @param {boolean} separate */
  async function restore(separate) {
    const directory = path,
      sha = backup
    if (!preview || locks.has(directory) || (!separate && (busy(directory) || preview.blocked))) return
    locks.add(directory)
    clear()
    Dialog.Close()
    try {
      const confirmed = await Dialog.ConfirmAsync({
        title: separate ? "Restore in new worktree?" : "Restore changes?",
        body:
          `${directory}\nBackup ${sha.slice(0, 12)}\n` +
          (separate
            ? "Create a detached worktree at the backup’s original commit."
            : "Restore the index and working copy here.") +
          " The stash stays available.",
        confirmLabel: "Restore",
      })
      if (isDisposed()) return
      if (!confirmed) return inspect(directory, sha)
      if (!separate && busy(directory)) throw new Error("An agent started working here. Review the backup again.")
      const result = await data.rpc("gitRestoreBackup", { directory, sha, separate })
      if (!result.ok) throw new Error(result.output)
      if (!disposed) {
        Toast.Show({ title: "Changes restored · backup kept", description: result.output })
        if (separate) Tabs.Open({ server: "local", directory: result.output })
      }
    } catch (cause) {
      if (!disposed)
        await Dialog.AlertAsync({
          title: "Could not restore the backup",
          body: cause instanceof Error ? cause.message : "Check the worktree before trying again.",
        })
    } finally {
      locks.delete(directory)
      if (!disposed) void data.refresh()
    }
  }
  function render() {
    changed.Version()
    const reason = preview?.blocked || (busy(path) ? "An agent is working in this folder." : "")
    const parts = [
      ui.text(`Backup ${backup.slice(0, 12)} · ${path}`, { size: 15, weight: "semibold", truncate: true, help: path }),
    ]
    if (!preview) parts.push(ui.text(error || "Reading backup…", { w: "full", size: 13, wrap: true }))
    else {
      parts.push(
        ui.text(
          reason
            ? `${reason} Restore in a separate worktree at the original commit. The stash will be kept.`
            : "Restore staged and unstaged changes here. The stash will be kept.",
          { size: 13, w: "full", wrap: true },
        ),
      )
      for (const section of preview.sections) {
        const { kind, files, patch } = section
        const showing = expanded === kind
        parts.push(
          ui.row({ w: "full", gap: 6, align: "center", mt: 6 }, [
            ui.text(`${kind[0].toUpperCase() + kind.slice(1)} · ${files.length}`, {
              size: 14,
              weight: "semibold",
              grow: 1,
            }),
            ui.button({
              key: "loom-backup-" + kind,
              text: showing ? "Hide diff" : "View diff",
              variant: "ghost",
              size: "small",
              onPress: () => {
                expanded = showing ? "" : kind
                changed.Fire()
              },
            }),
          ]),
          ui.text(files.join("\n"), { size: 12, w: "full", wrap: true }),
        )
        if (showing)
          parts.push(ui.code({ key: "loom-backup-patch", content: patch, language: "diff", w: "full", wrap: true }))
      }
    }
    return ui.col({ pad: 12, gap: 8, h: "full", w: "full" }, [
      backupList.frame({ key: "loom-backup-list", grow: 1, minH: 0, w: "full", scrollY: true, gap: 6 }, parts),
      ui.row({ w: "full", gap: 6, wrap: true }, [
        ui.button({
          key: "loom-backup-back",
          text: "Git activity",
          size: "small",
          variant: "ghost",
          onPress: () => {
            clear()
            timeline(path)
          },
        }),
        ...(preview
          ? [
              ui.button({
                key: "loom-backup-restore",
                text: reason ? "Restore in new worktree" : "Restore",
                size: "small",
                onPress: () => void restore(!!reason),
              }),
            ]
          : []),
      ]),
    ])
  }
  ctx.AddDialog({ id: "git-backup", title: "View backup", size: "large", render, onDismiss: clear })
  return { inspect, timeline }
}
module.exports = { installBackup }
