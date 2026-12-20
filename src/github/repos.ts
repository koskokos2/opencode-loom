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

export const repoOf = async (directory: string, fresh = false) => {
  if (!fresh && repos.has(directory)) return repos.get(directory) ?? undefined
  const output = await run("git", ["-C", directory, "remote", "get-url", "origin"])
  const repo = output.code === 0 ? githubRepo(output.stdout) : undefined
  repos.set(directory, repo ?? null)
  return repo
}

const remoteRepos = new Map<string, { at: number; remotes: { name: string; repo: string }[] }>()
const REMOTES_FRESH_MS = 60_000
/** The GitHub repo of each of the folder's remotes, `origin` first; read again after a minute, as remotes get added. */
export const remotesOf = async (directory: string, fresh = false) => {
  const known = remoteRepos.get(directory)
  if (!fresh && known && Date.now() - known.at < REMOTES_FRESH_MS) return known.remotes
  const output = await run("git", ["-C", directory, "remote", "-v"])
  const remotes: { name: string; repo: string }[] = []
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

export const folderRepos = async (directories: readonly string[]) => {
  const found = await Promise.all(directories.map(async (directory) => [directory, await repoOf(directory)] as const))
  const folders: Record<string, string[]> = {}
  for (const [directory, repo] of found) if (repo) folders[repo] = [...(folders[repo] ?? []), directory]
  return { folders, list: Object.keys(folders).sort() }
}
