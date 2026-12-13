// Folder paths come from the OS, so Windows paths use backslashes.
export const basename = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path

export const isInside = (root: string, path: string) => {
  const trim = (value: string) => value.replace(/[\\/]+$/, "")
  const base = trim(root)
  const inner = trim(path)
  return inner === base || inner.startsWith(`${base}/`) || inner.startsWith(`${base}\\`)
}

// One collator for every sort; localeCompare with options builds a new one per comparison.
export const FOLDER_NAMES = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

// Folder-list entries and collapsed-tree keys for folder groups start with this, which no worktree key can.
export const GROUP_KEY_PREFIX = "group\n"
