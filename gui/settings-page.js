// Loom's settings live on their own page in the Settings navigation, grouped
// as sections, instead of as rows under Extensions › Plugins.
/** @type {{title:string,ids:string[]}[]} */
const sections = [
  { title: "About", ids: ["changelog", "diagnostics", "review-quick-action"] },
  {
    title: "Left sidebar",
    ids: ["left-mode", "polish-button", "marquee", "activity-time", "strip-style", "suggest-groups", "open-in"],
  },
  { title: "Sessions", ids: ["aliases", "after-create"] },
  { title: "Sessions pop-up", ids: ["popup-shortcut", "popup-tab", "shift-tab"] },
  { title: "Git", ids: ["git-file-watcher", "background-fetch", "agent-prs", "repo-maintenance"] },
  { title: "Linear", ids: ["linear-account", "sprint-prs"] },
  { title: "Agent prompts", ids: ["agent-prompts"] },
  { title: "Hidden folders", ids: ["hidden-folders"] },
]

/** @typedef {Parameters<WindowContext["AddSetting"]>[0]} Setting */
/** @type {WeakMap<WindowContext,{settings:Map<string,Setting>,page?:Contribution}>} */
const pages = new WeakMap()
/** @param {WindowContext} ctx */
function registry(ctx) {
  let state = pages.get(ctx)
  if (!state) {
    state = { settings: new Map() }
    pages.set(ctx, state)
  }
  return state
}

/** Adds a row to Loom's settings page. @param {WindowContext} ctx @param {Setting} setting */
function addSetting(ctx, setting) {
  const state = registry(ctx)
  state.settings.set(setting.id, setting)
  state.page?.Refresh()
}

/** @param {Setting[]} rows @param {View} view */
function list(rows, view) {
  // Loaded on use, so modules that only add settings also load outside Desktop.
  const ui = require("@opencode/ui")
  return ui.settingsList(
    { w: "full" },
    rows.map((setting) =>
      ui.settingsRow(
        { key: "loom-setting-" + setting.id, id: setting.id, title: setting.title, description: setting.description },
        ui.box({ key: "loom-control-" + setting.id, shrink: false }, [setting.render(view) ?? null]),
      ),
    ),
  )
}

/** Registers the page once every module has added its rows. @param {WindowContext} ctx */
function installSettingsPage(ctx) {
  const state = registry(ctx)
  state.page = ctx.AddSettingsPage({
    id: "loom",
    title: "Loom",
    description: "Sidebar, Sessions pop-up, Git and pull request preferences.",
    icon: "loom-threads",
    entries: [...state.settings.values()].map(({ id, title, description, keywords }) => ({
      id,
      title,
      description,
      keywords,
    })),
    render: (view) => {
      const ui = require("@opencode/ui")
      const placed = new Set(sections.flatMap(({ ids }) => ids))
      const groups = [...sections, { title: "More", ids: [...state.settings.keys()].filter((id) => !placed.has(id)) }]
      return ui.col(
        { w: "full", gap: 24 },
        groups.flatMap(({ title, ids }) => {
          const rows = ids.flatMap((id) => {
            const setting = state.settings.get(id)
            return setting ? [setting] : []
          })
          if (!rows.length) return []
          return [
            ui.col({ w: "full", gap: 8 }, [
              ui.text(title, { size: 13, weight: "medium", color: "text-strong" }),
              list(rows, view),
            ]),
          ]
        }),
      )
    },
  })
}

module.exports = { addSetting, installSettingsPage }
