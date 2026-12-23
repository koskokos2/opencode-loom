import { basename } from "node:path"
import { putLru } from "../lru"
import { git, gitStdin, topLevel } from "./git-command"
import { capture } from "./run"

/**
 * The checkout's changes as `git status --porcelain` lines, without nested repositories and worktrees nobody added: git
 * can't stash them, and switching or merging leaves them alone. Undefined when git couldn't tell.
 */
export async function localChanges(directory: string, ...options: string[]) {
  const status = await capture(directory, [
    "--no-optional-locks",
    "status",
    "--porcelain",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    ...options,
  ])
  if (status === undefined) return undefined
  // With every untracked file listed, only a repository of its own still shows up as a folder.
  const nested = (entry: string) => entry.startsWith("?? ") && entry.endsWith("/")
  const entries = status.split("\0").filter(Boolean)
  return {
    lines: entries.filter((entry) => !nested(entry)),
    nested: entries.filter(nested).map((entry) => entry.slice(3)),
  }
}

type LocalChanges = NonNullable<Awaited<ReturnType<typeof localChanges>>>
const pathOf = (line: string) => line.slice(3)

/**
 * Sorts what a stash left behind. Stashing a change to an ignore file brings the files it ignored into view: `uncovered`
 * ones were never part of the changes and git won't overwrite them. The rest are changes git couldn't stash.
 */
export function leftBehind(before: LocalChanges | undefined, after: LocalChanges) {
  const known = new Set(before?.lines.map(pathOf))
  const rules = [...known].some((path) => basename(path) === ".gitignore")
  const isUncovered = (line: string) => rules && line.startsWith("?? ") && !known.has(pathOf(line))
  return {
    left: after.lines.filter((line) => !isUncovered(line)).map(pathOf),
    uncovered: after.lines.filter(isUncovered).map(pathOf),
  }
}

const CHECKOUTS_KEPT = 50
const uncoveredBy = new Map<string, Set<string>>()
/** Remembers files a discard uncovered, so they don't stop its backup from being restored or a review checkout. */
export const noteUncovered = (top: string, paths: string[]) => {
  if (paths.length > 0) putLru(uncoveredBy, top, new Set([...(uncoveredBy.get(top) ?? []), ...paths]), CHECKOUTS_KEPT)
}

/** Lines of `localChanges` that a checkout could mix up with its own changes. */
export async function blockingChanges(directory: string, ...options: string[]) {
  const [changes, top] = await Promise.all([localChanges(directory, ...options), topLevel(directory)])
  const uncovered = uncoveredBy.get(top)
  return changes?.lines.filter((line) => !line.startsWith("?? ") || !uncovered?.has(pathOf(line)))
}

/**
 * Pathspecs that keep `nested` out of a `git stash push`: one of those with no commits yet makes git fail after it has
 * already removed the other changes.
 */
export const exclude = (nested: string[]) => nested.map((path) => `:(top,exclude,literal)${path}`)

/**
 * git refuses to stash while the index holds a file from `git add -N`. Until `release` marks them that way again, such
 * files below `prefix` are staged in full, so the stash holds even an ignored one, and the others are left untracked.
 */
export async function holdNewFiles(top: string, prefix = "") {
  const listed = await git(top, ["diff", "--no-ext-diff", "--no-renames", "--diff-filter=A", "--name-only", "-z"])
  const paths = listed.code === 0 ? listed.stdout.split("\0").filter(Boolean) : []
  const inside = paths.filter((path) => path.startsWith(prefix))
  const outside = paths.filter((path) => !path.startsWith(prefix))
  const write = async (args: string[], files: string[]) => {
    if (files.length > 0)
      await gitStdin(
        top,
        ["--literal-pathspecs", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"],
        files.join("\0") + "\0",
        180_000,
      )
  }
  await write(["add", "-f"], inside)
  await write(["rm", "--cached", "-f", "-q"], outside)
  return {
    /** `kept` is false once files below `prefix` are gone from the checkout. */
    release: async (kept: boolean) => {
      if (kept) await write(["reset", "-q", "-N"], inside)
      await write(["add", "-N", "-f"], outside)
    },
  }
}
