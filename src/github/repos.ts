import { currentName, lookUpNames, sameName } from "./repo-names"
import { run } from "./gh"

// "git@github.com:owner/repo.git", "https://github.com/owner/repo(.git)" and "ssh://git@github.com/owner/repo".
export const githubRepo = (url: string) => {
  // `github.com` must start the host, so look-alikes such as notgithub.com don't count.
  const match = /(?:^|[@/])github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())
  return match ? `${match[1]}/${match[2]}` : undefined
}

const repos = new Map<string, string | null>()
/** The local branch a PR is checked out to for review; a fork's branch gets its owner as a prefix. */
export const reviewBranchName = (head: string, forkOwner?: string) => (forkOwner ? `${forkOwner}/${head}` : head)

/** The folder's GitHub repo as `origin` spells it, which can be a name from before a rename. */
export const originOf = async (directory: string, fresh = false) => {
  if (!fresh && repos.has(directory)) return repos.get(directory) ?? undefined
  const output = await run("git", ["-C", directory, "remote", "get-url", "origin"])
  const repo = output.code === 0 ? githubRepo(output.stdout) : undefined
  repos.set(directory, repo ?? null)
  return repo
}
/** The folder's GitHub repo, by its current name once GitHub has said it was renamed. */
export const repoOf = async (directory: string, fresh = false) => {
  const origin = await originOf(directory, fresh)
  return origin && currentName(origin)
}

type Remote = { name: string; repo: string }
const remoteRepos = new Map<string, { at: number; remotes: Remote[] }>()
const REMOTES_FRESH_MS = 60_000
/**
 * The GitHub repo of each of the folder's remotes, `origin` first; read again after a minute, as remotes get added. A
 * renamed one is listed under its current name and then its old one, which links to its pull requests can still use.
 */
export const remotesOf = async (directory: string, fresh = false) =>
  (await configuredRemotes(directory, fresh)).flatMap((remote) => {
    const repo = currentName(remote.repo)
    return sameName(repo, remote.repo) ? [remote] : [{ ...remote, repo }, remote]
  })
const configuredRemotes = async (directory: string, fresh: boolean) => {
  const known = remoteRepos.get(directory)
  if (!fresh && known && Date.now() - known.at < REMOTES_FRESH_MS) return known.remotes
  const output = await run("git", ["-C", directory, "remote", "-v"])
  const remotes: Remote[] = []
  for (const line of output.code === 0 ? output.stdout.split("\n") : []) {
    const [name, url, kind] = line.split(/\s+/)
    if (kind !== "(fetch)" || !name || !url) continue
    const repo = githubRepo(url)
    if (repo && !remotes.some((item) => item.name === name)) remotes.push({ name, repo })
  }
  remotes.sort((a, b) => (a.name === "origin" ? -1 : b.name === "origin" ? 1 : 0))
  remoteRepos.set(directory, { at: Date.now(), remotes })
  return remotes
}

/** The folder's remote for `repo`, now or before a rename, `origin` first. Reads the remotes again, as they can change. */
export const remoteFor = async (directory: string, repo: string) => {
  const remotes = await configuredRemotes(directory, true)
  const find = () => remotes.find((remote) => sameName(currentName(remote.repo), currentName(repo)))
  if (remotes.length === 0 || find()) return find()
  await lookUpNames([repo, ...remotes.map((remote) => remote.repo)])
  return find()
}

/** Each folder's repo from `origin`, and those of all its remotes, after asking GitHub which have been renamed. */
export const checkoutRepos = async (directories: readonly string[]) => {
  // A single checkout lookup can authorize opening a PR thread's local file. Keep the remote cache for bulk clone
  // discovery.
  const fresh = directories.length === 1
  const configured = await Promise.all(
    directories.map(async (directory) => {
      const [origin, remotes] = await Promise.all([originOf(directory, true), configuredRemotes(directory, fresh)])
      return [...(origin ? [origin] : []), ...remotes.map((remote) => remote.repo)]
    }),
  )
  await lookUpNames(configured.flat())
  const current: Record<string, string> = {}
  const remotes: Record<string, string[]> = {}
  await Promise.all(
    directories.map(async (directory) => {
      const [repo, all] = await Promise.all([repoOf(directory), remotesOf(directory)])
      if (repo) current[directory] = repo
      if (all.length > 0) remotes[directory] = all.map((remote) => remote.repo)
    }),
  )
  return { repos: current, remotes }
}

export const folderRepos = async (directories: readonly string[]) => {
  const found = await Promise.all(directories.map(async (directory) => [directory, await originOf(directory)] as const))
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
