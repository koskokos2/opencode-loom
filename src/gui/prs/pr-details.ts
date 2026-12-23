import type { Accessor } from "solid-js"
import { createSignal } from "solid-js"
import { type PrRef, prRefKey } from "../../changes-panel/pr-ref"
import { timed } from "../../pr-panel/older-lists"
import type { PrPreview } from "../../pr-panel/types"
import type { SchedulerStats } from "../../requests"
import { createShared, type Lane } from "../../requests"
import type { GitState } from "../../rpc/git-types"
import type { BranchPullRequest, PullRequestDetails } from "../../rpc/github-types"
import type { GuiStores, LoomClient } from "../plugin-context"

const PR_DETAILS_KEPT = 50

const PR_SOURCES_KEPT = 200

export type PrDetailsDeps = {
  gitDirectories: Accessor<string[]>
  gitRpc: () => LoomClient | undefined
  gitStates: Accessor<Partial<Record<string, GitState>>>
  requests: {
    schedule: <T>(lane: Lane, task: () => Promise<T>, options?: { signal?: AbortSignal; label?: string }) => Promise<T>
    wrap<T extends object>(target: T, lane: Lane): T
    stats: () => SchedulerStats
    dispose(): void
  }
  stores: GuiStores
}

export function createPrDetails(deps: PrDetailsDeps) {
  const { gitDirectories, gitRpc, gitStates, requests, stores } = deps

  // GitHub ignores case in repo names.
  const isPr = (a: PrRef, b: PrRef) => a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase()
  const prDetailsOf = (pr: PrRef): BranchPullRequest | undefined => {
    const item = stores.prDetails.value.list.find((entry) => isPr(entry, pr))
    return item ? { ...item, state: "open" } : undefined
  }
  // Records a PR's details; unchanged details leave the store alone. Commits and the node id missing from `next` are
  // kept from before until GitHub is read again.
  const savePrDetails = (next: PrPreview) => {
    const known = stores.prDetails.value.list.find((entry) => isPr(entry, next))
    const pr = {
      ...next,
      id: next.id ?? known?.id,
      headSha: next.headSha ?? known?.headSha,
      baseSha: next.baseSha ?? known?.baseSha,
    }
    if (
      known &&
      known.branch === pr.branch &&
      known.base === pr.base &&
      known.title === pr.title &&
      known.url === pr.url &&
      (known.headSha ?? "") === (pr.headSha ?? "") &&
      (known.baseSha ?? "") === (pr.baseSha ?? "") &&
      (known.id ?? "") === (pr.id ?? "")
    )
      return
    stores.prDetails.update((draft) => {
      const at = draft.list.findIndex((entry) => isPr(entry, pr))
      if (at !== -1) draft.list.splice(at, 1)
      const { repo, number, branch, base, title, url, id, headSha, baseSha } = pr
      draft.list.push({
        repo,
        number,
        branch,
        base,
        title,
        url,
        ...(id ? { id } : {}),
        ...(headSha ? { headSha } : {}),
        ...(baseSha ? { baseSha } : {}),
      })
      if (draft.list.length > PR_DETAILS_KEPT) draft.list.splice(0, draft.list.length - PR_DETAILS_KEPT)
      return undefined
    })
  }
  // Why a PR's details couldn't be read, by `owner/repo#number`, until a later read succeeds.
  const [prDetailsErrors, setPrDetailsErrors] = createSignal<Record<string, string>>({})
  // Reads of a PR under way, shared by everyone asking for it meanwhile.
  const prDetailsLoading = new Map<string, Promise<PullRequestDetails["pr"]>>()
  /** Reads the PR from GitHub into the details store; resolves to the details, or undefined when it couldn't. */
  // When each PR's details were last read, so a tab opened right after a read doesn't ask GitHub again.
  const prDetailsReadAt = new Map<string, number>()
  const PR_DETAILS_FRESH_MS = 15_000
  // One read of a PR from GitHub at a time, shared by its changes tab and its PR panel. `fresh` asks for a read
  // that starts after the call, as after an action on the PR.
  const pullRequestReads = createShared<PullRequestDetails>()
  const readPullRequest = (
    rpc: NonNullable<ReturnType<typeof gitRpc>>,
    pr: PrRef,
    options?: { fresh?: boolean; lane?: Lane },
  ) =>
    pullRequestReads.run(
      prRefKey(pr).toLowerCase(),
      () =>
        requests.schedule(
          options?.lane ?? "interactive",
          () => timed(() => rpc.githubPullRequest({ repo: pr.repo, number: pr.number })),
          { label: "githubPullRequest" },
        ),
      { fresh: options?.fresh },
    )
  const refreshPrDetails = (pr: PrRef, options?: { unlessFresh?: boolean }): Promise<PullRequestDetails["pr"]> => {
    const rpc = gitRpc()
    const key = prRefKey(pr).toLowerCase()
    if (!rpc) return Promise.resolve(undefined)
    const pending = prDetailsLoading.get(key)
    if (pending) return pending
    if (options?.unlessFresh && Date.now() - (prDetailsReadAt.get(key) ?? 0) < PR_DETAILS_FRESH_MS)
      return Promise.resolve(undefined)
    const read = readPrDetails(rpc, pr, key, !options?.unlessFresh).finally(() => prDetailsLoading.delete(key))
    prDetailsLoading.set(key, read)
    return read
  }
  const readPrDetails = async (rpc: NonNullable<ReturnType<typeof gitRpc>>, pr: PrRef, key: string, fresh: boolean) => {
    try {
      const result = await readPullRequest(rpc, pr, { fresh })
      const details = result.pr
      if (result.status !== "ok" || !details) throw new Error(result.message || result.status)
      savePrDetails({
        repo: details.repo,
        number: details.number,
        branch: details.branch,
        base: details.base,
        title: details.title,
        url: details.url,
        id: details.id,
        headSha: details.headSha,
        ...(details.baseSha ? { baseSha: details.baseSha } : {}),
      })
      setPrDetailsErrors(({ [key]: _, ...rest }) => rest)
      prDetailsReadAt.set(key, Date.now())
      return details
    } catch (cause) {
      setPrDetailsErrors((known) => ({ ...known, [key]: cause instanceof Error ? cause.message : String(cause) }))
      return undefined
    }
  }
  // The sidebar folders a PR's commits can be read from, best first: those with a remote on the PR's repo (`origin`,
  // or `upstream` in a fork's clone), on its branch first, then the session's own folder. Undefined when unknown.
  const prSources = async (sessionDirectory: string, pr: PrPreview) => {
    const rpc = gitRpc()
    if (!rpc) return undefined
    const candidates = [...new Set([sessionDirectory, ...gitDirectories()])]
    const result = (await rpc.githubFolderRepos({ directories: candidates }).catch(() => undefined)) as
      { repos: Record<string, string>; remotes?: Record<string, string[]> } | undefined
    if (!result) return undefined
    const repo = pr.repo.toLowerCase()
    const matching = candidates.filter((item) =>
      (result.remotes?.[item] ?? [result.repos[item] ?? ""]).some((each) => each.toLowerCase() === repo),
    )
    const onBranch = (item: string) => !!pr.branch && gitStates()[item]?.branch === pr.branch
    const rank = (item: string) => (onBranch(item) ? 0 : 2) + (item === sessionDirectory ? 0 : 1)
    return matching.sort((a, b) => rank(a) - rank(b))
  }
  // The folder each session's tab for a PR reads it from ("" for GitHub's diff), kept so the tab never moves to
  // another folder that suits it better later.
  const prSourceKey = (sessionID: string, pr: PrRef) => `${sessionID}\n${prRefKey(pr).toLowerCase()}`
  const savedPrSource = (key: string) =>
    stores.prChangesSources.value.list.find((entry) => entry.key === key)?.directory
  const savePrSource = (key: string, directory: string) =>
    stores.prChangesSources.update((draft) => {
      const at = draft.list.findIndex((entry) => entry.key === key)
      if (at !== -1) draft.list.splice(at, 1)
      draft.list.push({ key, directory })
      if (draft.list.length > PR_SOURCES_KEPT) draft.list.splice(0, draft.list.length - PR_SOURCES_KEPT)
      return undefined
    })
  return {
    isPr,
    prDetailsErrors,
    prDetailsOf,
    prSourceKey,
    prSources,
    readPullRequest,
    refreshPrDetails,
    savedPrSource,
    savePrDetails,
    savePrSource,
  }
}
