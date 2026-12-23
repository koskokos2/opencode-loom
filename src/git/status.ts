import { basename } from "node:path"
import { createGitStatusQueue } from "../git-status-queue"
import { githubRepo } from "../github/repos"
import type { GitBranch, GitCheck, GitState, GitWatcher } from "../rpc/git-types"
import { capture, NO_FSMONITOR, runGitRead } from "./run"

export const checkGitStatus = createGitStatusQueue<{ state?: GitState; check: GitCheck }>()

// The branch a linked worktree was made for. A local branch named after the worktree's folder wins: `worktree/alpha`
// or `repo-alpha` for `repo-alpha` beside `repo`. Otherwise the HEAD log, which starts without naming one, decides: the
// branch the oldest recorded switch left, or the checked-out branch when the worktree has never switched. Only an
// existing local branch counts, and a folder-named one only when no other worktree has it checked out.
const SWITCH = /^checkout: moving from (.+) to .+$/
export const worktreeHome = (
  reflog: string,
  current: string | undefined,
  branches: GitBranch[],
  folders: { top: string; main?: string },
) => {
  const local = (name: string | undefined) =>
    !!name && branches.some((branch) => !branch.remote && branch.name === name)
  const folder = basename(folders.top)
  const suffix = folders.main && folder.startsWith(`${folders.main}-`) ? folder.slice(folders.main.length + 1) : ""
  const named = [suffix && `worktree/${suffix}`, `worktree/${folder}`, folder].find((name) =>
    branches.some(
      (branch) => !branch.remote && branch.name === name && (!branch.worktree || basename(branch.worktree) === folder),
    ),
  )
  if (named) return named
  const switches = reflog
    .split("\n")
    .map((line) => SWITCH.exec(line)?.[1])
    .filter((name): name is string => !!name)
  if (switches.length === 0) return local(current) ? current : undefined
  // Oldest first; a worktree made detached left a commit, not a branch.
  return switches.reverse().find(local)
}

/** `head` is the latest commit of the PR open for `branch`. */
export type BaseHint = { directory: string; branch: string; base?: string; head?: string }
const baseCounts = new Map<string, { range: string; count: number }>()

export async function compareBase(state: GitState, hint: BaseHint | undefined, signal: AbortSignal) {
  if (!state.head || !state.branch) return state
  const prefix = "refs/remotes/origin/"
  const preferred = hint?.branch === state.branch ? hint.base : undefined
  const candidates = preferred ? [preferred] : ["HEAD", "main", "master"]
  const refs = await capture(
    state.directory,
    ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(symref)", ...candidates.map((name) => prefix + name)],
    signal,
  )
  const rows = refs?.split("\n").map((line) => line.split("\t"))
  for (const base of candidates) {
    const row = rows?.find(([ref]) => ref === prefix + base)
    if (!row) continue
    const name = base === "HEAD" ? row[2]?.slice(prefix.length) : base
    if (!name) return state
    // A branch that tracks the base itself, like main or a worktree branch made from origin/main, already shows
    // those commits as its pull count.
    if (state.upstream === `origin/${name}`) return state
    const range = `${state.head}..${row[1]}`
    const cached = baseCounts.get(state.directory)
    if (cached?.range === range) return { ...state, base: name, baseBehind: cached.count }
    const count = await capture(state.directory, ["rev-list", "--count", range, "--"], signal)
    if (count === undefined) return state
    const baseBehind = Number(count.trim())
    baseCounts.set(state.directory, { range, count: baseBehind })
    return { ...state, base: name, baseBehind }
  }
  return state
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const TRACKING_TTL_MS = 5 * 60_000
const trackedForks = new Map<string, { tracking?: string; checked: number }>()
const forkCounts = new Map<string, { range: string; ahead: number; behind: number }>()

// The fork branch, as `owner/repo:branch`, that a local branch follows by URL rather than through a named remote.
const forkTracking = async (directory: string, branch: string, signal: AbortSignal) => {
  const key = `${directory}\0${branch}`
  const cached = trackedForks.get(key)
  if (cached && Date.now() - cached.checked < TRACKING_TTL_MS) return cached.tracking
  const read = (name: string) => runGitRead(["-C", directory, "config", "--get", `branch.${branch}.${name}`], signal)
  const [remote, merge] = await Promise.all([read("remote"), read("merge")])
  if (signal.aborted) return undefined
  // git exits with 1 when a setting is missing. Anything else is no answer, so the last one stands.
  if ([remote, merge].some(({ code }) => code !== 0 && code !== 1)) return cached?.tracking
  const repo = githubRepo(remote.stdout)
  const ref = merge.stdout.trim()
  const head = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined
  const tracking = repo && head ? `${repo}:${head}` : undefined
  trackedForks.set(key, { checked: Date.now(), ...(tracking ? { tracking } : {}) })
  return tracking
}

const pushTargets = new Map<string, { pushes?: string; checked: number }>()
// An SSH host alias from the user's own config hides that a remote is on GitHub, but not which repository it is.
const aliasedRepo = (url: string) => {
  const [, host, repo] =
    /^(?:ssh:\/\/)?(?:[^@/\s]+@)?([^@:/\s]{2,})[:/]([^:/\s]+\/[^:/\s]+?)(?:\.git)?\/?$/.exec(url) ?? []
  return host && (!host.includes(".") || /github/i.test(host)) ? repo : undefined
}

// Read from the config, so it's kept for a while: status checks run often.
const pushTarget = async ({ directory, branch, upstream }: GitState, signal: AbortSignal) => {
  const key = [directory, branch, upstream].join("\0")
  const cached = pushTargets.get(key)
  if (cached && Date.now() - cached.checked < TRACKING_TTL_MS) return cached.pushes
  const format = "%(upstream:remotename)%00%(push:remotename)%00%(push:remoteref)%00%(push)"
  const output = await capture(directory, ["for-each-ref", `--format=${format}`, `refs/heads/${branch}`], signal)
  const [source, remote, ref, tracked] = (output ?? "").trimEnd().split("\0")
  if (!remote) return undefined
  const local = `refs/remotes/${remote}/`
  const target = ref.startsWith("refs/heads/")
    ? ref.slice("refs/heads/".length)
    : tracked.startsWith(local)
      ? tracked.slice(local.length)
      : // Git names no target when it pushes to another remote than it pulls from, where the branch keeps its name.
        !tracked && remote !== source
        ? branch
        : ""
  // `pushRemote` can be a URL instead of a remote's name.
  const named = target ? await runGitRead(["-C", directory, "remote", "get-url", "--push", remote], signal) : undefined
  if (signal.aborted) return undefined
  if (named && named.code !== 0 && !/no such remote/i.test(named.stderr)) return cached?.pushes
  const url = named ? (named.code === 0 ? named.stdout : remote).trim() : ""
  const known = githubRepo(url)
  const repo = known ?? aliasedRepo(url)
  const plain = known && remote === "origin" && upstream === `origin/${target}`
  const pushes = !target ? "" : repo && !plain ? `${repo}:${target}` : undefined
  pushTargets.set(key, { checked: Date.now(), ...(pushes === undefined ? {} : { pushes }) })
  return pushes
}

// git status can't compare a branch that tracks a URL (as `gh pr checkout` sets up for a fork), so it's counted against
// the PR's latest commit. That commit is only local once pulled or pushed; until then the counts stay unknown.
export async function compareFork(state: GitState, hint: BaseHint | undefined, signal: AbortSignal) {
  if (!state.head || !state.branch) return state
  if (state.upstream) {
    const pushes = await pushTarget(state, signal)
    return pushes === undefined ? state : { ...state, pushes }
  }
  const tracking = await forkTracking(state.directory, state.branch, signal)
  if (!tracking) return state
  const tracked = { ...state, tracking }
  const sha = hint?.branch === state.branch ? hint.head : undefined
  if (!sha || !SHA.test(sha)) return tracked
  const range = `${state.head}...${sha}`
  const cached = forkCounts.get(state.directory)
  if (cached?.range === range) return { ...tracked, ahead: cached.ahead, behind: cached.behind }
  const output = await capture(state.directory, ["rev-list", "--left-right", "--count", range, "--"], signal)
  const match = /^(\d+)\s+(\d+)$/.exec(output?.trim() ?? "")
  if (!match) return tracked
  const counts = { ahead: Number(match[1]), behind: Number(match[2]) }
  forkCounts.set(state.directory, { range, ...counts })
  return { ...tracked, ...counts }
}

const WATCHED_TTL_MS = 5 * 60_000
const watchedCache = new Map<string, { value: GitWatcher; checked: number }>()

export const readWatcher = async (directory: string, signal: AbortSignal, refresh: boolean): Promise<GitWatcher> => {
  const cached = watchedCache.get(directory)
  if (!refresh && cached && Date.now() - cached.checked < WATCHED_TTL_MS) return cached.value
  const [setting, status] = await Promise.all([
    runGitRead(
      ["-C", directory, "config", "--show-scope", "--null", "--type=bool-or-str", "--get", "core.fsmonitor"],
      signal,
      true,
    ),
    runGitRead(["-C", directory, "fsmonitor--daemon", "status"], signal, true),
  ])
  const [scope, configured] = setting.stdout.split("\0")
  let config: GitWatcher["config"] = "unavailable"
  if (setting.code === 0)
    config = configured === "true" ? "configured" : configured && configured !== "false" ? "hook" : "off"
  if (setting.code === 1 && !setting.stderr) config = "off"
  let daemon: GitWatcher["daemon"] = "unavailable"
  if (status.code === 0) daemon = "running"
  else if (status.code === 1 && status.stdout.startsWith("fsmonitor-daemon is not watching")) daemon = "stopped"
  else if (NO_FSMONITOR.test(status.stderr)) daemon = "unsupported"
  else if (/incompatible with fsmonitor/.test(status.stderr) && !status.stderr.includes("due to errors"))
    daemon = "incompatible"
  const value = { config, daemon, ...(scope && setting.code === 0 ? { scope } : {}) }
  if (!signal.aborted && config !== "unavailable" && daemon !== "unavailable") {
    watchedCache.set(directory, { value, checked: Date.now() })
  }
  return value
}

// Ahead/behind compare against the last fetched upstream; background fetches (gitFetch) keep that current.
export const parseStatus = (directory: string, output: string, watched: boolean): GitState => {
  let branch: string | undefined
  let head: string | undefined
  let ahead: number | undefined
  let behind: number | undefined
  let upstream: string | undefined
  let changes = 0
  let unstaged = 0
  // A file deleted from the index but still there comes as two records, like in the list of changes.
  const deleted = new Set<string>()
  // Only the branch headers need strings. Walk the NUL-delimited status
  // records in place so a large new tree doesn't allocate a list of paths.
  let next = 0
  while (next < output.length) {
    const offset = next
    const end = output.indexOf("\0", offset)
    if (end < 0) break
    const kind = output[offset]
    next = end + 1
    if (kind !== "#") {
      if (kind !== "1" && kind !== "2" && kind !== "?" && kind !== "u") continue
      if (kind === "1" && output.startsWith("D.", offset + 2))
        deleted.add(output.slice(offset, end).split(" ").slice(8).join(" "))
      if (kind !== "?" || deleted.size === 0 || !deleted.has(output.slice(offset + 2, end))) changes++
      // "1 XY …" and "2 XY …" carry the worktree status in Y.
      if (kind === "?" || kind === "u" || output[offset + 3] !== ".") unstaged++
      if (kind === "2") {
        // A rename or copy has a second path, even if it looks like a record.
        const originalEnd = output.indexOf("\0", next)
        if (originalEnd < 0) break
        next = originalEnd + 1
      }
      continue
    }
    const line = output.slice(offset, end)
    if (line.startsWith("# branch.oid ")) {
      const oid = line.slice("# branch.oid ".length)
      if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) head = oid
    } else if (line.startsWith("# branch.head ")) {
      const name = line.slice("# branch.head ".length)
      if (name !== "(detached)") branch = name
    } else if (line.startsWith("# branch.upstream ")) {
      upstream = line.slice("# branch.upstream ".length)
    } else if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+) -(\d+)/.exec(line)
      if (match) {
        ahead = Number(match[1])
        behind = Number(match[2])
      }
    }
  }
  return {
    directory,
    changes,
    unstaged,
    watched,
    ...(branch === undefined ? {} : { branch }),
    ...(head === undefined ? {} : { head }),
    ...(ahead === undefined ? {} : { ahead }),
    ...(behind === undefined ? {} : { behind }),
    ...(upstream === undefined ? {} : { upstream }),
  }
}
