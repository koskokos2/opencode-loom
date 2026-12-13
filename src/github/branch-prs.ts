import type { BranchPullRequest, BranchPullRequests } from "../rpc/github-types"
import { LOGGED_OUT, parseOutput, run } from "./gh"
import { githubRepo, repoOf } from "./repos"
import { addWaiting, turnStamp } from "./thread-turns"

type BranchPrNode = {
  number: number
  title: string
  url: string
  state: "OPEN" | "MERGED" | "CLOSED"
  isDraft: boolean
  updatedAt: string
  baseRefName: string
  id?: string
  headRefOid?: string
  baseRefOid?: string
  reviewDecision?: string | null
  mergeStateStatus?: string | null
  commits?: { nodes?: { commit?: { statusCheckRollup?: { state?: string } | null } }[] }
  reviewThreads?: { nodes?: { isResolved?: boolean }[] }
  latestOpinionatedReviews?: { nodes?: { state?: string }[] }
  comments?: { nodes?: { author?: { login?: string } | null; createdAt?: string }[] }
  reviews?: {
    nodes?: { author?: { login?: string } | null; state?: string; submittedAt?: string | null; body?: string }[]
  }
  headRepositoryOwner?: { login?: string } | null
  viewerDidAuthor?: boolean
}

// Enough to tell whether someone else commented since the PR panel last loaded; the panel counts exactly. Issue
// comments can't be empty, so only reviews need their body to skip the ones the panel doesn't show.
const BRANCH_PR_COMMENT_FIELDS =
  "comments(last: 5) { nodes { author { login } createdAt } } reviews(last: 5) { nodes { author { login } state submittedAt body } }"
const BRANCH_PR_FIELDS = `id number title url state isDraft viewerDidAuthor updatedAt baseRefName headRefOid baseRefOid reviewDecision mergeStateStatus commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } reviewThreads(first: 100) { nodes { isResolved } } latestOpinionatedReviews(first: 50) { nodes { state } } ${BRANCH_PR_COMMENT_FIELDS}`

const sameOwner = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

/**
 * Where a local branch's PR lives on GitHub when its name alone can't find it: the PR ref or fork's branch it tracks
 * (`gh pr checkout` sets either up for a PR from a fork). Undefined for a branch without an upstream, tracking a local
 * branch, or tracking any of origin's branches: a branch started from another one tracks it, and its PR isn't this one's.
 */
type BranchUpstream = { pull: number } | { head: string; owner: string }
const branchUpstream = async (
  directory: string,
  branch: string,
  originOwner: string,
): Promise<BranchUpstream | undefined> => {
  const output = await run("git", ["-C", directory, "config", "--get-regexp", "^(branch|remote)\\."])
  if (output.code !== 0) return undefined
  const config = new Map<string, string>()
  for (const line of output.stdout.split("\n")) {
    const space = line.indexOf(" ")
    if (space > 0) config.set(line.slice(0, space), line.slice(space + 1).trim())
  }
  const merge = config.get(`branch.${branch}.merge`)
  if (!merge) return undefined
  const pull = /^refs\/pull\/(\d+)\/head$/.exec(merge)
  if (pull) return { pull: Number(pull[1]) }
  if (!merge.startsWith("refs/heads/")) return undefined
  const head = merge.slice("refs/heads/".length)
  const remote = config.get(`branch.${branch}.remote`)
  if (!remote) return undefined
  const owner = githubRepo(config.get(`remote.${remote}.url`) ?? remote)?.split("/")[0]
  if (!owner || sameOwner(owner, originOwner)) return undefined
  return { head, owner }
}

// A tracked PR ref whose PR no longer resolves fails the whole query, though every other field still answered.
const onlyMissingTrackedPrs = (stdout: string) => {
  try {
    const body = JSON.parse(stdout) as { data?: unknown; errors?: { type?: string; path?: unknown[] }[] }
    return (
      !!body.data &&
      !!body.errors?.length &&
      body.errors.every(
        (error) =>
          error.type === "NOT_FOUND" &&
          error.path?.length === 2 &&
          typeof error.path[1] === "string" &&
          /^u\d+$/.test(error.path[1]),
      )
    )
  } catch {
    return false
  }
}

const othersCommentedAt = (node: BranchPrNode, viewer: string) => {
  const others = (author?: { login?: string } | null) => !viewer || author?.login !== viewer
  const times = [
    ...(node.comments?.nodes ?? []).filter((comment) => others(comment.author)).map((comment) => comment.createdAt),
    ...(node.reviews?.nodes ?? [])
      .filter((review) => others(review.author) && review.state !== "PENDING" && !!review.body?.trim())
      .map((review) => review.submittedAt),
  ]
    .map((time) => (time ? Date.parse(time) : NaN))
    .filter((time) => !Number.isNaN(time))
  return times.length > 0 ? Math.max(...times) : undefined
}

/**
 * Open, draft or merged pull requests matching each folder's checked-out branch, batched into one GraphQL call.
 * Default branches and closed PRs are ignored; an open PR takes precedence over an older merged PR on the same branch.
 */
export async function branchPullRequests(
  folders: readonly { directory: string; branch: string }[],
): Promise<BranchPullRequests> {
  const byRepo = new Map<string, Map<string, string[]>>()
  for (const item of folders) {
    if (!item.branch) continue
    const repo = await repoOf(item.directory)
    if (!repo) continue
    let branches = byRepo.get(repo)
    if (!branches) {
      branches = new Map()
      byRepo.set(repo, branches)
    }
    const dirs = branches.get(item.branch)
    if (dirs) dirs.push(item.directory)
    else branches.set(item.branch, [item.directory])
  }
  if (byRepo.size === 0) return { status: "ok", prs: {} }

  const repoEntries = [...byRepo.entries()]
  const blocks: string[] = []
  const meta: {
    alias: string
    repo: string
    branches: {
      alias: string
      branch: string
      directories: string[]
      upstream?: { alias: string; source: BranchUpstream }
    }[]
  }[] = []

  for (let i = 0; i < repoEntries.length; i++) {
    const [repo, branchMap] = repoEntries[i]
    const [owner, name] = repo.split("/")
    if (!owner || !name) continue
    const alias = `r${i}`
    const branchEntries: (typeof meta)[number]["branches"] = []
    const fields: string[] = ["defaultBranchRef { name }"]
    let j = 0
    for (const [branch, directories] of branchMap) {
      const index = j++
      const bAlias = `b${index}`
      fields.push(
        `${bAlias}: pullRequests(headRefName: ${JSON.stringify(branch)}, states: [OPEN, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }, first: 5) { nodes { ${BRANCH_PR_FIELDS} } }`,
      )
      const source = await branchUpstream(directories[0]!, branch, owner)
      const upstream = source ? { alias: `u${index}`, source } : undefined
      if (upstream) {
        fields.push(
          "pull" in upstream.source
            ? `${upstream.alias}: pullRequest(number: ${upstream.source.pull}) { ${BRANCH_PR_FIELDS} }`
            : `${upstream.alias}: pullRequests(headRefName: ${JSON.stringify(upstream.source.head)}, states: [OPEN, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }, first: 10) { nodes { ${BRANCH_PR_FIELDS} headRepositoryOwner { login } } }`,
        )
      }
      branchEntries.push({ alias: bAlias, branch, directories, ...(upstream ? { upstream } : {}) })
    }
    blocks.push(
      `${alias}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields.join(" ")} }`,
    )
    meta.push({ alias, repo, branches: branchEntries })
  }
  if (blocks.length === 0) return { status: "ok", prs: {} }

  const query = `query { viewer { login } ${blocks.join(" ")} }`
  const output = await run("gh", ["api", "graphql", "-f", `query=${query}`])
  if (output.code === "ENOENT") return { status: "missing", prs: {} }
  if (output.code !== 0 && !onlyMissingTrackedPrs(output.stdout)) {
    const message = `${output.stderr}\n${output.stdout}`.trim()
    const loggedOut = LOGGED_OUT.test(message)
    return { status: loggedOut ? "logged-out" : "error", prs: {} }
  }

  const parsed = parseOutput<{ data?: Record<string, Record<string, any> | null> }>(output.stdout)
  if (!parsed) return { status: "error", prs: {} }
  const data = parsed.data ?? {}
  const viewer = (data.viewer?.login as string | undefined) ?? ""
  const prs: Record<string, BranchPullRequest> = {}
  const turns: { pr: BranchPullRequest; stamp: string; byOthers: boolean }[] = []
  for (const entry of meta) {
    const repoData = data[entry.alias]
    if (!repoData) continue
    const defaultBranch = repoData.defaultBranchRef?.name as string | undefined
    const usable = (list: readonly (Partial<BranchPrNode> | null | undefined)[]) =>
      list.filter(
        (node): node is BranchPrNode =>
          typeof node?.number === "number" && (node.state === "OPEN" || node.state === "MERGED"),
      )
    for (const item of entry.branches) {
      if (defaultBranch && item.branch === defaultBranch) continue
      const named = usable((repoData[item.alias]?.nodes ?? []) as Partial<BranchPrNode>[])
      const source = item.upstream?.source
      const upstreamData = item.upstream ? repoData[item.upstream.alias] : undefined
      const tracked = !source
        ? []
        : "pull" in source
          ? usable([upstreamData as Partial<BranchPrNode> | null])
          : usable((upstreamData?.nodes ?? []) as Partial<BranchPrNode>[]).filter((node) =>
              sameOwner(node.headRepositoryOwner?.login, source.owner),
            )
      // A fork's branch or a PR ref only comes from checking out someone else's PR, so it's the better answer.
      const nodes = tracked.length > 0 ? tracked : named
      if (nodes.length === 0) continue
      nodes.sort((a, b) => {
        const rank = (node: BranchPrNode) => (node.state === "OPEN" ? 0 : 1)
        return rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      })
      const best = nodes[0]
      const commented = othersCommentedAt(best, viewer)
      const byOthers = best.viewerDidAuthor === false
      const unresolved = best.reviewThreads?.nodes?.filter((thread) => thread.isResolved === false).length
      const pr: BranchPullRequest = {
        repo: entry.repo,
        branch: item.branch,
        base: best.baseRefName ?? "",
        number: best.number,
        title: best.title,
        url: best.url,
        state: best.state === "MERGED" ? "merged" : best.isDraft ? "draft" : "open",
        ...(best.id ? { id: best.id } : {}),
        ...(best.headRefOid ? { headSha: best.headRefOid } : {}),
        ...(best.baseRefOid ? { baseSha: best.baseRefOid } : {}),
        ...(best.reviewDecision ? { review: best.reviewDecision } : {}),
        ...(best.mergeStateStatus ? { mergeState: best.mergeStateStatus } : {}),
        ...(best.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state
          ? { checks: best.commits.nodes[0].commit.statusCheckRollup.state }
          : {}),
        ...(unresolved === 0 ? { waiting: 0 } : {}),
        ...(best.latestOpinionatedReviews?.nodes
          ? {
              approvals: best.latestOpinionatedReviews.nodes.filter((review) => review.state === "APPROVED").length,
            }
          : {}),
        ...(commented ? { othersCommentedAt: commented } : {}),
        ...(byOthers ? { byOthers: true } : {}),
      }
      if (unresolved && pr.state === "open")
        turns.push({ pr, stamp: turnStamp(viewer, Date.parse(best.updatedAt), unresolved), byOthers })
      for (const directory of item.directories) prs[directory] = pr
    }
  }
  await addWaiting(turns)
  return { status: "ok", prs }
}
