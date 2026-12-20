const ui = require("@opencode/ui")
const {
  addToGroup,
  groupOf,
  groupSuggestions,
  nextGroupColor,
  removeGroup,
  withoutMembers,
} = require("./generated/folder-groups")
const { groupEditor, tint } = require("./group-editor")
const { savedValue } = require("./stores")
const { summary } = require("./activity")

/** @param {WindowContext} ctx @param {TreeData} data */
function createFolders(ctx, data) {
  const { Menu, Store } = ctx.services
  const store = data.prefs.groups
  const groups = () => store.Get().list
  const editor = groupEditor(ctx, data)
  /** @type {StoreValue<{enabled:boolean;dismissed:string[]}>} */
  const suggestions = savedValue(Store, "groupSuggestions", { enabled: true, dismissed: [] })
  ctx.AddSetting({
    id: "suggest-groups",
    title: "Suggest folder groups",
    description: "Find worktrees on the same branch across repositories.",
    render: () =>
      ui.row({ gap: 8, align: "center" }, [
        ui.button({
          text: "Reset dismissed",
          size: "small",
          disabled: !suggestions.Get().dismissed.length,
          onPress: () => suggestions.Set({ ...suggestions.Get(), dismissed: [] }),
        }),
        ui.switch({
          label: "Suggest folder groups",
          checked: suggestions.Get().enabled,
          onChange: () => suggestions.Set({ ...suggestions.Get(), enabled: !suggestions.Get().enabled }),
        }),
      ]),
  })
  /** @param {string[]} dismissed */
  function sameBranch(dismissed) {
    const options = data.prefs.options()
    if (options.recent) return []
    const folders = data.projects().flatMap((project) =>
      project.directories
        .filter((path) => !options.hidden.has(path))
        .map((directory) => ({
          ...data.git.get(directory),
          directory,
          repo: project.id,
        })),
    )
    return groupSuggestions(folders, groups(), dismissed)
  }
  function suggestion() {
    const prefs = suggestions.Get()
    if (!prefs.enabled || !data.git.size) return []
    const match = sameBranch(prefs.dismissed).at(0)
    if (!match) return []
    const color = tint(nextGroupColor(groups()))
    return [
      ui.col(
        {
          key: "loom-suggestion",
          w: "full",
          px: 10,
          py: 8,
          mb: 10,
          gap: 6,
          radius: 8,
          fill: `${color}14`,
          border: `${color}59`,
          borderWidth: 1,
        },
        [
          ui.text(`${match.directories.length} folders on ${match.branch}`, {
            size: 12,
            truncate: true,
            help: [match.branch, ...match.directories].join("\n"),
          }),
          ui.row({ align: "center", gap: 4 }, [
            ui.button({
              key: "loom-suggest",
              text: "Group",
              size: "small",
              onPress: () => editor.open(match.directories),
            }),
            ui.button({
              key: "loom-dismiss-group",
              text: "Dismiss",
              size: "small",
              variant: "ghost-muted",
              onPress: () => {
                const current = suggestions.Get()
                suggestions.Set({ ...current, dismissed: [...current.dismissed, match.branch] })
              },
            }),
          ]),
        ],
      ),
    ]
  }
  /** @param {string} path */
  const visible = (path) =>
    !!path && !data.prefs.options().hidden.has(path) && data.groups().groups.some((g) => g.path === path)
  /** @param {string} id @param {string} path */
  function join(id, path) {
    if (!visible(path) || groupOf(groups(), path)?.id === id) return
    store.Set({ list: addToGroup(groups(), id, [path]) })
  }
  /** @param {boolean} dialog */
  const scope = (dialog) => (dialog ? "loom-picker-folders" : "loom-tree-folders")
  /** @param {Folder} target @param {boolean} dialog @param {boolean} expanded */
  function handle(target, dialog, expanded) {
    const member = groupOf(groups(), target.path)
    const icon = ui.icon(expanded ? "opencode-worktree-sidebar:loom-folder-open" : "folder", {
      size: 14,
      hoverGroupColor: member ? tint(member.color) : "text-strong",
      color: member ? tint(member.color) : "icon-base",
      cursor: "grab",
    })
    if (!target.path) return icon
    return ui.dragItem({ key: scope(dialog) + "-drag-" + target.path, group: scope(dialog), data: target.path }, [icon])
  }
  /** @param {UiNode} content @param {boolean} dialog @param {string} key */
  function ungroupTarget(content, dialog, key) {
    if (!groups().length) return content
    return ui.dropZone(
      {
        key: scope(dialog) + "-remove-" + key,
        group: scope(dialog),
        w: "full",
        onDrop: ({ data: path }) => {
          if (path && visible(path) && groupOf(groups(), path)) store.Set({ list: withoutMembers(groups(), [path]) })
        },
      },
      [content],
    )
  }
  /** @param {Folder} target @param {UiNode} content @param {boolean} dialog */
  function dropTarget(target, content, dialog) {
    if (!target.path) return content
    const group = scope(dialog)
    return ui.dropZone(
      {
        key: group + "-drop-" + target.path,
        w: "full",
        group,
        onDrop: ({ data: path }) => {
          if (!path || path === target.path || !visible(path) || !visible(target.path)) return
          const member = groupOf(groups(), target.path)
          if (member) join(member.id, path)
          else editor.open([target.path, path])
        },
      },
      [content],
    )
  }
  /** @param {string} key */
  function toggle(key) {
    const closed = new Set(data.tree.Get().collapsed)
    if (closed.has(key)) closed.delete(key)
    else closed.add(key)
    data.tree.Set({ collapsed: Array.from(closed) })
  }
  /** @param {Folder} group @param {UiEvent} [event] */
  async function choose(group, event) {
    const member = groupOf(groups(), group.path)
    const match = sameBranch([]).find((item) => item.directories.includes(group.path))
    const choice = await Menu.OpenAsync({
      ...(event ? { x: event.x, y: event.y } : { anchorKey: "loom-picker-search", align: "end" }),
      items: [
        ...(match ? [{ id: "shared", title: `Group ${match.directories.length} folders on ${match.branch}` }] : []),
        { id: "new", title: "New group" },
        ...(member ? [{ id: "remove", title: "Remove from group" }] : []),
        ...groups().map((g) => ({ id: "group-" + g.id, title: g.name, checked: member?.id === g.id })),
      ],
    })
    if (!choice) return
    if (choice === "shared" && match) editor.open(match.directories)
    else if (choice === "new") editor.open([group.path])
    else if (choice === "remove") store.Set({ list: withoutMembers(groups(), [group.path]) })
    else if (choice.startsWith("group-")) join(choice.slice(6), group.path)
  }
  /** @param {FolderGroup} group @param {string} anchorKey @param {TreeRow} row @param {UiEvent} event */
  async function edit(group, anchorKey, row, event) {
    const choice = await Menu.OpenAsync({
      ...(event.x !== undefined && event.y !== undefined ? { x: event.x, y: event.y } : { anchorKey }),
      items: [
        { id: "edit", title: "Edit group", icon: "pencil-line" },
        { id: "toggle", title: row.open ? "Collapse group" : "Expand group", icon: "folder" },
        { kind: "separator" },
        { id: "ungroup", title: "Ungroup folders", icon: "branch-out" },
      ],
    })
    if (choice === "edit") editor.open([], group)
    if (choice === "toggle") toggle(row.key)
    else if (choice === "ungroup") store.Set({ list: removeGroup(groups(), group.id) })
  }
  /** @param {TreeRow} row @param {FolderGroup} collection @param {boolean} dialog */
  function header(row, collection, dialog) {
    const hidden = data.prefs.options().hidden
    const members = data.groups().groups.filter((g) => collection.members.includes(g.path) && !hidden.has(g.path))
    const color = tint(collection.color)
    const anchor = (dialog ? "loom-popup-group-" : "loom-group-") + collection.id
    const folded = !row.open
    const size = folded ? data.prefs.folderSize.Get().px : 12
    const items = folded ? members.flatMap((member) => member.items) : []
    const current = folded ? ctx.services.Sessions.Routed() : undefined
    const repositories = new Set()
    if (folded) {
      const names = new Map()
      for (const project of data.projects())
        for (const path of project.directories) if (project.name) names.set(path, project.name)
      for (const member of members) repositories.add(names.get(member.path) || member.name)
    }
    const title = ui.text(collection.name, {
      revealOnHover: !folded && !!collection.icon && !collection.showName,
      color: folded ? "text-strong" : color,
      weight: "semibold",
      size,
      grow: 1,
      minW: 0,
      truncate: true,
    })
    const icon = collection.icon
      ? editor.image(collection.icon, collection.color, 14)
      : folded
        ? ui.icon("folder", { size: 14, color })
        : ui.box({ w: 14, h: 14, center: true }, [ui.box({ w: 8, h: 8, radius: 4, fill: color }, [])])
    return ui.dropZone(
      {
        key: scope(dialog) + "-collection-" + collection.id,
        group: scope(dialog),
        w: "full",
        onDrop: ({ data: path }) => {
          if (path) join(collection.id, path)
        },
      },
      [
        ui.frame(
          {
            direction: "col",
            key: anchor,
            h: folded ? Math.ceil(size * 1.25) + 26 : 22,
            mb: folded ? 0 : 2,
            w: "full",
            align: "center",
            gap: 2,
            justify: "center",
            px: 8,
            radius: folded && !dialog ? 0 : 8,
            selected:
              folded &&
              items.some((item) =>
                item.draft ? item.active : current?.serverId === "local" && current.id === item.id,
              ),
            hoverGroup: true,
            role: "button",
            label: collection.name,
            help: collection.name + "\n" + members.map((member) => member.name).join(", "),
            focusable: true,
            hover: "surface-hover",
            onPress: () => toggle(row.key),
            onContextMenu: (e) => void edit(collection, anchor, row, e),
          },
          [
            ui.row({ w: "full", h: folded ? Math.ceil(size * 1.25) : 22, align: "center", gap: 6 }, [
              icon,
              title,
              ...(row.open ? [] : summary({ ...row.group, items }, data.unread())),
              ui.text(String(members.length), { size: 12, color: "text-muted", revealOnHover: true }),
            ]),
            ...(folded
              ? [
                  ui.text([...repositories].join(" · "), {
                    key: scope(dialog) + "-repos-" + collection.id,
                    w: "full",
                    pl: 20,
                    size: 11,
                    color: "text-muted",
                    truncate: true,
                  }),
                ]
              : []),
          ],
        ),
      ],
    )
  }
  /** @param {Folder} folder @param {boolean} [forceOpen] */
  function expand(folder, forceOpen) {
    const closed = new Set(data.tree.Get().collapsed)
    if (!forceOpen && !closed.has(folder.path) && !closed.has(folder.key)) return toggle(folder.key)
    closed.delete(folder.key)
    closed.delete(folder.path)
    const parent = groupOf(groups(), folder.path)
    if (parent) closed.delete("group\n" + parent.id)
    if (closed.size !== data.tree.Get().collapsed.length) data.tree.Set({ collapsed: Array.from(closed) })
  }
  /** @param {string} path */
  const membership = (path) => groupOf(groups(), path)
  /** @param {string} path @param {string} id */
  function removeMember(path, id) {
    if (membership(path)?.id === id) store.Set({ list: withoutMembers(groups(), [path]) })
  }
  return { expand, choose, header, handle, dropTarget, ungroupTarget, suggestion, membership, removeMember }
}
module.exports = { createFolders }
