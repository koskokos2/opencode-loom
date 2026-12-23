import { readFile } from "node:fs/promises"
import { pullRefusal, rebaseRefusal } from "../git/ignored-files"
import { topLevel } from "../git/git-command"
import { capture } from "../git/run"
import type { GitResult } from "../rpc/git-types"
import type { Stream } from "./repo-operations"

const PULL = ["pull", "--progress"]
const FAST_FORWARD: Record<string, string> = { true: "--ff", false: "--no-ff", only: "--ff-only" }
const KNOWN_SETTINGS = /^pull\.(?:ff|rebase|twohead|octopus)$/

type Pull = { stopped: GitResult } | { fetched: string; current: boolean; finish: () => Promise<GitResult> }

/** The one commit the last fetch marked for merging into the checked-out branch. */
async function fetchedCommit(folder: string) {
  const path = await capture(folder, ["rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD"])
  const text = path && (await readFile(path.replace(/\n$/, ""), "utf8").catch(() => undefined))
  const marked = (text ?? "").split("\n").filter((line) => /^[0-9a-f]+\t\t/.test(line))
  return marked.length === 1 ? marked[0].split("\t")[0] : undefined
}

/**
 * Fetches what `git pull` would and checks it against ignored files, before anything in the folder changes. `finish`
 * then brings in those same commits, `current` when there are none. git's own pull would fetch again, so it only
 * finishes what a merge can't do exactly like it: a rebase, and settings Loom doesn't know.
 */
export async function preparePull(stream: Stream, folder: string, runID: string): Promise<Pull> {
  const read = async (...args: string[]) => (await capture(folder, args))?.trim()
  const passes = async (...args: string[]) => (await capture(folder, args)) !== undefined
  const git = (args: string[]) => stream(folder, runID, "git", args, { GIT_REFLOG_ACTION: PULL.join(" ") })
  const plain = { fetched: "", current: false, finish: () => stream(folder, runID, "git", PULL) }
  const branch = await read("branch", "--show-current")
  if (!branch || !(await read("config", "--get", `branch.${branch}.merge`))) return plain
  const fetched = await stream(folder, runID, "git", ["fetch", "--progress"])
  if (!fetched.ok) return { stopped: fetched }
  const again = { ...plain, fetched: fetched.output }
  const target = await fetchedCommit(folder)
  if (!target || !(await passes("rev-parse", "--verify", "--quiet", "HEAD"))) return again
  const setting = (key: string) => read("config", "--type=bool-or-str", "--get", key)
  const [ownRebase, sharedRebase, fastForward, submodules, names, current, behind, directory] = await Promise.all([
    setting(`branch.${branch}.rebase`),
    setting("pull.rebase"),
    setting("pull.ff"),
    setting("submodule.recurse"),
    read("config", "--name-only", "--get-regexp", "^pull\\."),
    passes("merge-base", "--is-ancestor", target, "HEAD"),
    passes("merge-base", "--is-ancestor", "HEAD", target),
    topLevel(folder),
  ])
  if (current) return { ...again, current, finish: () => git(["merge", "--ff-only", "FETCH_HEAD"]) }
  const mode = ownRebase ?? sharedRebase
  const rebase = !!mode && mode !== "false"
  // git reports whatever stops this check.
  const refused = await (rebase ? rebaseRefusal : pullRefusal)(directory, target).catch(() => undefined)
  if (refused) return { stopped: { ok: false, output: refused } }
  const known = (names ?? "").split("\n").every((name) => !name || KNOWN_SETTINGS.test(name))
  const flag = fastForward === undefined ? undefined : FAST_FORWARD[fastForward]
  const undecided = !behind && mode === undefined && fastForward === undefined
  if (!known || (submodules ?? "false") !== "false" || undecided || (fastForward !== undefined && !flag)) return again
  if (!rebase) return { ...again, finish: () => git(["merge", "--progress", ...(flag ? [flag] : []), "FETCH_HEAD"]) }
  return {
    ...again,
    finish: async () => {
      // git also only moves the branch when it has no commits of its own, but first refuses or stashes local changes.
      const clean = behind && (await read("status", "--porcelain", "--untracked-files=no")) === ""
      return clean ? git(["merge", "--progress", "--ff-only", "FETCH_HEAD"]) : plain.finish()
    },
  }
}
