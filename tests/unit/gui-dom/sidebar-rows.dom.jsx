import { expect, test } from "bun:test"
import { createFilterState } from "../../../src/gui/sidebar/filter-state"
import { createSidebarItems } from "../../../src/gui/sidebar/sidebar-items"
import { context, show } from "./support"

const rows = ["parent", "other", "old"].map((id, index) => ({
  ...{ id, title: id, projectID: "p", directory: "/app", updated: 3 - index },
}))
/** The sidebar's folder with this session or subagent on screen. */
function sidebar(shown, { folded = false, limit = 5, title } = {}) {
  const parents = { "parent/child": "parent", "old/child": "old" }
  const root = (id) => parents[id] ?? id
  const ctx = context({
    sessions: { current: () => (shown ? { id: shown, server: { data: { session: { root } } } } : undefined) },
    servers: { get: () => undefined },
  })
  const no = () => false
  const value = (current) => ({ value: current })
  const stores = {
    ...{ idleSessions: value({ hide: true }), idleAfter: value({ days: 0 }), idleFolders: value({ hide: false }) },
    ...{ idleFolderIgnore: value({}), branchLine: value({}), gitLine: value({}), activityTime: value({}) },
  }
  const shared = {
    ...{ ctx, stores, pinnedGlobally: no, pinnedLocally: no, sessions: () => rows },
    ...{ gitStates: () => ({}), branchPr: () => undefined },
  }
  const search = { filtering: no, narrowed: no }
  const filter = createFilterState({ ...shared, sidebarSearch: search, stripKindOf: () => undefined })
  const deps = {
    ...shared,
    ...{
      ui: ctx.ui,
      SearchContext: filter.SearchContext,
      sessionsById: () => new Map(rows.map((row) => [row.id, { ...row, title: title ?? row.title }])),
    },
    ...{ collapsed: () => folded, limits: {}, sessionStep: () => limit, folderGroups: () => [], labelNow: () => 0 },
  }
  const { WorktreeNode } = createSidebarItems(
    new Proxy(deps, { get: (target, name) => (name in target ? target[name] : () => undefined) }),
  )
  const item = { project: { canonical: "/app", name: "app" }, worktree: { directory: "/app", sessions: rows } }
  const dispose = show(() => <WorktreeNode id="p" item={() => item} flat />)
  const active = [...document.querySelectorAll(".wts-active")].map((row) => row.getAttribute("title"))
  const listed = [...document.querySelectorAll(".wts-session-row")].map((row) => row.title)
  const keys = [...document.querySelectorAll(".wts-row")].map((row) => row.dataset.wtsKey)
  dispose()
  return { active, listed, keys, idle: rows.filter(filter.idleSession).map((row) => row.id) }
}

test("a subagent on screen counts as its parent being open in the sidebar", () => {
  for (const shown of ["parent", "parent/child"]) {
    expect(sidebar(shown)).toMatchObject({ active: ["parent"], idle: ["other", "old"] })
    expect(sidebar(shown, { folded: true }).active).toEqual(["/app"])
  }
  // The open session stays listed below the folder's limit.
  expect(sidebar("old/child", { limit: 1 }).listed).toEqual(["parent", "old"])
  expect(sidebar(undefined)).toMatchObject({ active: [], idle: ["parent", "other", "old"] })
})

test("rows are told apart by their item, also when sessions share a title", () => {
  expect(sidebar(undefined, { title: "Untitled" }).keys).toEqual([
    "folder:p",
    "session:parent",
    "session:other",
    "session:old",
  ])
})
