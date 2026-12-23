import { readFile, readdir, realpath } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import type { NestedCheckouts } from "../rpc/git-types"
import { runGitRead } from "./run"
import { type Submodule, submoduleWork } from "./submodules"

const SCAN_LIMIT_MS = 10_000
const READERS = 16
/** Package managers and interpreters make these again, and they can hold more folders than everything else together. */
const SKIPPED = new Set([".git", "node_modules", "bower_components", "__pycache__"])

const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT"

/** The real paths of every worktree of `folder`'s repository that still exists. */
async function listedWorktrees(folder: string) {
  const list = ["-C", folder, "worktree", "list", "--porcelain"]
  let output = await runGitRead([...list, "-z"])
  let end = "\0"
  // Git before 2.36 doesn't know -z.
  if (output.code === 129) {
    output = await runGitRead(list)
    end = "\n"
  }
  if (output.code !== 0) {
    // With its repository gone, only the folder itself can tell.
    if (/not a git repository/i.test(output.stderr)) return []
    throw new Error(output.stderr.trim() || "Couldn't list the repository's worktrees.")
  }
  const paths = output.stdout
    .split(end)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
  const real = await Promise.all(
    paths.map((path) => realpath(path).catch((error: unknown) => (missing(error) ? undefined : path))),
  )
  return real.filter((path) => path !== undefined)
}

/** What a folder with a `.git` in it is. A `.git` that can't be read as one still counts as someone's repository. */
async function kindOf(folder: string) {
  const args = ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"]
  // Prints a line only for a submodule.
  args.push("--show-superproject-working-tree")
  const { code, stdout } = await runGitRead(["-C", folder, ...args])
  if (code !== 0) {
    const link = await readFile(join(folder, ".git"), "utf8").catch(() => "")
    return { worktree: /^gitdir: .*[\\/]worktrees[\\/][^\\/]+\s*$/.test(link) }
  }
  const [top, own, common, parent] = stdout.split("\n")
  // Git passes over a folder that only has the name, and answers for the checkout around it.
  if ((await realpath(top).catch(() => top)) !== folder) return
  return { worktree: own !== common, ...(parent && { submodule: { gitDir: own, parent } }) }
}

/** Folders below `root` that have a `.git`, and bare repositories. */
async function scan(root: string, limit: number) {
  const deadline = performance.now() + limit
  const checkouts: string[] = []
  const bare: string[] = []
  const waiting = [root]
  let complete = true
  const read = async (folder: string) => {
    const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
      if (!missing(error)) complete = false
      return []
    })
    const names = new Map(entries.map((entry) => [entry.name, entry]))
    if (folder !== root) {
      if (names.has(".git")) checkouts.push(folder)
      else if (names.get("HEAD")?.isFile() && names.get("objects")?.isDirectory() && names.get("refs")?.isDirectory()) {
        bare.push(folder)
        return
      }
    }
    for (const entry of entries)
      if (entry.isDirectory() && !SKIPPED.has(entry.name)) waiting.push(join(folder, entry.name))
  }
  while (waiting.length > 0) {
    if (performance.now() > deadline) return { checkouts, bare, complete: false }
    await Promise.all(waiting.splice(-READERS).map(read))
  }
  return { checkouts, bare, complete }
}

export async function nestedCheckouts(directory: string, limit = SCAN_LIMIT_MS): Promise<NestedCheckouts> {
  const root = await realpath(directory).catch((error: unknown) => {
    if (!missing(error)) throw error
  })
  if (root === undefined) return { worktrees: [], repositories: [], complete: true }
  const [listed, found] = await Promise.all([listedWorktrees(root), scan(root, limit)])
  const worktrees = new Set(listed.filter((path) => path.startsWith(root + sep)))
  const repositories = new Set(found.bare)
  const submodules: Submodule[] = []
  let direct = false
  for (const folder of found.checkouts) {
    if (worktrees.has(folder)) continue
    const kind = await kindOf(folder)
    if (!kind) continue
    ;(kind.worktree ? worktrees : repositories).add(folder)
    if (!kind.submodule || kind.worktree) continue
    const { gitDir, parent } = kind.submodule
    submodules.push({ gitDir: await realpath(gitDir).catch(() => gitDir), checkout: folder })
    direct ||= (await realpath(parent).catch(() => parent)) === root
  }
  const named = (paths: Set<string>) => [...paths].map((path) => relative(root, path)).sort()
  const work = await submoduleWork(root, submodules, direct)
  return {
    worktrees: named(worktrees),
    repositories: named(repositories),
    complete: found.complete,
    ...(work && { submodules: work }),
  }
}
