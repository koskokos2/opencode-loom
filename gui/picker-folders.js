const ui = require("@opencode/ui")
const { relativeTime } = require("./generated/agent-activity")
const { groupOf } = require("./generated/folder-groups")
const { tint } = require("./group-editor")
const { prMark } = require("./pr-mark")

/** @param {Groups} model @param {TreeData} data @param {string} filter */
function folderChoices(model, data, filter) {
  const hidden = data.prefs.options().hidden
  const showBranch = data.prefs.branch.Get().shown
  const names = new Set()
  const duplicates = new Set()
  for (const group of model.groups) {
    if (!group.path || hidden.has(group.path)) continue
    if (names.has(group.name)) duplicates.add(group.name)
    names.add(group.name)
  }
  /** @type {Map<string, Item[]>} */
  const pinned = new Map()
  for (const { group, item } of model.pinned) {
    const list = pinned.get(group.path) || []
    list.push(item)
    pinned.set(group.path, list)
  }
  const choices = []
  for (const group of model.groups) {
    const key = group.path
    if (!key || hidden.has(key)) continue
    const branch = data.git.get(key)?.branch || ""
    const parentMatch = !!filter && !group.name.toLowerCase().includes(filter) && key.toLowerCase().includes(filter)
    if (filter && !key.toLowerCase().includes(filter) && !branch.toLowerCase().includes(filter)) continue
    const detail = [showBranch && branch, (duplicates.has(group.name) || parentMatch) && key]
      .filter(Boolean)
      .join(" · ")
    choices.push({ group, key, detail, branch, showBranch, pins: pinned.get(key) || [] })
  }
  return choices
}

/** @param {ReturnType<typeof folderChoices>[number]} row @param {TreeData} data
 * @param {ReturnType<typeof import("./pr-reader").installReader>} reader
 * @param {number} now @param {boolean} selected @param {boolean} canAsk @param {(ask:boolean)=>void} pick */
function choiceRow(row, data, reader, now, selected, canAsk, pick) {
  const { group, key, detail, branch, pins } = row
  const member = groupOf(data.prefs.groups.Get().list, key)
  const pr = branch && row.showBranch && data.prs.get(key)
  let count = pins.length
  let latest = pins.reduce((time, item) => Math.max(time, item.updated), 0)
  for (const item of group.items)
    if (!item.draft) {
      count++
      latest = Math.max(latest, item.updated)
    }
  const meta = count ? `${count} · ${relativeTime(latest, now)}` : "—"
  return ui.frame(
    {
      key: "loom-choice-" + key,
      direction: "row",
      w: "full",
      h: detail ? 42 : 30,
      px: 8,
      align: "center",
      gap: 6,
      radius: 8,
      role: "button",
      focusable: true,
      label: group.name,
      help: [key, branch].filter(Boolean).join("\n"),
      selected,
      hoverGroup: true,
      hover: "surface-hover",
      onPress: (e) => pick(!!e.alt),
    },
    [
      ui.icon("folder", { size: 14, color: member ? tint(member.color) : "icon-base" }),
      ui.col({ grow: 1, minW: 0, gap: 2 }, [
        ui.text(group.name, { size: 13, truncate: true }),
        ...(detail
          ? [
              ui.row({ w: "full", align: "center", gap: 4 }, [
                ...(pr
                  ? [
                      ui.box(
                        {
                          key: "loom-choice-pr-" + key,
                          role: "button",
                          label: `${pr.repo} #${pr.number}`,
                          focusable: true,
                          onPress: () => reader.open(pr),
                        },
                        [prMark(pr, reader.comments.label(pr))],
                      ),
                    ]
                  : []),
                ui.text(detail, { size: 11, color: "text-muted", truncate: true, minW: 0, grow: 1 }),
              ]),
            ]
          : []),
      ]),
      ...(canAsk
        ? [
            ui.box({ revealOnHover: !selected }, [
              ui.button({
                key: "loom-ask-" + key,
                text: "Choose alias",
                size: "small",
                variant: "ghost-muted",
                onPress: () => pick(true),
              }),
            ]),
          ]
        : []),
      ui.row({ minW: 14, align: "center", h: 20 }, [
        ...(!selected
          ? [
              ui.text(meta, {
                key: "loom-folder-activity-" + key,
                size: 12,
                color: "text-weak",
                hoverGroupColor: "#00000000",
              }),
            ]
          : []),
        ui.icon("plus", {
          key: "loom-new-plus-" + key,
          pin: { right: 0, top: 3 },
          size: 14,
          color: "icon-base",
          revealOnHover: !selected,
        }),
      ]),
    ],
  )
}
module.exports = { folderChoices, choiceRow }
