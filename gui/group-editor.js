const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { measureWidth } = require("./viewport-size")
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
  const categories = scrollFades(ctx, "bg-base", 24, 24)
  const grid = scrollFades(ctx, "bg-base", 24, 24)
  const width = measureWidth(ctx, 680)
  const { Dialog, System, Toast } = ctx.services
  const groups = data.prefs.groups
  const name = ctx.CreateEditor()
  const search = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  /** @type {FolderGroup|undefined} */
  let draft
  let editing = false
  let category = ""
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
  /** @type {Map<string, ReturnType<typeof icons>[number]>|undefined} */
  let drawings
  /** @param {string} icon @param {FolderGroup["color"]|undefined} color @param {number} size */
  function image(icon, color, size) {
    drawings ??= new Map(icons().map((item) => [item.name, item]))
    const entry = drawings.get(icon)
    const ink = color ? tint(color) : "icon-base"
    if (!entry) return ui.icon("folder", { size, color: ink })
    return ui.box({ w: size, h: size, clip: true, shrink: false }, [
      ui.icon("opencode-worktree-sidebar:loom-groups-" + entry.sheet, {
        size: size * 3,
        shrink: false,
        ml: -entry.x * size,
        mt: -entry.y * size,
        color: ink,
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
    const matches = icons().filter((icon) =>
      query ? wordsMatch(icon.terms, query) : !category || icon.category === category,
    )
    if (query) matches.sort((a, b) => Number(wordsMatch(b.name, query)) - Number(wordsMatch(a.name, query)))
    const usable = width.get() - 32
    const columns = Math.max(1, Math.floor((usable + 4) / 36))
    const accent = tint(group.color)
    return ui.col({ w: "full", h: "full", pad: 16, gap: 10 }, [
      width.marker("loom-group-width"),
      ui.row({ w: "full", align: "center", gap: 10 }, [
        ui.box(
          {
            key: "loom-group-chip",
            w: 32,
            h: 32,
            center: true,
            radius: 8,
            border: `${accent}80`,
            fill: `${accent}1f`,
            help: group.members.join("\n"),
          },
          [group.icon ? image(group.icon, group.color, 18) : ui.icon("folder", { size: 18, color: accent })],
        ),
        ui.field({ editor: name, key: "loom-group-name", placeholder: "Group name", grow: 1, minW: 0, onSubmit: save }),
        ui.switch({
          key: "loom-show-name",
          label: "Always show the name",
          checked: !group.icon || !!group.showName,
          disabled: !group.icon,
          onChange: () => update({ showName: !group.showName }),
        }),
        ui.text("Always show the name", { size: 12, color: "text-muted", truncate: true }),
      ]),
      ui.row({ w: "full", align: "center", gap: 10, wrap: true }, [
        ui.row(
          { align: "center", gap: 4 },
          GROUP_COLORS.map((color) =>
            ui.box(
              {
                key: "loom-color-" + color,
                w: 18,
                h: 18,
                radius: 9,
                center: true,
                role: "button",
                focusable: true,
                label: color,
                help: color,
                border: color === group.color ? accent : undefined,
                borderWidth: 2,
                onPress: () => update({ color }),
              },
              [
                ui.box(
                  {
                    w: color === group.color ? 10 : 14,
                    h: color === group.color ? 10 : 14,
                    radius: 7,
                    fill: tint(color),
                  },
                  [],
                ),
              ],
            ),
          ),
        ),
        ui.field({
          key: "loom-group-find",
          editor: search,
          grow: 1,
          minW: 130,
          placeholder: "Search icons",
          clearable: !!query,
        }),
      ]),
      ...(query
        ? []
        : [
            categories.frame(
              { key: "loom-categories", w: "full", h: 24, align: "center", gap: 4, scrollX: true },
              ["", ...new Set(icons().map((icon) => icon.category))].map((value) =>
                ui.box(
                  {
                    key: "loom-category-" + (value || "all"),
                    role: "button",
                    label: value || "All",
                    focusable: true,
                    px: 8,
                    h: 21,
                    center: true,
                    radius: 11,
                    shrink: false,
                    border: category === value ? accent : "border-weak",
                    fill: category === value ? `${accent}24` : undefined,
                    hover: "surface-hover",
                    onPress: () => {
                      category = value
                      changed.Fire()
                    },
                  },
                  [ui.text(value || "All", { size: 11.5 })],
                ),
              ),
            ),
          ]),
      matches.length
        ? grid.list({
            key: "loom-group-icons",
            w: "full",
            grow: 1,
            minH: 0,
            estimatedRowHeight: 36,
            count: Math.ceil(matches.length / columns),
            version: JSON.stringify([query, category, usable, group.color, group.icon]),
            rowKey: (i) => "icon-row-" + matches[i * columns].name,
            renderRow: (i) =>
              ui.row(
                { w: "full", h: 36, gap: 4 },
                matches.slice(i * columns, (i + 1) * columns).map((icon) =>
                  ui.box(
                    {
                      key: "loom-icon-" + icon.name,
                      h: 32,
                      w: (usable + 4) / columns - 4,
                      center: true,
                      role: "button",
                      focusable: true,
                      radius: 6,
                      label: icon.name,
                      help: icon.name,
                      border: group.icon === icon.name ? accent : undefined,
                      fill: group.icon === icon.name ? `${accent}29` : "surface-1",
                      hover: "surface-hover",
                      onPress: () => update({ icon: icon.name }),
                    },
                    [image(icon.name, group.icon === icon.name ? group.color : undefined, 18)],
                  ),
                ),
              ),
          })
        : ui.text("No matching icons", { grow: 1, color: "text-muted" }),
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.button({
          key: "loom-no-icon",
          text: "No icon",
          size: "small",
          disabled: !group.icon,
          onPress: () => update({ icon: "" }),
        }),
        ui.text(group.icon || "", { grow: 1, truncate: true, minW: 0, size: 12, color: "text-muted" }),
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
    category = ""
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
