const ui = require("@opencode/ui")

/** @param {WindowContext} ctx @param {TreeData} data @param {(item:Item,group:Folder)=>Promise<void>} move */
function installComparison(ctx, data, move) {
  const { Dialog, Server, Tabs } = ctx.services
  const { agents } = data
  const changed = ctx.CreateSignal()
  /** @type {Map<string,string>} */
  const patches = new Map()
  /** @type {Collision|undefined} */
  let selected
  let version = 0
  function clear() {
    selected = undefined
    version++
    patches.clear()
  }
  ctx.Disposing.Connect(clear)
  /** @param {string} id @param {string} file @param {number} token */
  async function load(id, file, token) {
    let patch = ""
    try {
      const response = await Server.RequestAsync(
        "GET",
        "/api/session/" + Server.EncodeUri(id) + "/diff?context=3",
        undefined,
        { server: "local" },
      )
      /** @type {unknown} */
      const json = response.json
      if (response.ok && json && typeof json === "object" && "data" in json && Array.isArray(json.data))
        for (const row of /** @type {unknown[]} */ (json.data)) {
          if (
            row &&
            typeof row === "object" &&
            "file" in row &&
            row.file === file &&
            !("more" in row && row.more) &&
            "patch" in row &&
            typeof row.patch === "string"
          )
            patch = row.patch
        }
    } catch {
      // Last-turn snapshots may be disabled or already gone.
    }
    if (version !== token) return
    patches.set(id, patch.length > 60000 ? patch.slice(0, 60000) + "\n[Preview truncated]" : patch)
    changed.Fire()
  }
  /** @param {Collision} item */
  function show(item) {
    clear()
    selected = item
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    Dialog.Open("compare-edits")
    for (const row of item.rows.slice(0, 10)) void load(row.id, item.file, version)
  }
  agents.onCompare(show)
  function render() {
    changed.Version()
    const current = selected
    if (!current) return ui.text("No comparison selected")
    const { groups, pinned } = data.groups()
    const group = groups.find((g) => g.path === current.directory)
    const active = agents.conflicts().find((c) => c.directory === current.directory && c.file === current.file)
    if (!group || !active) return ui.text("These sessions no longer have overlapping edits.", { pad: 12 })
    const parts = [
      ui.text(`${group.name} · ${current.file}`, {
        key: "loom-compare-heading",
        weight: "semibold",
        size: 15,
        truncate: true,
        help: current.directory,
      }),
      ...(current.shared.length
        ? [
            ui.text("Shared line numbers: " + current.shared.slice(0, 20).join(", "), {
              color: "status-warning",
              wrap: true,
              w: "full",
              size: 13,
            }),
          ]
        : []),
      ui.text("Last-turn diffs can include both sessions’ edits. Moving a session leaves edits here.", {
        size: 13,
        color: "text-muted",
        wrap: true,
        w: "full",
      }),
      ui.button({
        key: "loom-compare-changes",
        text: "Changes",
        size: "small",
        variant: "ghost",
        onPress: () => {
          clear()
          Dialog.Close()
          void data.changes.working(current.directory)
        },
      }),
    ]
    for (const { id } of current.rows.slice(0, 10)) {
      const item =
        group.items.find((i) => i.id === id) || pinned.find((p) => p.group === group && p.item.id === id)?.item
      if (!item || !active.rows.some((row) => row.id === id)) continue
      const patch = patches.get(id)
      parts.push(
        ui.row({ w: "full", align: "center", gap: 6, mt: 8 }, [
          ui.button({
            key: "loom-compare-open-" + id,
            text: item.title,
            size: "small",
            variant: "ghost",
            grow: 1,
            minW: 0,
            onPress: () => {
              clear()
              Dialog.Close()
              Tabs.Open({ sessionId: id, server: "local" })
            },
          }),
          ui.button({
            key: "loom-compare-move-" + id,
            text: "Move",
            size: "small",
            variant: "neutral",
            onPress: () =>
              void move(item, group).finally(() => {
                if (!Dialog.IsOpen("compare-edits") && current === selected) clear()
              }),
          }),
        ]),
      )
      parts.push(
        patch
          ? ui.code({
              key: "loom-compare-patch-" + id,
              content: patch,
              language: "diff",
              w: "full",
              maxLines: 14,
              wrap: true,
            })
          : ui.text(patch === undefined ? "Loading diff…" : "No last-turn diff available for this file.", {
              size: 13,
              color: "text-muted",
            }),
      )
    }
    return ui.col({ key: "loom-comparison", w: "full", h: "full", scrollY: true, pad: 12, gap: 6 }, parts)
  }
  ctx.AddDialog({ id: "compare-edits", title: "Compare edits", size: "large", render, onDismiss: clear })
  return show
}
module.exports = { installComparison }
