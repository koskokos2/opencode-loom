import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { git, gitStdin, nameSome } from "./git-command"
import { untrackedAndIgnored } from "./ignored-files"

const split = (output: string) => output.split("\0").filter(Boolean)

/**
 * Edited files marked with `git update-index --assume-unchanged`. git doesn't list their edits, and a stash resets them
 * without saving them. Undefined when git couldn't tell.
 */
export async function hiddenEdits(top: string) {
  const listed = await gitStdin(top, ["ls-files", "-v", "-z"], "")
  if (listed.code !== 0) return undefined
  // git shows the tag in lower case for these.
  const hidden = split(listed.stdout)
    .filter((entry) => /^[a-z] /.test(entry))
    .map((entry) => entry.slice(2))
  if (hidden.length === 0) return []
  const index = await git(top, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
  if (index.code !== 0) return undefined
  // Only without the mark does git compare them, so it's taken off in a copy of the index.
  const folder = await mkdtemp(join(tmpdir(), "loom-index-"))
  const variables = { GIT_INDEX_FILE: join(folder, "index") }
  try {
    await copyFile(index.stdout.replace(/\n$/, ""), variables.GIT_INDEX_FILE)
    const paths = hidden.join("\0") + "\0"
    const unmark = ["update-index", "--no-assume-unchanged", "-z", "--stdin"]
    const unmarked = await gitStdin(top, unmark, paths, undefined, variables)
    if (unmarked.code !== 0) return undefined
    const diff = ["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z"]
    const changed = await gitStdin(top, diff, "", undefined, variables)
    if (changed.code !== 0) return undefined
    const edited = new Set(split(changed.stdout))
    return hidden.filter((path) => edited.has(path))
  } catch {
    return undefined
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * Staged renames at or below `prefix` that only change a name's case, on a disk that ignores case. git can't stash them
 * by path: restoring the old name fails while the file is still there under the new one.
 */
export async function caseRenames(top: string, prefix = "") {
  const output = await git(top, ["diff", "--cached", "--no-ext-diff", "--no-renames", "--name-status", "-z"])
  if (output.code !== 0) return []
  const parts = split(output.stdout)
  const fold = (path: string) => path.normalize("NFC").toLowerCase()
  const deleted = new Map<string, string>()
  const added: string[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] === "D") deleted.set(fold(parts[i + 1]), parts[i + 1])
    if (parts[i] === "A") added.push(parts[i + 1])
  }
  const found: string[] = []
  for (const path of added) {
    const old = deleted.get(fold(path))
    if (!old || (!path.startsWith(prefix) && !old.startsWith(prefix))) continue
    const [before, after] = await Promise.all([old, path].map((name) => lstat(join(top, name)).catch(() => undefined)))
    if (before && after && before.ino === after.ino && before.dev === after.dev) found.push(path)
  }
  return found
}

/**
 * Changes at or below `prefix` that git can only stash together with everything else in the checkout, as a function
 * that tells why it can't do so `where` it was asked to. Undefined when there are none.
 */
export async function needsWholeStash(top: string, prefix = "") {
  const renamed = await caseRenames(top, prefix)
  if (renamed.length > 0)
    return (where: string) =>
      `Git can't stash ${nameSome(renamed)} ${where}, as only the case of the name changed. Commit or undo the rename first.`
  const removed = await untrackedAndIgnored(top, prefix)
  if (removed.length > 0)
    return (where: string) =>
      `Git can't stash the removal of ${nameSome(removed)} ${where}, as ${removed.length === 1 ? "the file is" : "the files are"} still there and ignored. Commit the removal first.`
  return undefined
}

/** The conflicted files, whose versions the index holds side by side. git stashes nothing while there are any. */
export async function conflicts(top: string) {
  const output = await git(top, ["ls-files", "--unmerged", "-z"])
  const entries = split(output.stdout)
  const paths = [...new Set(entries.map((entry) => entry.slice(entry.indexOf("\t") + 1)))]
  return {
    paths,
    /** Leaves the files as they are and forgets the versions in conflict. */
    clear: () =>
      gitStdin(
        top,
        ["--literal-pathspecs", "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
        paths.join("\0") + "\0",
      ),
    /** Marks the files as conflicted again after `clear`. */
    reinstate: () => {
      const id = "0".repeat(entries[0]?.split(" ")[1]?.length ?? 40)
      const lines = [...paths.map((path) => `0 ${id}\t${path}`), ...entries]
      return gitStdin(top, ["update-index", "-z", "--index-info"], lines.join("\0") + "\0")
    },
  }
}

/** Why Loom won't stash over edits git hides, or undefined when there are none. */
export async function hiddenEditsReason(top: string, name: (paths: string[]) => string) {
  const paths = await hiddenEdits(top)
  if (!paths) return "Couldn't check for edits git doesn't list."
  if (paths.length === 0) return undefined
  const [are, them] = paths.length === 1 ? ["is", "it"] : ["are", "them"]
  return `${name(paths)} ${are} edited but marked --assume-unchanged, and stashing would lose the edits. Unmark ${them} with "git update-index --no-assume-unchanged", then try again.`
}
