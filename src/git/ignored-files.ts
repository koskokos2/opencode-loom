import { lstat } from "node:fs/promises"
import { join } from "node:path"
import { fail, git, gitStdin, nameSome, topLevel } from "./git-command"
import { sameContent } from "./same-content"

const BATCH = 200

/** Folders and files that package managers, interpreters and file managers make again, so losing one costs nothing. */
const REPLACEABLE = /(?:^|\/)(?:node_modules|bower_components|__pycache__|\.DS_Store|Thumbs\.db)(?:\/|$)/

/**
 * Ignored files that git would delete to write the files at `paths`: one at such a path, in a folder of that name
 * (given as the folder, ending in "/"), or where a folder has to be. With `replaced`, a file at the path itself doesn't
 * count, as a stash saves that one.
 */
async function ignoredInTheWay(directory: string, paths: string[], replaced = false) {
  const candidates = new Map<string, boolean>()
  const known = new Map<string, "folder" | "missing">()
  for (const path of paths) {
    let prefix = ""
    for (const part of path.split("/")) {
      prefix = prefix ? `${prefix}/${part}` : part
      if (known.get(prefix) === "missing") break
      if (known.has(prefix) && prefix !== path) continue
      const entry = await lstat(join(directory, prefix)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw new Error(`Couldn't inspect incoming paths: ${String(error)}`)
      })
      if (!entry) {
        known.set(prefix, "missing")
        break
      }
      if (!entry.isDirectory() || prefix === path) {
        if (!replaced || prefix !== path || entry.isDirectory()) candidates.set(prefix, entry.isDirectory())
        break
      }
      known.set(prefix, "folder")
    }
  }
  const found: string[] = []
  const listed = [...candidates.keys()]
  for (let i = 0; i < listed.length; i += BATCH) {
    const batch = listed.slice(i, i + BATCH)
    // Without --directory: git can't list a single file inside an ignored folder with it.
    const ignored = await git(directory, [
      ...["--literal-pathspecs", "ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--"],
      ...batch,
    ])
    // One file is enough to know, even when a folder holds too many to list.
    if (ignored.code !== 0 && !ignored.stdout)
      throw new Error(fail(ignored, "Couldn't check for ignored files.").output)
    const files = ignored.stdout.split("\0").filter(Boolean)
    const exact = new Set(files)
    for (const path of batch)
      if (exact.has(path)) found.push(path)
      else if (candidates.get(path) && files.some((file) => file.startsWith(`${path}/`)))
        found.push(replaced ? path : `${path}/`)
  }
  return found
}

/** A file git is about to write. Without its content's `id`, one already there counts as lost even when it's the same. */
type Incoming = { path: string; mode?: string; id?: string }

/** Files `tree` has that `from` lacks or has as another kind of file. `filter` can ask for changed ones too. */
async function incomingFiles(directory: string, from: string, tree: string, filter = "AT") {
  const args = ["diff-tree", "-r", "-z", "--no-renames", "--raw", `--diff-filter=${filter}`, from, tree]
  const output = await gitStdin(directory, args, "")
  if (output.code !== 0) throw new Error(fail(output, "Couldn't check incoming paths.").output)
  if (output.stdout.includes("\uFFFD")) throw new Error("Couldn't safely decode incoming file names.")
  const files: Incoming[] = []
  const parts = output.stdout.split("\0")
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode, , id] = parts[i].split(" ")
    // Checking out a submodule's reference leaves whatever is in its folder alone.
    if (mode !== "160000") files.push({ path: parts[i + 1], mode, id })
  }
  return files
}

/** Ignored files whose content is lost when git writes `incoming`. */
async function overwritten(directory: string, incoming: Incoming[]) {
  const files = new Map(incoming.filter(({ path }) => !REPLACEABLE.test(path)).map((file) => [file.path, file]))
  const found = await ignoredInTheWay(directory, [...files.keys()])
  const known = found.flatMap((path) => {
    const { mode, id } = files.get(path) ?? {}
    return mode && id ? [{ path, mode, id }] : []
  })
  const same = await sameContent(directory, known)
  return found.filter((path) => !same.has(path))
}

/** Ignored files that merging or checking out `tree`, the result, over HEAD would write over. */
export const overwrittenBy = async (directory: string, tree: string) =>
  overwritten(directory, await incomingFiles(directory, "HEAD", tree))

/**
 * Paths that rebasing the commits in `range` writes on the way although HEAD doesn't have them, and all that the commits
 * touch.
 */
async function replayedPaths(directory: string, range: string[]) {
  const args = ["log", "--format=", "--no-show-signature", "--no-merges", "--no-renames", "--name-status", "-z"]
  const log = await gitStdin(directory, [...args, ...range, "--"], "")
  if (log.code !== 0) throw new Error(fail(log, "Couldn't check the commits to rebase.").output)
  const touched = new Set<string>()
  const written = new Set<string>()
  const parts = log.stdout.split("\0").filter(Boolean)
  for (let i = 0; i + 1 < parts.length; i += 2) {
    touched.add(parts[i + 1])
    if (!parts[i].endsWith("D")) written.add(parts[i + 1])
  }
  if (written.size === 0) return { touched, passing: [] }
  const paths = [...written]
  // One path per line, so a name with a line break can't be asked about and counts as missing.
  const asked = paths.filter((path) => !path.includes("\n"))
  const names = asked.map((path) => `HEAD:${path}\n`).join("")
  const kept = await gitStdin(directory, ["cat-file", "--batch-check=%(objectname)"], names)
  if (kept.code !== 0) throw new Error(fail(kept, "Couldn't check the commits to rebase.").output)
  const answers = kept.stdout.split("\n")
  const present = new Set(asked.filter((_, index) => !answers[index].endsWith(" missing")))
  return { touched, passing: paths.filter((path) => !present.has(path)) }
}

const refusal = (files: string[], would: string, why: string, then: string) => {
  const [them, are] = files.length === 1 ? ["it", "is"] : ["them", "are"]
  return `error: Nothing was changed. ${would} ${nameSome(files)}, which ${are} ignored here but ${why}. Move ${them} out of the repository, ${then}, then put ${them} back.`
}

/**
 * Why Loom won't rebase onto `target`. git first checks that out and then replays the branch's own commits one by one,
 * writing over ignored files that either has, and deletes those that a later commit stops tracking.
 */
export async function rebaseRefusal(directory: string, target: string) {
  const incoming = await incomingFiles(directory, "HEAD", target)
  const lost = async (range: string[]) => {
    const { touched, passing } = await replayedPaths(directory, range)
    const paths = new Set(incoming.map((file) => file.path))
    return overwritten(directory, [
      ...incoming.map((file) => (touched.has(file.path) ? { path: file.path } : file)),
      ...passing.filter((path) => !paths.has(path)).map((path) => ({ path })),
    ])
  }
  let files = await lost([`${target}..HEAD`])
  // git leaves out commits that `target` already has as a copy. Finding those is slow, so only when it matters.
  if (files.length > 0) files = await lost(["--cherry-pick", "--right-only", `${target}...HEAD`])
  if (files.length === 0) return undefined
  return refusal(files, "Rebasing would delete", "tracked in commits that the rebase goes through", "rebase")
}

/** Why Loom won't merge `target` in a pull. A file that only this branch removed stays removed, so it doesn't count. */
export async function pullRefusal(directory: string, target: string) {
  const base = await git(directory, ["merge-base", "HEAD", target])
  if (base.code !== 0) return undefined
  const [incoming, changed] = await Promise.all([
    incomingFiles(directory, "HEAD", target),
    incomingFiles(directory, base.stdout.trim(), target, "AMT"),
  ])
  const paths = new Set(changed.map((file) => file.path))
  const files = await overwritten(
    directory,
    incoming.filter((file) => paths.has(file.path)),
  )
  if (files.length === 0) return undefined
  return refusal(files, "Pulling would overwrite", "tracked in the incoming commits", "pull")
}

/** Why Loom won't check out any of `revisions` in `folder`; those git doesn't know are left for the checkout to report. */
export async function checkoutRefusal(folder: string, revisions: string[], name: string, then = "switch") {
  const directory = await topLevel(folder)
  const files = new Set<string>()
  for (const revision of revisions) {
    const commit = await git(directory, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`])
    if (commit.code !== 0) continue
    const found = await overwrittenBy(directory, commit.stdout.trim()).catch(() => [])
    for (const file of found) files.add(file)
  }
  if (files.size === 0) return undefined
  return refusal([...files], `Checking out ${name} would overwrite`, "tracked there", then)
}

/** Why Loom won't stash: restoring a tracked file at or below `prefix` would delete ignored files a stash can't hold. */
export async function stashRefusal(top: string, prefix = "") {
  const output = await git(top, ["diff", "--no-ext-diff", "--no-renames", "--raw", "--diff-filter=DT", "-z", "HEAD"])
  if (output.code !== 0) return undefined
  const parts = output.stdout.split("\0")
  const paths: string[] = []
  for (let i = 0; i + 1 < parts.length; i += 2)
    // A submodule is only a reference, so restoring one leaves its folder alone.
    if (!parts[i].startsWith(":160000") && parts[i + 1].startsWith(prefix)) paths.push(parts[i + 1])
  const files = await ignoredInTheWay(top, paths, true).catch(() => undefined)
  if (!files) return "Couldn't check for ignored files that stashing would delete."
  if (files.length === 0) return undefined
  const [them, are] = files.length === 1 ? ["it", "is"] : ["them", "are"]
  return `${nameSome(files)} took the place of a tracked file and ${are} ignored, so stashing would delete ${them} without a backup. Move ${them} out of the way first.`
}

/** Files at or below `prefix` removed from the index with `git rm --cached` that are still there, and ignored. */
export async function untrackedAndIgnored(top: string, prefix = "") {
  const args = ["diff", "--cached", "--no-ext-diff", "--no-renames", "--name-only", "--diff-filter=D", "-z"]
  const removed = await git(top, args)
  if (removed.code !== 0 || !removed.stdout) return []
  const ignored = await gitStdin(top, ["check-ignore", "-z", "--stdin"], removed.stdout)
  if (ignored.code !== 0) return []
  const paths = ignored.stdout.split("\0").filter((path) => path && path.startsWith(prefix))
  const there = await Promise.all(
    paths.map((path) =>
      lstat(join(top, path)).then(
        (info) => !info.isDirectory(),
        () => false,
      ),
    ),
  )
  return paths.filter((_, index) => there[index])
}
