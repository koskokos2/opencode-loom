import { readFile } from "node:fs/promises"
import { gitStdin, topLevel } from "../git/git-command"
import { pullRefusal, rebaseRefusal } from "../git/ignored-files"
import { capture } from "../git/run"
import type { GitResult } from "../rpc/git-types"
import type { Stream } from "./repo-operations"

const PULL = ["pull", "--progress"]
const FAST_FORWARD: Record<string, string> = { true: "--ff", false: "--no-ff", only: "--ff-only" }
const REBASE: Partial<Record<string, string[]>> = { true: [], merges: ["--rebase-merges"], m: ["--rebase-merges"] }
const KNOWN_SETTINGS = /^pull\.(?:ff|rebase|twohead|octopus)$/

type Pull = { stopped: GitResult } | { fetched: string; current: boolean; finish: () => Promise<GitResult> }

const reader =
  (folder: string) =>
  async (...args: string[]) =>
    (await capture(folder, args))?.trim()

/** How FETCH_HEAD names `ref`. */
const nameOf = (ref: string) => {
  const known = /^refs\/(heads|tags|remotes)\/(.+)$/.exec(ref)
  if (!known) return ref.startsWith("refs/") ? `'${ref}'` : `branch '${ref}'`
  const [, kind, name] = known
  return `${{ heads: "branch", tags: "tag", remotes: "remote-tracking branch" }[kind]} '${name}'`
}
/** A remote's address as FETCH_HEAD has it, without a user name, `.git` and closing slashes. */
const plainUrl = (url: string) =>
  url
    .replace(/^([\w+.-]+:\/\/)?[^/@]*@/, "$1")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")

/**
 * The commit the last fetch marked for merging, with its line in FETCH_HEAD. Any other fetch in the folder overwrites
 * that file, so it only counts when it's the upstream's commit, or `ref` of `remote`.
 */
async function fetchedCommit(folder: string, remote: string, ref: string) {
  const read = reader(folder)
  const path = await capture(folder, ["rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD"])
  const text = path && (await readFile(path.replace(/\n$/, ""), "utf8").catch(() => undefined))
  const marked = (text ?? "").split("\n").filter((line) => /^[0-9a-f]+\t\t/.test(line))
  if (marked.length !== 1) return undefined
  const [sha, , source] = marked[0].split("\t")
  const [upstream, url] = await Promise.all([
    read("rev-parse", "--verify", "--quiet", "@{upstream}"),
    read("ls-remote", "--get-url", remote),
  ])
  const name = `${nameOf(ref)} of `
  const same = source.startsWith(name) && plainUrl(source.slice(name.length)) === plainUrl(url ?? "")
  return sha === upstream || same ? { sha, line: marked[0] } : undefined
}

/** Where a rebasing pull starts replaying: after commits the upstream had when they were pulled and has since dropped. */
async function replayFrom(folder: string, target: string) {
  const read = reader(folder)
  const upstream = await read("rev-parse", "--symbolic-full-name", "@{upstream}")
  const fork = upstream && (await read("merge-base", "--fork-point", upstream, "HEAD"))
  if (!fork) return target
  return fork === (await read("merge-base", "--octopus", "HEAD", target, fork)) ? target : fork
}

/**
 * Fetches what `git pull` would and checks it against ignored files, before anything in the folder changes. `finish`
 * then brings in the very commit that was checked, `current` when there's nothing new, whatever else is fetched
 * meanwhile. git's own pull would fetch again, so it only finishes what Loom can't do exactly like it.
 */
export async function preparePull(stream: Stream, folder: string, runID: string): Promise<Pull> {
  const read = reader(folder)
  const passes = async (...args: string[]) => (await capture(folder, args)) !== undefined
  const git = (args: string[]) => stream(folder, runID, "git", args, { GIT_REFLOG_ACTION: PULL.join(" ") })
  const plain = { fetched: "", current: false, finish: () => stream(folder, runID, "git", PULL) }
  const branch = await read("branch", "--show-current")
  const ref = branch && (await read("config", "--get-all", `branch.${branch}.merge`))
  if (!ref || ref.includes("\n")) return plain
  const remote = (await read("config", "--get", `branch.${branch}.remote`)) ?? "origin"
  // Only git's own pull may fetch into the checked-out branch. What it will bring is fetched for the check alone.
  const mirrored = /:refs\/heads\//.test((await read("config", "--get-all", `remote.${remote}.fetch`)) ?? "")
  const fetchArgs = ["fetch", "--progress", ...(mirrored ? ["--refmap=", remote, ref] : [])]
  let output = ""
  const fetch = async () => {
    const result = await stream(folder, runID, "git", fetchArgs)
    output += result.output
    return result.ok ? { commit: await fetchedCommit(folder, remote, ref) } : undefined
  }
  let fetched = await fetch()
  // Another fetch can have replaced what this one wrote.
  if (fetched && !fetched.commit) fetched = await fetch()
  if (!fetched) return { stopped: { ok: false, output } }
  const again = { ...plain, fetched: output }
  if (!fetched.commit || !(await passes("rev-parse", "--verify", "--quiet", "HEAD"))) return again
  const { sha: target, line } = fetched.commit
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
  if (current) return mirrored ? again : { ...again, current, finish: () => git(["merge", "--ff-only", target]) }
  const mode = ownRebase ?? sharedRebase
  const rebase = !!mode && mode !== "false"
  // git reports whatever stops this check.
  const refused = await (rebase ? rebaseRefusal : pullRefusal)(directory, target).catch(() => undefined)
  if (refused) return { stopped: { ok: false, output: refused } }
  const known = (names ?? "").split("\n").every((name) => !name || KNOWN_SETTINGS.test(name))
  const flag = fastForward === undefined ? undefined : FAST_FORWARD[fastForward]
  const undecided = !behind && mode === undefined && fastForward === undefined
  if (mirrored || !known || (submodules ?? "false") !== "false" || undecided) return again
  if (fastForward !== undefined && !flag) return again
  if (!rebase) {
    // Merging a bare commit, git would name that commit instead of the branch.
    const options = (await read("config", "--get", `branch.${branch}.mergeOptions`)) ?? ""
    const log = options.match(/--(?:no-)?log(?:=\d+)?(?!\S)/g) ?? []
    const message = await gitStdin(folder, ["fmt-merge-msg", ...log], `${line}\n`)
    if (message.code !== 0 || !message.stdout) return again
    // Moving the branch forward makes no commit, and git would note in the reflog that it ignored the message.
    const forced = flag ?? (await setting("merge.ff"))
    const moves = behind && forced !== "--no-ff" && forced !== "false" && !options.includes("--no-ff")
    const named = moves ? [] : ["--no-log", "-m", message.stdout.trimEnd()]
    const args = ["merge", "--progress", ...(flag ? [flag] : []), ...named, target]
    return { ...again, finish: () => git(args) }
  }
  const replay = REBASE[mode]
  if (!replay) return again
  return {
    ...again,
    finish: async () => {
      // git refuses here too: pull.ff=only wins over rebasing.
      if (!behind && flag === "--ff-only") return git(["merge", flag, target])
      if (!behind) return git(["rebase", ...replay, "--onto", target, await replayFrom(folder, target)])
      // git only moves the branch when it has no commits of its own, but first refuses or stashes local changes.
      const clean = (await read("status", "--porcelain", "--untracked-files=no")) === ""
      const stash = clean || (await read("config", "--type=bool", "--get", "rebase.autoStash")) === "true"
      if (stash) return git(["merge", "--progress", "--ff-only", ...(clean ? [] : ["--autostash"]), target])
      return git(["rebase", ...replay, "--onto", target, target])
    },
  }
}
