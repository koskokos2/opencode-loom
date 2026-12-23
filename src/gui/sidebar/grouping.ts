import type { Accessor } from "solid-js"
import { addToGroup, type FolderGroup, groupOf, pruneGroups, withKnownColors } from "../../folder-groups"
import { basename } from "../paths"
import type { GuiStores } from "../plugin-context"
import type { createBranchPrs } from "../prs/branch-prs"
import type { Narrow, ProjectGroup, ProjectRow, SessionRow, WorktreeGroup } from "../session-types"

export type GroupingDeps = {
  branch: ReturnType<typeof createBranchPrs>["branch"]
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  heldRank: Accessor<{ id: string; rank: 0 | 1 | 2 | 3 } | undefined>
  projects: Accessor<ProjectRow[]>
  sessions: Accessor<SessionRow[] | undefined>
  stores: GuiStores
  stripKindOf: (session: SessionRow) => "waiting" | "running" | "unread" | undefined
}

export function createGrouping(deps: GroupingDeps) {
  const { branch, branchPr, heldRank, projects, sessions, stores, stripKindOf } = deps

  const folderGroups = () => withKnownColors(stores.folderGroups.value.list)
  const setFolderGroups = (list: readonly FolderGroup[]) => stores.folderGroups.set({ list: [...list] })
  const groupFor = (directory: string) => groupOf(folderGroups(), directory)
  const listedFolders = () =>
    new Set([
      ...projects().flatMap((project) => project.directories),
      ...(sessions() ?? []).map((session) => session.directory),
    ])
  // Grouped folders that no project or loaded session has.
  const unlistedMembers = () => {
    if (!stores.folderGroups.ready()) return []
    const members = folderGroups().flatMap((group) => group.members)
    if (members.length === 0) return []
    const known = listedFolders()
    return members.filter((directory) => !known.has(directory))
  }
  // Groups that lost folders here, as they last were. `emptied` ones went with their last folder.
  const reduced = new Map<string, { group: FolderGroup; gone: Set<string>; emptied: boolean }>()
  // Folders that are listed again go back to their group, unless it was ungrouped or they were placed elsewhere.
  const restoreFolders = () => {
    if (reduced.size === 0) return
    const known = listedFolders()
    const before = folderGroups()
    let list = before
    for (const [id, entry] of reduced) {
      for (const directory of entry.gone) {
        if (!known.has(directory)) continue
        entry.gone.delete(directory)
        if (groupOf(list, directory)) continue
        if (list.some((group) => group.id === id)) list = addToGroup(list, id, [directory])
        else if (entry.emptied) {
          list = [...list, { ...entry.group, members: [directory] }]
          entry.emptied = false
        }
      }
      if (entry.gone.size === 0) reduced.delete(id)
    }
    if (list !== before) setFolderGroups(list)
  }
  // After a load: folders whose worktree or project was removed leave their group, and empty groups go. When older
  // sessions weren't loaded, `hasOlder` says whether a folder still has any.
  // A folder that is listed again while the window is open goes back to its group.
  const pruneFolderGroups = async (hasOlder?: (directory: string) => Promise<boolean>) => {
    restoreFolders()
    let gone = unlistedMembers()
    if (hasOlder && gone.length > 0) {
      const kept = await Promise.all(gone.map(hasOlder))
      const without = new Set(gone.filter((_, index) => !kept[index]))
      gone = unlistedMembers().filter((directory) => without.has(directory))
    }
    if (gone.length === 0) return
    const list = folderGroups()
    for (const group of list) {
      const lost = group.members.filter((directory) => gone.includes(directory))
      if (lost.length === 0) continue
      reduced.set(group.id, {
        group: { ...group },
        gone: new Set([...(reduced.get(group.id)?.gone ?? []), ...lost]),
        emptied: lost.length === group.members.length,
      })
    }
    setFolderGroups(pruneGroups(list, (directory) => !gone.includes(directory)))
  }

  // "#123" also matches the folder whose checked-out branch has pull request 123, and a group's name matches all of
  // its folders.
  const folderMatches = (directory: string, needle: string) =>
    basename(directory).toLowerCase().includes(needle) ||
    !!groupFor(directory)?.name.toLowerCase().includes(needle) ||
    (stores.branchLine.value.shown && (branch(directory) ?? "").toLowerCase().includes(needle)) ||
    (/^#\d+$/.test(needle) && branchPr(directory)?.number === Number(needle.slice(1)))
  const sessionMatches = (session: SessionRow, needle: string, matches = folderMatches) =>
    !needle || session.title.toLowerCase().includes(needle) || matches(session.directory, needle)

  // The sidebar filter: `session` keeps matching sessions, `folder` keeps matching folders. `focus` (a strip group)
  // also drops folders left without sessions and opens collapsed ones. `all` lifts the per-folder session limit so
  // every match lists; hiding idle sessions alone keeps the limit.
  // Sessions in a folder, newest first. Sorting by status puts waiting ones first, then unread, then running, then the
  // rest, each group newest first; the open session keeps the rank it had when it was opened (see heldRank).
  const SESSION_STATUS_RANK = { waiting: 0, unread: 1, running: 2, other: 3 } as const
  const statusRank = (session: SessionRow) => {
    const held = heldRank()
    return held?.id === session.id ? held.rank : SESSION_STATUS_RANK[stripKindOf(session) ?? "other"]
  }
  const sessionOrder = (a: SessionRow, b: SessionRow) => {
    if (stores.sessionOrder.value.by === "status") {
      const gap = statusRank(a) - statusRank(b)
      if (gap) return gap
    }
    return b.updated - a.updated
  }
  const groupsFor = (needle: string, narrow?: Narrow): ProjectGroup[] | undefined => {
    const keep = narrow?.session
    const rows = sessions()
    if (!rows) return undefined
    const matchedFolders = new Map<string, boolean>()
    const matches = (directory: string) => {
      const cached = matchedFolders.get(directory)
      if (cached !== undefined) return cached
      const matched = folderMatches(directory, needle)
      matchedFolders.set(directory, matched)
      return matched
    }
    const groups = new Map<string, ProjectGroup>()
    const worktrees = new Map<string, WorktreeGroup>()
    const worktreeOf = (project: ProjectGroup, directory: string) => {
      const key = `${project.id}\n${directory}`
      let worktree = worktrees.get(key)
      if (!worktree) {
        worktree = { directory, updated: 0, sessions: [] }
        project.worktrees.push(worktree)
        worktrees.set(key, worktree)
      }
      return worktree
    }

    for (const info of projects()) {
      const project: ProjectGroup = {
        id: info.id,
        name: info.name,
        canonical: info.canonical,
        updated: info.active,
        worktrees: [],
      }
      for (const directory of info.directories) worktreeOf(project, directory)
      groups.set(info.id, project)
    }

    for (const row of rows) {
      if (!sessionMatches(row, needle, matches) || (keep && !keep(row))) continue
      let project = groups.get(row.projectID)
      if (!project) {
        project = {
          id: row.projectID,
          name: basename(row.directory),
          canonical: undefined,
          updated: 0,
          worktrees: [],
        }
        groups.set(row.projectID, project)
      }
      const worktree = worktreeOf(project, row.directory)
      worktree.sessions.push(row)
      worktree.updated = Math.max(worktree.updated, row.updated)
      project.updated = Math.max(project.updated, row.updated)
    }

    let list = [...groups.values()]
    const hidden = new Set(stores.folders.value.hidden)
    if (hidden.size > 0) {
      for (const project of list) {
        project.worktrees = project.worktrees.filter((worktree) => !hidden.has(worktree.directory))
      }
      list = list.filter((project) => project.worktrees.length > 0)
    }
    if (needle) {
      for (const project of list) {
        project.worktrees = project.worktrees.filter(
          (worktree) => worktree.sessions.length > 0 || matches(worktree.directory),
        )
      }
      list = list.filter((project) => project.worktrees.length > 0 || project.name.toLowerCase().includes(needle))
    }
    if (narrow) {
      const folder = narrow.folder
      for (const project of list) {
        project.worktrees = project.worktrees.filter(
          (worktree) => (!folder || folder(worktree.directory)) && (!narrow.focus || worktree.sessions.length > 0),
        )
      }
      list = list.filter((project) => project.worktrees.length > 0)
    }
    list.sort((a, b) => b.updated - a.updated)
    for (const project of list) {
      project.worktrees.sort((a, b) => {
        if (a.directory === project.canonical) return -1
        if (b.directory === project.canonical) return 1
        return b.updated - a.updated
      })
      for (const worktree of project.worktrees) worktree.sessions.sort(sessionOrder)
    }
    return list
  }

  const collapsed = (key: string) => stores.tree.value.collapsed.includes(key)
  const toggleCollapsed = (key: string) =>
    stores.tree.update((draft) => {
      const index = draft.collapsed.indexOf(key)
      if (index === -1) draft.collapsed.push(key)
      else draft.collapsed.splice(index, 1)
      return undefined
    })
  const expandDirectory = (directory: string) => {
    const suffix = `\n${directory}`
    if (!stores.tree.value.collapsed.some((key) => key.endsWith(suffix))) return
    stores.tree.update((draft) => {
      for (let index = draft.collapsed.length - 1; index >= 0; index--) {
        if (draft.collapsed[index].endsWith(suffix)) draft.collapsed.splice(index, 1)
      }
      return undefined
    })
  }
  return {
    collapsed,
    expandDirectory,
    folderGroups,
    folderMatches,
    groupFor,
    groupsFor,
    pruneFolderGroups,
    SESSION_STATUS_RANK,
    sessionMatches,
    sessionOrder,
    setFolderGroups,
    toggleCollapsed,
  }
}
