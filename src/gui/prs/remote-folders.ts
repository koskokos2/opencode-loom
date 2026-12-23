import type { Accessor } from "solid-js"
import { createSignal } from "solid-js"
import type { LoomClient } from "../plugin-context"

const FRESH_MS = 60_000
const RETRY_MS = 5_000

/** The folders under `repo`, however its name is spelled: GitHub ignores case, and a clone's URL keeps what was typed. */
export const foldersIn = (folders: Record<string, string[]> | undefined, repo: string) => {
  const name = repo.toLowerCase()
  const found = Object.entries(folders ?? {}).flatMap(([key, value]) => (key.toLowerCase() === name ? value : []))
  return found.length > 0 ? [...new Set(found)] : undefined
}

/** Folders by the repos of all their remotes, read when a link's repo isn't among those known. */
export function createRemoteFolders(deps: {
  gitDirectories: Accessor<string[]>
  gitRpc: () => LoomClient | undefined
}) {
  const [remoteFolders, setRemoteFolders] = createSignal<Record<string, string[]>>()
  const origins = new Map<string, string>()
  let last: { key: string; at: number; failed?: boolean } | undefined
  // Remotes get added and a read can fail, so asking again later reads them again.
  const loadRemoteFolders = async () => {
    const rpc = deps.gitRpc()
    const directories = deps.gitDirectories()
    const key = directories.join("\n")
    if (!rpc || (last?.key === key && Date.now() - last.at < (last.failed ? RETRY_MS : FRESH_MS))) return
    const mine: typeof last = { key, at: Date.now() }
    last = mine
    try {
      const { repos, remotes } = (await rpc.githubFolderRepos({ directories })) as {
        repos: Record<string, string>
        remotes?: Record<string, string[]>
      }
      if (last !== mine) return
      const folders: Record<string, string[]> = {}
      origins.clear()
      for (const directory of directories) {
        if (repos[directory]) origins.set(directory, repos[directory])
        for (const repo of new Set([repos[directory], ...(remotes?.[directory] ?? [])]))
          if (repo) (folders[repo] ??= []).push(directory)
      }
      setRemoteFolders(folders)
    } catch {
      if (last !== mine) return
      mine.failed = true
      // The list's folders still answer for a link once it has loaded.
      setRemoteFolders((known) => known ?? {})
    }
  }
  return { loadRemoteFolders, originOf: (directory: string) => origins.get(directory), remoteFolders }
}
