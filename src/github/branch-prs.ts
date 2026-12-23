import { Schema } from "effect"
import { decode, decodeJson } from "../decode"
import type { BranchPullRequest, BranchPullRequests } from "../rpc/github-types"
import { LOGGED_OUT, parseOutput, run } from "./gh"
import { currentName, noteName } from "./repo-names"
import { githubRepo, originOf } from "./repos"
import { addWaiting, settleMoreThreads, turnStamp } from "./thread-turns"

const nodesOf = <S extends Schema.Top>(item: S) =>
  Schema.optional(Schema.Struct({ nodes: Schema.optional(Schema.Array(item)) }))
const Author = Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.optional(Schema.String) })))
const BranchPrNode = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  updatedAt: Schema.String,
  baseRefName: Schema.String,
  id: Schema.optional(Schema.String),
  headRefOid: Schema.optional(Schema.String),
  baseRefOid: Schema.optional(Schema.String),
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String)),
  mergeStateStatus: Schema.optional(Schema.NullOr(Schema.String)),
  commits: nodesOf(
    Schema.Struct({
      commit: Schema.optional(
        Schema.Struct({
          statusCheckRollup: Schema.optional(Schema.NullOr(Schema.Struct({ state: Schema.optional(Schema.String) }))),
        }),
      ),
    }),
  ),
  reviewThreads: Schema.optional(
    Schema.Struct({
      totalCount: Schema.optional(Schema.Number),
      nodes: Schema.optional(Schema.Array(Schema.Struct({ isResolved: Schema.optional(Schema.Boolean) }))),
    }),
  ),
  latestOpinionatedReviews: nodesOf(Schema.Struct({ state: Schema.optional(Schema.String) })),
  comments: nodesOf(Schema.Struct({ author: Author, createdAt: Schema.optional(Schema.String) })),
  reviews: nodesOf(
    Schema.Struct({
      author: Author,
      state: Schema.optional(Schema.String),
      submittedAt: Schema.optional(Schema.NullOr(Schema.String)),
      body: Schema.optional(Schema.String),
    }),
  ),
  headRepositoryOwner: Author,
  isCrossRepository: Schema.optional(Schema.Boolean),
  viewerDidAuthor: Schema.optional(Schema.Boolean),
})
type BranchPrNode = typeof BranchPrNode.Type
// Each repository and branch is under its own alias, so blocks are read by alias and decoded one by one.
const Blocks = Schema.Record(Schema.String, Schema.Unknown)
const Response = Schema.Struct({ data: Schema.optional(Schema.NullOr(Blocks)) })
const Viewer = Schema.Struct({ login: Schema.String })
const DefaultBranch = Schema.Struct({
  defaultBranchRef: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
})
const Connection = Schema.Struct({ nodes: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))) })
const Failure = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Struct({ viewer: Schema.optional(Schema.Unknown) }))),
  errors: Schema.optional(
    Schema.Array(
      Schema.Struct({ type: Schema.optional(Schema.String), path: Schema.optional(Schema.Array(Schema.Unknown)) }),
    ),
  ),
})

// Enough to tell whether someone else commented since the PR panel last loaded; the panel counts exactly. Issue
// comments can't be empty, so only reviews need their body to skip the ones the panel doesn't show.
const BRANCH_PR_COMMENT_FIELDS =
  "comments(last: 5) { nodes { author { login } createdAt } } reviews(last: 5) { nodes { author { login } state submittedAt body } }"
const BRANCH_PR_FIELDS = `id number title url state isDraft viewerDidAuthor updatedAt baseRefName headRefOid baseRefOid reviewDecision mergeStateStatus commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } reviewThreads(first: 100) { totalCount nodes { isResolved } } latestOpinionatedReviews(first: 50) { nodes { state } } ${BRANCH_PR_COMMENT_FIELDS}`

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

// A tracked PR ref whose PR no longer resolves, or a repository that is gone or that the user's sign-in can't read (such
// as an organization that wants single sign-on), fails the whole query, though everything else still answered.
const onlyMissing = (stdout: string) => {
  const body = decodeJson(Failure, stdout)
  return (
    !!body?.data?.viewer &&
    !!body.errors?.length &&
    body.errors.every(({ type, path = [] }) => {
      const [repo, field] = path
      if ((type !== "NOT_FOUND" && type !== "FORBIDDEN") || typeof repo !== "string" || !/^r\d+$/.test(repo))
        return false
      return path.length === 1 || (path.length === 2 && typeof field === "string" && /^u\d+$/.test(field))
    })
  )
}

/**
 * Whether a PR from someone's fork is what this local branch holds, rather than one whose branch has the same name: the
 * branch is at the PR's latest commit, or ahead of it while it's open.
 */
const holds = async (directory: string, branch: string, node: BranchPrNode) => {
  const sha = node.headRefOid
  if (!sha) return false
  const ref = `refs/heads/${branch}`
  const head = await run("git", ["-C", directory, "rev-parse", "--verify", "--quiet", ref])
  if (head.stdout.trim() === sha) return true
  return (
    node.state === "OPEN" && (await run("git", ["-C", directory, "merge-base", "--is-ancestor", sha, ref])).code === 0
  )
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
  const checkedOut = folders.filter((item) => item.branch)
  const origins = await Promise.all(checkedOut.map((item) => originOf(item.directory)))
  for (const [i, item] of checkedOut.entries()) {
    const repo = origins[i]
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
        `${bAlias}: pullRequests(headRefName: ${JSON.stringify(branch)}, states: [OPEN, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }, first: 5) { nodes { ${BRANCH_PR_FIELDS} isCrossRepository } }`,
      )
      const source = await branchUpstream(directories[0], branch, owner)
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
    fields.push("nameWithOwner")
    blocks.push(
      `${alias}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields.join(" ")} }`,
    )
    meta.push({ alias, repo, branches: branchEntries })
  }
  if (blocks.length === 0) return { status: "ok", prs: {} }

  const query = `query { viewer { login } ${blocks.join(" ")} }`
  const output = await run("gh", ["api", "graphql", "-f", `query=${query}`])
  if (output.code === "ENOENT") return { status: "missing", prs: {} }
  if (output.code !== 0 && !onlyMissing(output.stdout)) {
    const message = `${output.stderr}\n${output.stdout}`.trim()
    const loggedOut = LOGGED_OUT.test(message)
    return { status: loggedOut ? "logged-out" : "error", prs: {} }
  }

  const parsed = parseOutput(Response, output.stdout)
  if (!parsed) return { status: "error", prs: {} }
  const data = parsed.data ?? {}
  const viewer = decode(Viewer, data.viewer)?.login ?? ""
  const prs: Record<string, BranchPullRequest> = {}
  const turns: { pr: BranchPullRequest; stamp: string; byOthers: boolean }[] = []
  const long: { pr: BranchPullRequest; updated: number }[] = []
  for (const entry of meta) {
    const repoData = decode(Blocks, data[entry.alias])
    if (!repoData) continue
    noteName(entry.repo, repoData)
    const defaultBranch = decode(DefaultBranch, repoData)?.defaultBranchRef?.name
    const usable = (list: readonly unknown[]) =>
      list
        .flatMap((node) => decode(BranchPrNode, node) ?? [])
        .filter((node) => node.state === "OPEN" || node.state === "MERGED")
    const nodesAt = (alias: string) => decode(Connection, repoData[alias])?.nodes ?? []
    for (const item of entry.branches) {
      if (defaultBranch && item.branch === defaultBranch) continue
      const named = usable(nodesAt(item.alias))
      const source = item.upstream?.source
      const upstreamAlias = item.upstream?.alias ?? ""
      const tracked = !source
        ? []
        : "pull" in source
          ? usable([repoData[upstreamAlias]])
          : usable(nodesAt(upstreamAlias)).filter((node) => sameOwner(node.headRepositoryOwner?.login, source.owner))
      // A fork's branch or a PR ref only comes from checking out someone else's PR, so it's the better answer.
      const nodes = tracked.length > 0 ? tracked : named
      nodes.sort((a, b) => {
        const rank = (node: BranchPrNode) => (node.state === "OPEN" ? 0 : 1)
        return rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      })
      const chosen = new Map<BranchPrNode, string[]>()
      for (const directory of item.directories) {
        for (const node of nodes) {
          const foreign = tracked.length === 0 && node.isCrossRepository && !node.viewerDidAuthor
          if (foreign && !(await holds(directory, item.branch, node))) continue
          chosen.set(node, [...(chosen.get(node) ?? []), directory])
          break
        }
      }
      for (const [best, directories] of chosen) {
        const commented = othersCommentedAt(best, viewer)
        const byOthers = best.viewerDidAuthor === false
        const unresolved = best.reviewThreads?.nodes?.filter((thread) => thread.isResolved === false).length
        const checks = best.commits?.nodes?.at(0)?.commit?.statusCheckRollup?.state
        const pr: BranchPullRequest = {
          repo: currentName(entry.repo),
          branch: item.branch,
          base: best.baseRefName,
          number: best.number,
          title: best.title,
          url: best.url,
          state: best.state === "MERGED" ? "merged" : best.isDraft ? "draft" : "open",
          ...(best.id ? { id: best.id } : {}),
          ...(best.headRefOid ? { headSha: best.headRefOid } : {}),
          ...(best.baseRefOid ? { baseSha: best.baseRefOid } : {}),
          ...(best.reviewDecision ? { review: best.reviewDecision } : {}),
          ...(best.mergeStateStatus ? { mergeState: best.mergeStateStatus } : {}),
          ...(checks ? { checks } : {}),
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
        const { totalCount = 0, nodes: read = [] } = best.reviewThreads ?? {}
        if (totalCount > read.length && pr.state === "open") {
          pr.moreThreads = true
          long.push({ pr, updated: Date.parse(best.updatedAt) })
        }
        for (const directory of directories) prs[directory] = pr
      }
    }
  }
  await addWaiting(turns)
  for (const { pr, updated } of long) settleMoreThreads(pr, viewer, updated)
  return { status: "ok", prs }
}
