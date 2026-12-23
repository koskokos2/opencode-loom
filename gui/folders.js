const ui = require("@opencode/ui")
const {
  addToGroup,
  groupOf,
  groupSuggestions,
  nextGroupColor,
  removeGroup,
  withoutMembers,
} = require("./generated/folder-groups")
const { family } = require("./session-family")
const { groupEditor, tint } = require("./group-editor")
const { savedValue } = require("./stores")
const { summary } = require("./activity")
const { addSetting } = require("./settings-page")
const { folderDrag } = require("./folder-drag")

/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./title-scroll").titleScroll>} titles */
function createFolders(ctx, data, titles) {
  const { Menu, Sessions, Store } = ctx.services
  const store = data.prefs.groups
  const groups = () => store.Get().list
  const editor = groupEditor(ctx, data)
  /** @type {StoreValue<{enabled:boolean;dismissed:string[]}>} */
  const suggestions = savedValue(Store, "groupSuggestions", { enabled: true, dismissed: [] })
  addSetting(ctx, {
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
  /** @param {string} path */
  const removeFrom = (path) => store.Set({ list: withoutMembers(groups(), [path]) })
  /** @param {string} id @param {string} path */
  function join(id, path) {
    if (!visible(path) || groupOf(groups(), path)?.id === id) return
    store.Set({ list: addToGroup(groups(), id, [path]) })
  }
  const drag = folderDrag(ctx, { groups, visible, join, leave: removeFrom, create: editor.open })
  /** @param {Folder} target @param {boolean} expanded */
  function icon(target, expanded) {
    const member = groupOf(groups(), target.path)
    return ui.icon(expanded ? "opencode-worktree-sidebar:loom-folder-open" : "folder", {
      size: 14,
      hoverGroupColor: member ? tint(member.color) : "text-strong",
      color: member ? tint(member.color) : "icon-base",
    })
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
    if (groupOf(groups(), group.path)) return
    const match = sameBranch([]).find((item) => item.directories.includes(group.path))
    const others = match?.directories
      .filter((path) => path !== group.path)
      .map((path) => path.split("/").pop())
      .join(", ")
    const choice = await Menu.OpenAsync({
      ...(event ? { x: event.x, y: event.y } : { anchorKey: "loom-picker-search", align: "end" }),
      items: [
        ...(match && others
          ? [{ id: "shared", title: `New group with ${others}`, detail: `Also on ${match.branch}` }]
          : []),
        ...[...groups()]
          .sort((a, b) => b.created - a.created)
          .map((g) => ({
            id: "group-" + g.id,
            title: g.name,
            detail: `${g.members.length} ${g.members.length === 1 ? "folder" : "folders"}`,
          })),
        { id: "new", title: "New group" },
      ],
    })
    if (!choice) return
    if (choice === "shared" && match) editor.open(match.directories)
    else if (choice === "new") editor.open([group.path])
    else if (choice.startsWith("group-")) join(choice.slice(6), group.path)
  }
  /** @param {FolderGroup} group @param {string} anchorKey @param {UiEvent} event */
  async function edit(group, anchorKey, event) {
    const choice = await Menu.OpenAsync({
      ...(event.x !== undefined && event.y !== undefined ? { x: event.x, y: event.y } : { anchorKey }),
      items: [
        { id: "edit", title: "Edit" },
        { id: "ungroup", title: "Ungroup" },
      ],
    })
    if (choice === "edit") editor.open([], group)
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
    const current = folded ? Sessions.Routed() : undefined
    const open = current?.serverId === "local" ? family(Sessions, current.id).at(-1) : undefined
    const repositories = new Set()
    if (folded) {
      const names = new Map()
      for (const project of data.projects())
        for (const path of project.directories) if (project.name) names.set(path, project.name)
      for (const member of members) repositories.add(names.get(member.path) || member.name)
    }
    const height = folded ? Math.ceil(size * 1.25) : 22
    // Pointing anywhere in the group shows a name its icon stands in for.
    const concealed = !folded && !!collection.icon && !collection.showName && titles.group() !== collection.id
    const title = titles.label(
      anchor,
      collection.name,
      {
        revealOnHover: concealed,
        color: folded ? "text-strong" : color,
        weight: "semibold",
        size,
      },
      height,
    )
    const repos = [...repositories].join(" · ")
    const symbol = collection.icon
      ? editor.image(collection.icon, collection.color, 14)
      : folded
        ? ui.icon("folder", { size: 14, color })
        : ui.box({ w: 14, h: 14, center: true }, [ui.box({ w: 8, h: 8, radius: 4, fill: color }, [])])
    return ui.frame(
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
        selected: folded && items.some((item) => (item.draft ? item.active : item.id === open)),
        hoverGroup: true,
        role: "button",
        label: collection.name,
        help: collection.name + "\n" + members.map((member) => member.name).join(", "),
        focusable: true,
        hover: "surface-hover",
        onHover: (e) =>
          titles.reveal(
            anchor,
            !!e.entered,
            repos.length > collection.name.length ? repos : collection.name,
            collection.id,
          ),
        onPress: () => toggle(row.key),
        onContextMenu: (e) => void edit(collection, anchor, e),
      },
      [
        ui.row({ w: "full", h: height, align: "center", gap: 6 }, [
          symbol,
          title,
          ...(row.open ? [] : summary({ ...row.group, items }, data.unread())),
        ]),
        ...(folded
          ? [
              ui.row({ w: "full", pl: 20 }, [
                titles.label(
                  anchor,
                  repos,
                  {
                    key: (dialog ? "loom-popup-repos-" : "loom-repos-") + collection.id,
                    size: 11,
                    color: "text-muted",
                  },
                  14,
                ),
              ]),
            ]
          : []),
        ...(folded ? drag.hint(row, dialog) : []),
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
    if (membership(path)?.id === id) removeFrom(path)
  }
  return {
    expand,
    choose,
    header,
    icon,
    drag,
    suggestion,
    membership,
    removeMember,
    returned: editor.returned,
  }
}
module.exports = { createFolders }
