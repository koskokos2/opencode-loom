import { commonDir } from "../git/fetch"
import { runGitRead } from "../git/run"
import { currentName, lookUpNames, sameName } from "./repo-names"

// "git@github.com:owner/repo.git", "https://github.com/owner/repo(.git)" and "ssh://git@github.com/owner/repo".
export const githubRepo = (url: string) => {
  // `github.com` must start the host, so look-alikes such as notgithub.com don't count.
  const match = /(?:^|[@/])github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())
  return match ? `${match[1]}/${match[2]}` : undefined
}

/** The local branch a PR is checked out to for review; a fork's branch gets its owner as a prefix. */
export const reviewBranchName = (head: string, forkOwner?: string) => (forkOwner ? `${forkOwner}/${head}` : head)

type Remote = { name: string; repo: string }
type Reading = { at: number; remotes: Remote[] }
const REMOTES_FRESH_MS = 60_000
/** For lists someone may have just asked to refresh. Two of them read the same folders at once. */
export const LISTED_FRESH_MS = 5_000
const byFolder = new Map<string, Reading>()
// Worktrees share their repository's remotes, so one of them is read for all.
const byRepository = new Map<string, Reading>()
const reading = new Map<string, Promise<Reading | undefined>>()

/** The folder's GitHub remotes, `origin` first, or undefined when git couldn't say. */
const readRemotes = async (directory: string): Promise<Reading | undefined> => {
  const at = Date.now()
  const output = await runGitRead(["-C", directory, "remote", "-v"])
  if (output.code !== 0) return /not a git repository/i.test(output.stderr) ? { at, remotes: [] } : undefined
  const remotes: Remote[] = []
  for (const line of output.stdout.split("\n")) {
    const [name, url, kind] = line.split(/\s+/)
    if (kind !== "(fetch)" || !name || !url) continue
    const repo = githubRepo(url)
    if (repo && !remotes.some((item) => item.name === name)) remotes.push({ name, repo })
  }
  remotes.sort((a, b) => (a.name === "origin" ? -1 : b.name === "origin" ? 1 : 0))
  return { at, remotes }
}
const readShared = async (directory: string, maxAge: number) => {
  const repository = (await commonDir(directory)) ?? directory
  const known = byRepository.get(repository)
  if (known && Date.now() - known.at < maxAge) return known
  let task = reading.get(repository)
  if (!task) {
    task = readRemotes(directory).finally(() => reading.delete(repository))
    reading.set(repository, task)
  }
  const found = await task
  if (found) byRepository.set(repository, found)
  return found
}
/** The remotes as their URLs spell them, read again once older than `maxAge`. A failed read gives the last answer, or
 * none when the remotes have to be current (0), and is tried again next time. */
const configuredRemotes = async (directory: string, maxAge = REMOTES_FRESH_MS) => {
  const known = byFolder.get(directory)
  if (known && Date.now() - known.at < maxAge) return known.remotes
  const found = await (maxAge > 0 ? readShared(directory, maxAge) : readRemotes(directory))
  const latest = byFolder.get(directory)
  if (!found) return maxAge > 0 && latest ? latest.remotes : []
  // A slow read can end after a later one.
  if (latest && latest.at > found.at) return latest.remotes
  byFolder.set(directory, found)
  return found.remotes
}
const originIn = (remotes: readonly Remote[]) => remotes.find((remote) => remote.name === "origin")?.repo

/** The folder's GitHub repo as `origin` spells it, which can be a name from before a rename. */
export const originOf = async (directory: string, maxAge?: number) =>
  originIn(await configuredRemotes(directory, maxAge))
/** The folder's GitHub repo, by its current name once GitHub has said it was renamed. */
export const repoOf = async (directory: string, fresh = false) => {
  const origin = await originOf(directory, fresh ? 0 : undefined)
  return origin && currentName(origin)
}

const withCurrentNames = (remotes: readonly Remote[]) =>
  remotes.flatMap((remote) => {
    const repo = currentName(remote.repo)
    return sameName(repo, remote.repo) ? [remote] : [{ ...remote, repo }, remote]
  })
/**
 * The GitHub repo of each of the folder's remotes, `origin` first; read again after a minute, as remotes get added. A
 * renamed one is listed under its current name and then its old one, which links to its pull requests can still use.
 */
export const remotesOf = async (directory: string, fresh = false) =>
  withCurrentNames(await configuredRemotes(directory, fresh ? 0 : undefined))

/** The folder's remote for `repo`, now or before a rename, `origin` first. Reads the remotes again, as they can change. */
export const remoteFor = async (directory: string, repo: string) => {
  const remotes = await configuredRemotes(directory, 0)
  const find = () => remotes.find((remote) => sameName(currentName(remote.repo), currentName(repo)))
  if (remotes.length === 0 || find()) return find()
  await lookUpNames([repo, ...remotes.map((remote) => remote.repo)])
  return find()
}

/** Each folder's repo from `origin`, and those of all its remotes, after asking GitHub which have been renamed. */
export const checkoutRepos = async (directories: readonly string[]) => {
  // A single checkout lookup can authorize opening a PR thread's local file.
  const maxAge = directories.length === 1 ? 0 : LISTED_FRESH_MS
  const configured = await Promise.all(
    directories.map(async (directory) => [directory, await configuredRemotes(directory, maxAge)] as const),
  )
  await lookUpNames(configured.flatMap(([, remotes]) => remotes.map((remote) => remote.repo)))
  const repos: Record<string, string> = {}
  const remotes: Record<string, string[]> = {}
  for (const [directory, found] of configured) {
    const origin = originIn(found)
    if (origin) repos[directory] = currentName(origin)
    if (found.length > 0) remotes[directory] = withCurrentNames(found).map((remote) => remote.repo)
  }
  return { repos, remotes }
}

/** The folders by the repo of their `origin`, read again once older than `maxAge`. */
export const folderRepos = async (directories: readonly string[], maxAge?: number) => {
  const found = await Promise.all(
    directories.map(async (directory) => [directory, await originOf(directory, maxAge)] as const),
  )
  const folders: Record<string, string[]> = {}
  const add = (repo: string, directory: string) => (folders[repo] = [...(folders[repo] ?? []), directory])
  const list = new Set<string>()
  // A renamed repo's folders are also under its old name, for links that still use it.
  for (const [directory, origin] of found) if (origin && currentName(origin) !== origin) add(origin, directory)
  for (const [directory, origin] of found) {
    if (!origin) continue
    add(currentName(origin), directory)
    list.add(currentName(origin))
  }
  return { folders, list: [...list].sort() }
}
/** `known`, or those folders' repos read again when a pull request found in them shows that one was renamed. */
export const foldersFor = async (
  directories: readonly string[],
  known: Awaited<ReturnType<typeof folderRepos>>,
  prs: readonly { repo: string }[],
) => {
  if (prs.every((pr) => known.list.some((repo) => sameName(repo, pr.repo)))) return known
  await lookUpNames(known.list)
  return folderRepos(directories)
}
