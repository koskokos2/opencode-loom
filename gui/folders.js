const ui = require("@opencode/ui")
const {
  addGroup,
  addToGroup,
  groupOf,
  nextGroupColor,
  removeGroup,
  updateGroup,
  withoutMembers,
} = require("./generated/folder-groups")

/** @param {WindowContext} ctx @param {TreeData} data */
function createFolders(ctx, data) {
  const { Dialog, Menu, System } = ctx.services
  const store = data.prefs.groups
  const groups = () => store.Get().list
  /** @param {string} key */
  function toggle(key) {
    const closed = new Set(data.tree.Get().collapsed)
    if (closed.has(key)) closed.delete(key)
    else closed.add(key)
    data.tree.Set({ collapsed: Array.from(closed) })
  }
  /** @param {Folder} group @param {boolean} dialog @param {UiEvent} event */
  async function choose(group, dialog, event) {
    const member = groupOf(groups(), group.path)
    const choice = await Menu.OpenAsync({
      x: event.x,
      y: event.y,
      items: [
        { id: "new", title: "New group" },
        ...(member ? [{ id: "remove", title: "Remove from group" }] : []),
        ...groups().map((g) => ({ id: "group-" + g.id, title: g.name, checked: member?.id === g.id })),
      ],
    })
    if (!choice) return
    if (choice === "new") {
      if (dialog) Dialog.Close()
      const name = await Dialog.PromptAsync({ title: "New group", initial: group.name, confirmLabel: "Create" })
      if (name?.trim())
        store.Set({
          list: addGroup(groups(), {
            id: System.RandomId(),
            name: name.trim(),
            color: nextGroupColor(groups()),
            members: [group.path],
            created: System.Now(),
          }),
        })
    } else if (choice === "remove") store.Set({ list: withoutMembers(groups(), [group.path]) })
    else if (choice.startsWith("group-")) store.Set({ list: addToGroup(groups(), choice.slice(6), [group.path]) })
  }
  /** @param {FolderGroup} group @param {boolean} dialog @param {UiEvent} event */
  async function edit(group, dialog, event) {
    const choice = await Menu.OpenAsync({
      x: event.x,
      y: event.y,
      items: [
        { id: "rename", title: "Rename group" },
        { id: "ungroup", title: "Ungroup folders" },
      ],
    })
    if (choice === "rename") {
      if (dialog) Dialog.Close()
      const name = await Dialog.PromptAsync({ title: "Rename group", initial: group.name, confirmLabel: "Rename" })
      if (name?.trim()) store.Set({ list: updateGroup(groups(), group.id, { name: name.trim() }) })
    } else if (choice === "ungroup") store.Set({ list: removeGroup(groups(), group.id) })
  }
  /** @param {TreeRow} row @param {FolderGroup} collection @param {boolean} dialog */
  function header(row, collection, dialog) {
    return ui.frame(
      {
        direction: "row",
        h: 32,
        w: "full",
        align: "center",
        gap: 6,
        px: 5,
        radius: 5,
        role: "button",
        label: collection.name,
        focusable: true,
        hover: "surface-hover",
        onPress: () => toggle(row.key),
        onContextMenu: (e) => void edit(collection, dialog, e),
      },
      [
        ui.icon(row.open ? "chevron-down" : "chevron-right", { size: 13 }),
        ui.text(collection.name, { weight: "semibold", size: 13, grow: 1, minW: 0, truncate: true }),
        ui.text(String(collection.members.length), { size: 12, color: "text-muted" }),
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
  return { expand, choose, header }
}
module.exports = { createFolders }
