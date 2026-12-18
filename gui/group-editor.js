const ui = require("@opencode/ui")
const {
  GROUP_COLORS,
  addGroup,
  defaultGroupName,
  nextGroupColor,
  updateGroup,
  wordsMatch,
} = require("./generated/folder-groups")

const colors = /** @type {const} */ ({
  purple: "#a28af0",
  pink: "#e06aa6",
  green: "#4fb07a",
  cyan: "#2fb2c9",
  lime: "#8db53a",
  slate: "#8d96a5",
  coral: "#ec7f62",
  brown: "#b08a64",
  pear: "#c8d060",
})
/** @param {FolderGroup["color"]} color */
const tint = (color) => (Object.hasOwn(colors, color) ? colors[color] : colors.purple)

/** @param {WindowContext} ctx @param {TreeData} data */
function groupEditor(ctx, data) {
  const { Dialog, System, Toast } = ctx.services
  const groups = data.prefs.groups
  const name = ctx.CreateEditor()
  const search = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  /** @type {FolderGroup|undefined} */
  let draft
  let editing = false
  let fromPopup = false
  /** @type {TaskHandle|undefined} */
  let restore
  ctx.Disposing.Connect(() => restore?.cancel())
  function dismissed() {
    draft = undefined
    if (fromPopup)
      restore = task.delay(0.05, () => {
        if (!Dialog.AnyOpen()) Dialog.Open("switcher")
      })
    fromPopup = false
  }
  function close() {
    Dialog.Close()
    dismissed()
  }
  /** @type {typeof import("./generated/group-icons")|undefined} */
  let catalog
  const icons = () => (catalog ??= require("./generated/group-icons"))
  /** @param {string} icon @param {FolderGroup["color"]} color @param {number} size */
  function image(icon, color, size) {
    const entry = icons().find((item) => item.name === icon)
    if (!entry) return ui.icon("folder", { size, color: tint(color) })
    return ui.box({ w: size, h: size, clip: true, shrink: false }, [
      ui.icon("opencode-worktree-sidebar:loom-groups-" + entry.sheet, {
        size: size * 3,
        shrink: false,
        ml: -entry.x * size,
        mt: -entry.y * size,
        color: tint(color),
      }),
    ])
  }
  function save() {
    if (!draft || !name.Text().trim()) return
    const list = groups.Get().list
    const group = { ...draft, name: name.Text().trim() }
    if (editing) {
      if (!list.some((item) => item.id === group.id)) return Toast.Error("This group was removed.")
      const { color, icon, showName } = group
      groups.Set({
        list: updateGroup(list, group.id, { name: group.name, color, icon: icon || "", showName: !!showName }),
      })
    } else {
      const hidden = data.prefs.options().hidden
      const known = new Set(
        data
          .groups()
          .groups.filter((g) => !hidden.has(g.path))
          .map((g) => g.path),
      )
      if (!group.members.every((path) => known.has(path))) return Toast.Error("A folder is no longer available.")
      groups.Set({ list: addGroup(list, group) })
    }
    close()
  }
  /** @param {Partial<FolderGroup>} changes */
  function update(changes) {
    if (draft) draft = { ...draft, ...changes }
    changed.Fire()
  }
  function render() {
    changed.Version()
    const group = draft
    if (!group) return null
    const query = search.Text().trim()
    const matches = icons().filter((icon) => !query || wordsMatch(icon.terms, query))
    const columns = 9
    return ui.col({ w: "full", h: "full", pad: 16, gap: 12 }, [
      ui.row({ w: "full", align: "center", gap: 8 }, [
        group.icon
          ? image(group.icon, group.color, 20)
          : ui.box({ w: 12, h: 12, radius: 6, fill: tint(group.color) }, []),
        ui.field({ editor: name, key: "loom-group-name", placeholder: "Group name", grow: 1, minW: 0, onSubmit: save }),
      ]),
      ui.text(group.members.join(" · "), {
        size: 12,
        truncate: true,
        help: group.members.join("\n"),
        color: "text-muted",
      }),
      ui.row(
        { align: "center", gap: 6 },
        GROUP_COLORS.map((color) =>
          ui.box(
            {
              key: "loom-color-" + color,
              w: 27,
              h: 27,
              radius: 14,
              center: true,
              role: "button",
              focusable: true,
              label: color,
              help: color,
              border: color === group.color ? "text-strong" : "border-weak",
              onPress: () => update({ color }),
            },
            [ui.box({ w: 19, h: 19, radius: 10, fill: tint(color) }, [])],
          ),
        ),
      ),
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.field({
          key: "loom-group-find",
          editor: search,
          grow: 1,
          minW: 0,
          placeholder: "Search icons",
          icon: "magnifying-glass",
          clearable: !!query,
        }),
        ui.button({
          key: "loom-no-icon",
          text: "No icon",
          size: "small",
          disabled: !group.icon,
          onPress: () => update({ icon: "" }),
        }),
      ]),
      matches.length
        ? ui.virtualList({
            key: "loom-group-icons",
            w: "full",
            grow: 1,
            minH: 0,
            estimatedRowHeight: 42,
            count: Math.ceil(matches.length / columns),
            version: JSON.stringify([query, group.color, group.icon]),
            rowKey: (i) => "icon-row-" + matches[i * columns].name,
            renderRow: (i) =>
              ui.row(
                { w: "full", h: 42, gap: 4 },
                matches
                  .slice(i * columns, (i + 1) * columns)
                  .map((icon) =>
                    ui.box(
                      {
                        key: "loom-icon-" + icon.name,
                        h: 40,
                        grow: 1,
                        minW: 0,
                        maxW: 68,
                        center: true,
                        role: "button",
                        focusable: true,
                        radius: 5,
                        label: icon.name,
                        help: icon.name,
                        selected: group.icon === icon.name,
                        hover: "surface-hover",
                        onPress: () => update({ icon: icon.name }),
                      },
                      [image(icon.name, group.color, 22)],
                    ),
                  ),
              ),
          })
        : ui.text("No matching icons", { grow: 1, color: "text-muted" }),
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.text(group.icon || "No icon", { grow: 1, truncate: true, minW: 0, size: 13 }),
        ...(group.icon
          ? [
              ui.switch({
                key: "loom-show-name",
                label: "Always show the name",
                checked: !!group.showName,
                onChange: () => update({ showName: !group.showName }),
              }),
              ui.text("Always show the name", { size: 12, truncate: true }),
            ]
          : []),
        ui.button({ text: "Cancel", size: "small", onPress: close }),
        ui.button({
          key: "loom-group-save",
          text: editing ? "Save" : "Create",
          disabled: !name.Text().trim(),
          size: "small",
          onPress: save,
        }),
      ]),
    ])
  }
  ctx.AddDialog({ id: "folder-group", title: "Folder group", size: "large", render, onDismiss: dismissed })
  /** @param {string[]} paths @param {FolderGroup} [original] */
  function open(paths, original) {
    const first = data.groups().groups.find((group) => group.path === paths[0])
    if (!original && !first) return
    editing = !!original
    fromPopup = Dialog.IsOpen("switcher")
    draft = original || {
      id: System.RandomId(),
      icon: icons()[Math.floor(Math.random() * icons().length)].name,
      name: defaultGroupName(
        paths.map((path) => data.git.get(path)?.branch),
        first?.name || "",
      ),
      members: paths,
      created: System.Now(),
      color: nextGroupColor(groups.Get().list),
      showName: true,
    }
    name.SetText(draft.name)
    search.SetText("")
    Dialog.Open("folder-group")
  }
  return { open, image }
}
module.exports = { groupEditor, tint }
