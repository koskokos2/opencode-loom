// Folder groups: folders from different repos that the sidebar lists together under one rail, until the user ungroups
// them. A folder belongs to at most one group.

export type FolderGroup = {
  readonly id: string
  readonly name: string
  /** A file name in icons/group without `.svg`; absent shows the name instead. */
  readonly icon?: string
  /** With an icon, shows the name all the time rather than only while pointed at. */
  readonly showName?: boolean
  readonly color: GroupColor
  /** Folder paths, in the order they were added. */
  readonly members: readonly string[]
  readonly created: number
}

// Amber, red and blue already mean waiting, failing and unread in the sidebar, so no group takes them.
export const GROUP_COLORS = ["purple", "pink", "green", "cyan", "lime", "slate", "coral", "brown", "pear"] as const
export type GroupColor = (typeof GROUP_COLORS)[number]

/** The first colour no group uses, else the least used one. */
export const nextGroupColor = (groups: readonly FolderGroup[]): GroupColor => {
  const uses = new Map<GroupColor, number>(GROUP_COLORS.map((color) => [color, 0]))
  for (const group of groups) uses.set(group.color, (uses.get(group.color) ?? 0) + 1)
  return GROUP_COLORS.reduce(
    (best, color) => ((uses.get(color) ?? 0) < (uses.get(best) ?? 0) ? color : best),
    GROUP_COLORS[0],
  )
}

const knownColor = (color: string): color is GroupColor => (GROUP_COLORS as readonly string[]).includes(color)
const hasKnownColor = (group: SavedGroup): group is FolderGroup => knownColor(group.color)
type SavedGroup = Omit<FolderGroup, "color"> & { readonly color: string }

/** Groups saved with a colour the palette no longer has take the first colour free among the others. */
export const withKnownColors = (groups: readonly SavedGroup[]): readonly FolderGroup[] => {
  if (groups.every(hasKnownColor)) return groups
  const used = groups.filter(hasKnownColor)
  return groups.map((group) => {
    if (hasKnownColor(group)) return group
    const fixed = { ...group, color: nextGroupColor(used) }
    used.push(fixed)
    return fixed
  })
}

/** The shared branch without a leading `feat/`-style segment, else the first folder's name. */
export const defaultGroupName = (branches: readonly (string | undefined)[], firstFolder: string) => {
  const shared = branches[0]
  if (shared && branches.every((branch) => branch === shared)) {
    const slash = shared.indexOf("/")
    return slash > 0 && slash < shared.length - 1 ? shared.slice(slash + 1) : shared
  }
  return firstFolder
}

/** Adds a group of `members`, taking them out of any group they were in; groups left empty are deleted. */
export const addGroup = (
  groups: readonly FolderGroup[],
  group: Omit<FolderGroup, "members"> & { members: readonly string[] },
): FolderGroup[] => {
  const members = [...new Set(group.members)]
  return [...withoutMembers(groups, members), { ...group, members }]
}

/** Adds folders to an existing group, taking them out of any other. */
export const addToGroup = (groups: readonly FolderGroup[], id: string, directories: readonly string[]) => {
  const target = groups.find((group) => group.id === id)
  if (!target) return [...groups]
  const added = directories.filter((directory) => !target.members.includes(directory))
  return withoutMembers(groups, added).map((group) =>
    group.id === id ? { ...group, members: [...group.members, ...added] } : group,
  )
}

/** Takes folders out of their groups; a group left without members is deleted. */
export const withoutMembers = (groups: readonly FolderGroup[], directories: readonly string[]) => {
  const drop = new Set(directories)
  return groups
    .map((group) =>
      group.members.some((member) => drop.has(member))
        ? { ...group, members: group.members.filter((member) => !drop.has(member)) }
        : group,
    )
    .filter((group) => group.members.length > 0)
}

/** Keeps only members that still exist; a group left without members is deleted. */
export const pruneGroups = (groups: readonly FolderGroup[], exists: (directory: string) => boolean) =>
  withoutMembers(
    groups,
    groups.flatMap((group) => group.members.filter((member) => !exists(member))),
  )

export const updateGroup = (
  groups: readonly FolderGroup[],
  id: string,
  patch: Partial<Pick<FolderGroup, "name" | "icon" | "color" | "showName">>,
) => groups.map((group) => (group.id === id ? { ...group, ...patch } : group))

export const removeGroup = (groups: readonly FolderGroup[], id: string) => groups.filter((group) => group.id !== id)

export const groupOf = (groups: readonly FolderGroup[], directory: string) =>
  groups.find((group) => group.members.includes(directory))

export type SuggestionFolder = {
  readonly directory: string
  /** The repository the folder is a checkout of. */
  readonly repo: string
  readonly branch?: string
  /** The repository's default branch, when known. */
  readonly base?: string
  /** The branch's upstream, such as `origin/main`. */
  readonly upstream?: string
}

const DEFAULT_BRANCHES = new Set(["main", "master"])

const isDefault = (name: string | undefined, base: string | undefined) =>
  !!name && (DEFAULT_BRANCHES.has(name) || name === base)

// A worktree's own base branch, like `worktree/alpha`, tracks the default branch rather than one of its own name.
const onBaseBranch = (folder: SuggestionFolder) =>
  isDefault(folder.branch, folder.base) || isDefault(folder.upstream?.replace(/^[^/]+\//, ""), folder.base)

/**
 * Folders from two or more repos on the same branch that no group holds yet, largest first. Default branches and
 * branches that track one never count, and neither do branches whose suggestion was dismissed.
 */
export const groupSuggestions = (
  folders: readonly SuggestionFolder[],
  groups: readonly FolderGroup[],
  dismissed: readonly string[],
) => {
  const grouped = new Set(groups.flatMap((group) => group.members))
  const skip = new Set(dismissed)
  const byBranch = new Map<string, SuggestionFolder[]>()
  for (const folder of folders) {
    const branch = folder.branch
    if (!branch || onBaseBranch(folder) || skip.has(branch)) continue
    if (grouped.has(folder.directory)) continue
    const list = byBranch.get(branch) ?? []
    if (!list.some((item) => item.directory === folder.directory)) list.push(folder)
    byBranch.set(branch, list)
  }
  return [...byBranch]
    .filter(([, list]) => new Set(list.map((folder) => folder.repo)).size >= 2)
    .map(([branch, list]) => ({ branch, directories: list.map((folder) => folder.directory) }))
    .sort((a, b) => b.directories.length - a.directories.length || a.branch.localeCompare(b.branch))
}

/** Whether every word of `needle` starts a word of the text, so "team" finds "team" but not "steam". */
export const wordsMatch = (text: string, needle: string) => {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  const parts = needle
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return parts.length > 0 && parts.every((part) => words.some((word) => word.startsWith(part)))
}
