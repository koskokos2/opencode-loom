import type { ChangedFile } from "../rpc/git-types"

export const basename = (path: string) => path.split("/").pop() ?? path
export const dirOf = (path: string) => {
  const slash = path.lastIndexOf("/")
  return slash === -1 ? "" : path.slice(0, slash + 1)
}

export type TreeNode = { name: string; path: string; dirs: TreeNode[]; files: ChangedFile[] }

// The same order as localeCompare, without setting up a comparison for every pair.
const collator = new Intl.Collator()

// Searching lowercases every listed path on each keystroke, so each file's stays cached.
const lowerPaths = new WeakMap<ChangedFile, string>()
export const lowerPath = (file: ChangedFile) => {
  let lower = lowerPaths.get(file)
  if (lower === undefined) {
    lower = file.path.toLowerCase()
    lowerPaths.set(file, lower)
  }
  return lower
}

export function buildTree(files: readonly ChangedFile[]): TreeNode {
  const root: TreeNode = { name: "", path: "", dirs: [], files: [] }
  const byPath = new Map<string, TreeNode>()
  for (const file of files) {
    const parts = file.path.split("/")
    let node = root
    for (let i = 0; i < parts.length - 1; i++) {
      const path = node.path ? `${node.path}/${parts[i]}` : parts[i]
      let child = byPath.get(path)
      if (!child) {
        child = { name: parts[i], path, dirs: [], files: [] }
        byPath.set(path, child)
        node.dirs.push(child)
      }
      node = child
    }
    node.files.push(file)
  }
  // Folders with a single subfolder and no files read as one row, like "legacy / src / gen".
  const compress = (node: TreeNode): TreeNode => {
    let current = node
    while (current !== root && current.files.length === 0 && current.dirs.length === 1) {
      const child = current.dirs[0]
      current = { name: `${current.name} / ${child.name}`, path: child.path, dirs: child.dirs, files: child.files }
    }
    const sort = (a: { name: string }, b: { name: string }) => collator.compare(a.name, b.name)
    return {
      ...current,
      dirs: current.dirs.map(compress).sort(sort),
      files: [...current.files].sort((a, b) => collator.compare(basename(a.path), basename(b.path))),
    }
  }
  return compress(root)
}

// Tree nodes don't change once built, so each folder's file list is collected once.
const filesUnderCache = new WeakMap<TreeNode, ChangedFile[]>()
export const filesUnder = (node: TreeNode): ChangedFile[] => {
  let files = filesUnderCache.get(node)
  if (!files) {
    files = [...node.files, ...node.dirs.flatMap(filesUnder)]
    filesUnderCache.set(node, files)
  }
  return files
}

export const samePaths = (a: TreeNode, b: TreeNode) => {
  const left = filesUnder(a)
  const right = filesUnder(b)
  return left.length === right.length && left.every((file, index) => file.path === right[index].path)
}
