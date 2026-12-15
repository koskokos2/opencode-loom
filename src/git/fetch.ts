import { execFile } from "node:child_process"
import { isAbsolute } from "node:path"
import { MAX_DIRECTORIES } from "../server/limits"
import { capture, GIT_ENV } from "./run"

// Background fetching follows VS Code's git.autofetch: each repository at most once per period (the caller's setting,
// at least MIN_FETCH_PERIOD_MS), one fetch at a time, failures ignored. Worktrees share remote-tracking branches, so they fetch once through their common git dir.
export const FETCH_PERIOD_MS = 180_000
export const MIN_FETCH_PERIOD_MS = 60_000
const FETCH_TIMEOUT_MS = 60_000
// Fetch failures that mean credentials, not the network; fetching that repo stops until a manual pull or push succeeds.
export const AUTH_FAILURE =
  /permission denied|authentication failed|could not read (username|password)|host key verification failed|terminal prompts disabled/i

const commonDirs = new Map<string, string>()
export const commonDir = async (directory: string) => {
  const cached = commonDirs.get(directory)
  if (cached) return cached
  const output = await capture(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  const value = output?.trim()
  if (value) commonDirs.set(directory, value)
  return value
}

export const lastFetch = new Map<string, number>()
export const fetching = new Set<string>()
export const fetchDisabled = new Set<string>()

// A plain fetch follows the checked-out branch's remote. A branch tracking a fork by URL would fetch only that branch,
// leaving origin stale for every worktree of the repo, so origin is named instead.
const fetchArgs = async (directory: string) => {
  const plain = ["fetch", "--quiet"]
  const branch = (await capture(directory, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim()
  const remote = branch && (await capture(directory, ["config", "--get", `branch.${branch}.remote`]))?.trim()
  if (!remote || remote === "." || (await capture(directory, ["config", "--get", `remote.${remote}.url`]))) return plain
  return (await capture(directory, ["config", "--get", "remote.origin.url"])) ? [...plain, "origin"] : plain
}

export const fetchRepo = async (directory: string) => {
  const args = await fetchArgs(directory)
  return new Promise<{ ok: boolean; output: string }>((resolve) => {
    execFile(
      "git",
      ["-C", directory, ...args],
      { timeout: FETCH_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: GIT_ENV, windowsHide: true },
      (error, stdout, stderr) => resolve({ ok: !error, output: `${stderr}${stdout}` }),
    )
  })
}

// Folders grouped by the repository they belong to; worktrees of one repo share its common git dir. Folders outside
// any repository are remembered for a while, so periodic callers don't start git for them on every call.
const NOT_A_REPO_TTL_MS = 5 * 60_000
const notRepos = new Map<string, number>()
export const foldersByRepo = async (directories: string[]) => {
  const repos = new Map<string, string[]>()
  const now = Date.now()
  for (const directory of directories.slice(0, MAX_DIRECTORIES)) {
    if (!isAbsolute(directory) || now - (notRepos.get(directory) ?? -Infinity) < NOT_A_REPO_TTL_MS) continue
    const repo = await commonDir(directory)
    if (!repo) {
      notRepos.set(directory, now)
      continue
    }
    notRepos.delete(directory)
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
