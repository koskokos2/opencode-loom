import { execFile } from "node:child_process"
import { realpath, stat } from "node:fs/promises"
import { dirname, isAbsolute, join } from "node:path"
import { MAX_DIRECTORIES } from "../server/limits"
import { keepFetchHead } from "./fetch-head"
import { retryRefClash } from "./ref-clash"
import { capture, GIT_ENV, runGitRead } from "./run"

// Background fetching follows VS Code's git.autofetch: each repository at most once per period (the caller's setting,
// at least MIN_FETCH_PERIOD_MS), one fetch at a time, failures ignored. Worktrees share remote-tracking branches, so they fetch once through their common git dir.
export const FETCH_PERIOD_MS = 180_000
export const MIN_FETCH_PERIOD_MS = 60_000
const FETCH_TIMEOUT_MS = 60_000
// Fetch failures that mean credentials, not the network; fetching from that remote stops until a manual pull or push succeeds.
export const AUTH_FAILURE =
  /permission denied|authentication failed|could not read (username|password)|host key verification failed|terminal prompts disabled/i

// Identifies the `.git` a folder belongs to, which changes after a `git init` or when a worktree is recreated.
const nearestGit = async (directory: string) => {
  for (let folder = await realpath(directory).catch(() => directory); ; folder = dirname(folder)) {
    const info = await stat(join(folder, ".git")).catch(() => undefined)
    if (info) return [folder, info.ino, info.isFile() ? info.mtimeMs : ""].join("\0")
    if (dirname(folder) === folder) return
  }
}

const commonDirs = new Map<string, { git: string; value: string }>()
/** `failed` when git couldn't say, rather than that the folder is in no repository. */
const readCommonDir = async (directory: string): Promise<{ value?: string; failed?: boolean }> => {
  const git = await nearestGit(directory)
  const cached = commonDirs.get(directory)
  if (git && cached?.git === git) return { value: cached.value }
  const output = await runGitRead(["-C", directory, "rev-parse", "--path-format=absolute", "--git-common-dir"])
  const value = output.code === 0 ? output.stdout.trim() : ""
  if (git && value) commonDirs.set(directory, { git, value })
  else commonDirs.delete(directory)
  return value ? { value } : { failed: !/not a git repository/i.test(output.stderr) }
}
export const commonDir = async (directory: string) => (await readCommonDir(directory)).value

// Kept on globalThis because a plugin reload evaluates this module again, and forgetting the times would fetch every
// repository after each reload.
declare global {
  var opencodeLoomLastFetch: Map<string, number> | undefined
}
export const lastFetch = (globalThis.opencodeLoomLastFetch ??= new Map<string, number>())
export const fetching = new Set<string>()
/** Remotes whose credentials failed, by repository. */
const fetchDisabled = new Map<string, Set<string>>()

const lines = (text: string | undefined) => (text ?? "").split("\n").filter(Boolean)

/**
 * The remotes the folders of one repository count commits against: origin, which has the base branches, or the only
 * remote there is, and whichever others their branches track. A branch can also track a local branch, or a fork by URL;
 * neither is a remote to fetch.
 */
const remotesFor = async (folders: string[]) => {
  const [names, tracked] = await Promise.all([
    capture(folders[0], ["remote"]),
    capture(folders[0], ["config", "--get-regexp", "^branch\\..*\\.remote$"]),
  ])
  const remotes = new Set(lines(names))
  const remoteOf = new Map(
    lines(tracked).map((line) => {
      const at = line.lastIndexOf(".remote ")
      return [line.slice("branch.".length, at), line.slice(at + ".remote ".length)] as const
    }),
  )
  const wanted = new Set(remotes.size === 1 ? remotes : ["origin"])
  if (remotes.size > 1)
    for (const folder of folders) {
      const branch = (await capture(folder, ["branch", "--show-current"]))?.trim()
      const remote = branch && remoteOf.get(branch)
      if (remote) wanted.add(remote)
    }
  return [...wanted].filter((name) => remotes.has(name))
}

/** Fetches what the folders of `repo` need. `ok` when any of it arrived. */
export const fetchRepo = async (repo: string, folders: string[]) => {
  const [remotes, keep] = await Promise.all([remotesFor(folders), keepFetchHead(folders[0])])
  const fetched = { ok: false, output: "" }
  for (const remote of remotes) {
    if (fetchDisabled.get(repo)?.has(remote)) continue
    const task = () =>
      new Promise<{ ok: boolean; output: string }>((resolve) => {
        execFile(
          "git",
          ["-C", folders[0], "fetch", "--quiet", ...keep, "--", remote],
          { timeout: FETCH_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: GIT_ENV, windowsHide: true },
          (error, stdout, stderr) => resolve({ ok: !error, output: `${stderr}${stdout}` }),
        )
      })
    const result = await retryRefClash(task, ({ ok }) => !ok)
    if (!result.ok && AUTH_FAILURE.test(result.output))
      fetchDisabled.set(repo, new Set(fetchDisabled.get(repo)).add(remote))
    fetched.ok ||= result.ok
    fetched.output += result.output
  }
  return fetched
}

// Folders grouped by the repository they belong to; worktrees of one repo share its common git dir. Folders outside
// any repository are remembered for a while, so periodic callers don't start git for them on every call. One git
// couldn't answer for is only left out until the next round, as each try can take until the timeout.
const NOT_A_REPO_TTL_MS = 5 * 60_000
const FAILED_TTL_MS = 20_000
/** When to ask about a folder again. */
const skippedUntil = new Map<string, number>()
export const foldersByRepo = async (directories: string[]) => {
  const repos = new Map<string, string[]>()
  const now = Date.now()
  for (const directory of directories.slice(0, MAX_DIRECTORIES)) {
    if (!isAbsolute(directory) || now < (skippedUntil.get(directory) ?? 0)) continue
    const { value: repo, failed } = await readCommonDir(directory)
    if (!repo) {
      skippedUntil.set(directory, Date.now() + (failed ? FAILED_TTL_MS : NOT_A_REPO_TTL_MS))
      continue
    }
    skippedUntil.delete(directory)
    repos.set(repo, [...(repos.get(repo) ?? []), directory])
  }
  return repos
}

// A manual pull or push that worked proves the credentials, so background fetching may try again; a pull also
// just fetched, so the next background fetch waits a full period.
export const resumeFetching = async (directory: string, fetched: boolean) => {
  const repo = await commonDir(directory)
  if (!repo) return
  fetchDisabled.delete(repo)
  if (fetched) lastFetch.set(repo, Date.now())
}
