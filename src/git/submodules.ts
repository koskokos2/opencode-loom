import { readdir, readFile, realpath, stat } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import { runGitRead } from "./run"

const REPOSITORIES_AT_ONCE = 8

/** A submodule's Git folder, and its checkout when there is one. */
export type Submodule = { gitDir: string; checkout?: string }

const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT"
const exists = (path: string) =>
  stat(path).then(
    () => true,
    (error: unknown) => {
      if (missing(error)) return false
      throw error
    },
  )
const read = async (args: string[], none?: number) => {
  const output = await runGitRead(args)
  if (output.code !== 0 && output.code !== none) throw new Error(output.stderr)
  return output.code === 0 ? output.stdout : ""
}
const count = (amount: number, one: string, other = `${one}s`) =>
  amount ? [`${amount} ${amount === 1 ? one : other}`] : []

/** The Git folders at or below `folder`, which is named after a submodule. A name can have slashes in it. */
async function gitDirsIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true })
  if (entries.some((entry) => entry.name === "HEAD" && entry.isFile())) return [folder]
  const folders = entries.filter((entry) => entry.isDirectory())
  return (await Promise.all(folders.map((entry) => gitDirsIn(join(folder, entry.name))))).flat()
}

async function unsavedIn({ gitDir, checkout }: Submodule) {
  // The folder core.worktree names can be gone, and git then refuses to read anything.
  const git = ["--git-dir", gitDir, "--work-tree", gitDir]
  const [status, head, stash, shallow] = await Promise.all([
    checkout
      ? read([
          ...["-C", checkout, "--no-optional-locks", "status", "--porcelain", "-z", "--no-renames"],
          // A submodule inside this one is looked at by itself.
          ...["--untracked-files=all", "--ignore-submodules=dirty"],
        ])
      : "",
    read([...git, "rev-parse", "--verify", "--quiet", "HEAD"], 1),
    read([...git, "rev-parse", "--verify", "--quiet", "refs/stash"], 1),
    // Where a shallow fetch cut the history off. The remote sent these, though no remote branch here may hold them.
    readFile(join(gitDir, "shallow"), "utf8").catch((error: unknown) => {
      if (missing(error)) return ""
      throw error
    }),
  ])
  const fetched = ["--remotes", ...shallow.split("\n").filter(Boolean)]
  const [commits, stashes] = await Promise.all([
    read([...git, "rev-list", "--count", ...(head ? ["HEAD"] : []), "--branches", "--not", ...fetched]),
    stash ? read([...git, "rev-list", "--walk-reflogs", "refs/stash"]) : "",
  ])
  return [
    ...count(status.split("\0").filter(Boolean).length, "uncommitted file"),
    // Without its log, git only knows the newest one.
    ...count(stash ? Math.max(1, stashes.split("\n").filter(Boolean).length) : 0, "stash", "stashes"),
    ...count(Number(commits), "commit not on a remote branch", "commits not on a remote branch"),
  ].join(", ")
}

/**
 * What is lost with the submodules of the linked worktree at `root`, one line for each that has any. git keeps their
 * Git folders inside the worktree's own, also after a submodule's checkout is gone. Undefined when git would delete the
 * worktree without being forced. `found` are the submodules checked out in it, `direct` whether any is its own.
 */
export async function submoduleWork(root: string, found: Submodule[], direct: boolean) {
  const own = await runGitRead(["-C", root, "rev-parse", "--absolute-git-dir"])
  if (own.code !== 0) return /not a git repository/i.test(own.stderr) ? undefined : { unsaved: [], complete: false }
  const modules = join(own.stdout.replace(/\n$/, ""), "modules")
  let complete = true
  const failed = () => {
    complete = false
    return ""
  }
  if (!direct && !(await exists(modules).catch(() => true))) return undefined
  const seen = new Set(found.map(({ gitDir }) => gitDir))
  const waiting = [...found]
  const add = async (folder: string) => {
    if (!(await exists(folder))) return
    for (const gitDir of await gitDirsIn(await realpath(folder))) {
      if (seen.has(gitDir)) continue
      seen.add(gitDir)
      const path = (await read(["config", "--file", join(gitDir, "config"), "--get", "core.worktree"], 1)).trim()
      const checkout = path && resolve(gitDir, path)
      waiting.push({ gitDir, ...(checkout && (await exists(join(checkout, ".git"))) ? { checkout } : {}) })
    }
  }
  await add(modules).catch(failed)
  const unsaved: string[] = []
  while (waiting.length > 0) {
    const lines = await Promise.all(
      waiting.splice(0, REPOSITORIES_AT_ONCE).map(async (submodule) => {
        const { gitDir, checkout } = submodule
        const [work] = await Promise.all([
          unsavedIn(submodule).catch(failed),
          add(join(gitDir, "modules")).catch(failed),
        ])
        const name = checkout ? relative(root, checkout) : `${relative(modules, gitDir)} (not checked out)`
        return work ? [`${name}: ${work}`] : []
      }),
    )
    unsaved.push(...lines.flat())
  }
  return { unsaved: unsaved.sort(), complete }
}
