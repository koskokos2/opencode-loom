import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import { decodeJson } from "../decode"
import { STALE_REVIEW } from "../review-revision"
import type { GitResult } from "../rpc/git-types"
import type { PendingMerge } from "../rpc/github-types"
import { COMMIT_SHA, ghResult, REPO_NAME, run, unanswered, writeResult } from "./gh"
import { encodePath, isBranchName } from "./ref-name"
import { unconfirmed } from "./unconfirmed"

const ContentsFile = Schema.Struct({
  type: Schema.optional(Schema.String),
  encoding: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  sha: Schema.optional(Schema.String),
})

const BOM = "\uFEFF"

const READY_MUTATION = `mutation($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}`

const UPDATE_BRANCH_MUTATION = `mutation($id: ID!, $sha: GitObjectID!, $method: PullRequestBranchUpdateMethod!) {
  updatePullRequestBranch(input: { pullRequestId: $id, expectedHeadOid: $sha, updateMethod: $method }) { pullRequest { id } }
}`

export async function markPullRequestReady(prId: string): Promise<GitResult> {
  if (!prId) return { ok: false, output: "Missing pull request id" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${READY_MUTATION}`, "-f", `id=${prId}`])
  return writeResult(output, "Couldn't mark pull request ready for review")
}

/**
 * Commits a review suggestion on GitHub, as **Commit suggestion** does: lines `startLine`–`endLine` of the file on the
 * PR's branch become `replacement`. Nothing is written unless those lines still read `original`, the code the
 * suggestion was made on, so a suggestion never lands on code that has moved or changed.
 */
export async function commitSuggestion(input: {
  repo: string
  branch: string
  path: string
  startLine: number
  endLine: number
  original: string[]
  replacement: string[]
  message: string
}): Promise<GitResult> {
  const { repo, branch, path, startLine, endLine, original, replacement, message } = input
  if (
    !REPO_NAME.test(repo) ||
    !isBranchName(branch) ||
    !path ||
    path.split("/").some((part) => !part || part === "." || part === "..") ||
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    original.length !== endLine - startLine + 1 ||
    !message.trim()
  )
    return { ok: false, output: "Invalid suggestion" }
  const encoded = encodePath(path)
  const fetched = await run("gh", ["api", `repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(branch)}`])
  if (fetched.code !== 0) return ghResult(fetched, "Couldn't read the file on GitHub")
  const file = decodeJson(ContentsFile, fetched.stdout)
  if (file?.type !== "file" || file.encoding !== "base64" || typeof file.content !== "string" || !file.sha)
    return { ok: false, output: "GitHub didn't return the file's text, so the suggestion can't be committed there" }
  const bytes = Buffer.from(file.content, "base64")
  const decoded = bytes.toString("utf8")
  // Decoding turns bytes that aren't UTF-8 into replacement characters, which would then be committed.
  if (!Buffer.from(decoded, "utf8").equals(bytes))
    return {
      ok: false,
      output: "This file isn't UTF-8, so committing the suggestion here would damage it. Make the change locally.",
    }
  const bom = decoded.startsWith(BOM) ? BOM : ""
  const text = decoded.slice(bom.length)
  // GitHub's diff can show the mark as part of line 1.
  const withoutBom = (from: string[]) =>
    startLine === 1 && from[0]?.startsWith(BOM) ? [from[0].slice(BOM.length), ...from.slice(1)] : from
  const expected = withoutBom(original)
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(eol)
  const current = lines.slice(startLine - 1, endLine)
  if (current.length !== original.length || current.some((line, index) => line !== expected[index]))
    return { ok: false, output: "The code changed since the suggestion was made, so it can't be committed as is" }
  const next = bom + [...lines.slice(0, startLine - 1), ...withoutBom(replacement), ...lines.slice(endLine)].join(eol)
  const directory = await mkdtemp(join(tmpdir(), "loom-suggestion-"))
  const content = join(directory, "content")
  try {
    await writeFile(content, Buffer.from(next, "utf8").toString("base64"))
    // GitHub redirects a renamed repository. `gh` can't resend a body from `--input` there, but it can resend fields.
    const output = await run("gh", [
      "api",
      "-X",
      "PUT",
      `repos/${repo}/contents/${encoded}`,
      "-f",
      `message=${message}`,
      "-F",
      `content=@${content}`,
      "-f",
      `sha=${file.sha}`,
      "-f",
      `branch=${branch}`,
    ])
    return writeResult(output, "Couldn't commit the suggestion")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** Brings the head branch up to date with its base on GitHub. GitHub refuses if the PR head moved past `sha`. */
export async function updatePullRequestBranch(input: {
  prId: string
  sha: string
  method: "merge" | "rebase"
}): Promise<GitResult> {
  const { prId, sha, method } = input
  if (!prId || !COMMIT_SHA.test(sha) || !["merge", "rebase"].includes(method))
    return { ok: false, output: "Invalid update request" }
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${UPDATE_BRANCH_MUTATION}`,
    "-f",
    `id=${prId}`,
    "-f",
    `sha=${sha}`,
    "-f",
    `method=${method.toUpperCase()}`,
  ])
  return writeResult(output, "Couldn't update branch")
}

const ACTIONS_ID = (id: unknown): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0

/**
 * Re-runs GitHub Actions work: one `job`, or each of `runs` (only their failed and cancelled jobs when `failed`).
 * GitHub refuses runs that are still in progress, or too old. When it starts only some, the answer is ok and names the
 * `refused` ones.
 */
export async function rerunChecks(input: {
  repo: string
  runs?: number[]
  job?: number
  failed?: boolean
}): Promise<GitResult & { refused?: number[] }> {
  const { repo, runs = [], job, failed } = input
  const valid =
    REPO_NAME.test(repo) &&
    (job === undefined ? runs.length > 0 && runs.every(ACTIONS_ID) : ACTIONS_ID(job) && runs.length === 0)
  if (!valid) return { ok: false, output: "Invalid re-run request" }
  if (job !== undefined)
    return writeResult(await run("gh", ["run", "rerun", "--job", String(job), "--repo", repo]), "Couldn't re-run job")
  const results = await Promise.all(
    [...new Set(runs)].map(async (id) => {
      const output = await run("gh", ["run", "rerun", String(id), ...(failed ? ["--failed"] : []), "--repo", repo])
      return { id, ...writeResult(output, "Couldn't re-run workflow") }
    }),
  )
  const refused = results.filter((result) => !result.ok)
  const errors = refused
    .map((result) => result.output)
    // One run that may have started makes the whole request's outcome unknown.
    .sort((a, b) => Number(unconfirmed(b)) - Number(unconfirmed(a)))
  if (errors.length === 0) return { ok: true, output: "" }
  const started = results.length - refused.length
  if (started === 0 || unconfirmed(errors[0])) return { ok: false, output: errors.join("\n") }
  return {
    ok: true,
    output: `Re-run started for ${started} of ${results.length} workflow runs. GitHub refused the rest:\n${errors.join("\n")}`,
    refused: refused.map((result) => result.id),
  }
}

/** Closes or reopens the pull request; `comment` is posted first. Closing leaves the head branch in place. */
export async function setPullRequestState(
  repo: string,
  number: number,
  state: "closed" | "open",
  comment?: string,
): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  const trimmed = comment?.trim()
  const output = await run("gh", [
    "pr",
    state === "closed" ? "close" : "reopen",
    String(number),
    "--repo",
    repo,
    ...(trimmed ? [`--comment=${trimmed}`] : []),
  ])
  return writeResult(output, state === "closed" ? "Couldn't close pull request" : "Couldn't reopen pull request")
}

const reviewTarget = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      pullRequest: Schema.Struct({
        headRefOid: Schema.String,
        reviews: Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              viewerDidAuthor: Schema.Boolean,
              databaseId: Schema.Number,
              commit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
            }),
          ),
        }),
      }),
    }),
  }),
})

async function submitReview(repo: string, number: number, sha: string, body?: string): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  if (!COMMIT_SHA.test(sha)) return { ok: false, output: "Invalid review revision" }
  const [owner, name] = repo.split("/")
  const checked = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=query {repository(owner:"${owner}",name:"${name}") {pullRequest(number:${number}) {headRefOid reviews(first:100,states:[PENDING]) {nodes {viewerDidAuthor databaseId commit {oid}}}}}}`,
  ])
  if (checked.code !== 0) return ghResult(checked, "Couldn't check the pull request revision")
  const pr = decodeJson(reviewTarget, checked.stdout)?.data.repository.pullRequest
  if (!pr) return { ok: false, output: "Couldn't check the pull request revision" }
  if (pr.headRefOid !== sha) return { ok: false, output: STALE_REVIEW }
  const pending = pr.reviews.nodes.find((review) => review.viewerDidAuthor)
  if (pending && pending.commit?.oid !== sha)
    return { ok: false, output: "Your pending review is on a different revision. Finish it on GitHub." }
  // A push can race the preflight. Pin the write itself, or submit only the existing review bound to that revision.
  const endpoint = `repos/${repo}/pulls/${number}/reviews`
  const output = await run("gh", [
    "api",
    "-X",
    "POST",
    pending ? `${endpoint}/${pending.databaseId}/events` : endpoint,
    ...(pending ? [] : ["-f", `commit_id=${sha}`]),
    "-f",
    `event=${body ? "REQUEST_CHANGES" : "APPROVE"}`,
    ...(body ? ["-f", `body=${body}`] : []),
  ])
  return writeResult(output, body ? "Couldn't request changes" : "Couldn't approve pull request")
}

export const approvePullRequest = (repo: string, number: number, sha: string) => submitReview(repo, number, sha)

type MergeResult = GitResult & { pending?: PendingMerge }
type MergeInput = {
  repo: string
  number: number
  sha: string
  method: "merge" | "squash" | "rebase"
  title?: string
  branch?: string
  deleteBranch?: boolean
}
const confirmation = Schema.Struct({ merged: Schema.Boolean })
const awaitingMerge = (output: string): MergeResult => ({ ok: true, pending: "pending", output })
const UNANSWERED_MERGE = "GitHub didn't confirm the merge. Refresh in a moment to see the result."
/**
 * Merges the pull request through the REST API. `sha` is the head commit the user saw: GitHub refuses the merge if
 * the PR moved since, so nothing unreviewed gets merged. A server error from that endpoint is retried through
 * `gh pr merge` with the same guard. `deleteBranch` then deletes the head branch on GitHub
 * (callers only offer it for branches in the same repo); local branches are never touched.
 */
export async function mergePullRequest(input: MergeInput): Promise<MergeResult> {
  const result = await startMerge(input)
  if (!result.pending || !input.deleteBranch) return result
  return { ...result, output: `${result.output} The branch wasn't deleted, since the merge isn't finished yet.` }
}

async function startMerge(input: MergeInput): Promise<MergeResult> {
  const { repo, number, sha, method } = input
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  if (!COMMIT_SHA.test(sha) || !["merge", "squash", "rebase"].includes(method))
    return { ok: false, output: "Invalid merge request" }
  const args = [
    "api",
    "-X",
    "PUT",
    `repos/${repo}/pulls/${number}/merge`,
    "-f",
    `merge_method=${method}`,
    "-f",
    `sha=${sha}`,
  ]
  const commit: string[] = []
  if (method !== "rebase" && input.title?.trim()) commit.push("-f", `commit_title=${input.title.trim()}`)
  const merged = await run("gh", [...args, ...commit])
  if (merged.code === 0) {
    const confirmed = decodeJson(confirmation, merged.stdout)
    if (!confirmed) return awaitingMerge("Awaiting confirmation from GitHub.")
    if (!confirmed.merged) return { ok: false, output: "GitHub did not merge the pull request." }
  }
  if (merged.code !== 0) {
    const text = `${merged.stderr}\n${merged.stdout}`
    const serverError = !merged.stopped && GITHUB_SERVER_ERROR.test(text)
    if (!serverError && unanswered(merged)) return awaitingMerge(UNANSWERED_MERGE)
    if (!serverError && !/asynchronous merge endpoint/i.test(text))
      return ghResult(merged, "Couldn't merge pull request")
    const result = serverError
      ? await mergeAfterServerError(repo, number, sha, method, input.title, text)
      : await mergeAsync(repo, number, sha, method, commit)
    if (result) return result
  }
  return { ok: true, output: input.deleteBranch ? await deleteBranch(repo, input.branch ?? "") : "" }
}

/** Deletes a merged PR's branch on GitHub. Returns why it's still there, or nothing. */
async function deleteBranch(repo: string, branch: string): Promise<string> {
  const kept = (reason: string) => `Merged, but the branch wasn't deleted: ${reason}`
  if (!isBranchName(branch)) return kept("Invalid branch name")
  const deleted = await run("gh", ["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${encodePath(branch)}`])
  // Something else (such as the repo's own auto-delete) already removed it, which is the outcome asked for.
  if (deleted.code === 0 || /Reference does not exist/i.test(`${deleted.stderr}\n${deleted.stdout}`)) return ""
  if (unanswered(deleted)) return "Merged, but GitHub didn't confirm deleting the branch."
  return kept(deleted.stderr.trim() || deleted.stdout.trim())
}

// `gh api` reports a 5xx reply with no body only as a JSON parse error.
const GITHUB_SERVER_ERROR = /HTTP 5\d\d\b|unexpected end of JSON input/i

const PullRequestState = Schema.Struct({
  state: Schema.optional(Schema.String),
  headRefOid: Schema.String,
  isInMergeQueue: Schema.optional(Schema.Boolean),
  autoMergeRequest: Schema.optional(Schema.NullOr(Schema.Unknown)),
})

const pullRequestState = async (repo: string, number: number) => {
  const [owner, name] = repo.split("/")
  const read = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=query {repository(owner:"${owner}",name:"${name}") {pullRequest(number:${number}) {state headRefOid isInMergeQueue autoMergeRequest {enabledAt}}}}`,
  ])
  const response = Schema.Struct({
    data: Schema.Struct({ repository: Schema.Struct({ pullRequest: PullRequestState }) }),
  })
  return read.code === 0 ? decodeJson(response, read.stdout)?.data.repository.pullRequest : undefined
}

/**
 * Retries a merge that the REST endpoint failed with a server error through `gh pr merge`, which uses GraphQL and keeps
 * the head-commit guard. A 5xx can still hide a merge that landed, so the PR's state decides the outcome either way.
 * Returns undefined once the PR is merged; otherwise the result, and callers must not delete the head branch then,
 * since a merge GitHub only queued would be closed by it.
 */
async function mergeAfterServerError(
  repo: string,
  number: number,
  sha: string,
  method: string,
  title: string | undefined,
  restOutput: string,
): Promise<MergeResult | undefined> {
  const subject = method !== "rebase" && title?.trim() ? [`--subject=${title.trim()}`] : []
  const retried = await run("gh", [
    "pr",
    "merge",
    String(number),
    "--repo",
    repo,
    `--${method}`,
    "--match-head-commit",
    sha,
    ...subject,
  ])
  const after = await pullRequestState(repo, number)
  if (after && after.headRefOid !== sha)
    return { ok: false, output: "The pull request revision changed. Review it again." }
  if (after?.state === "MERGED") return undefined
  if (after?.state === "CLOSED") return { ok: false, output: "The pull request was closed without merging." }
  if (after?.isInMergeQueue) return { ok: true, pending: "queued", output: "Added to the merge queue." }
  // On a branch with a merge queue, `gh pr merge` turns on auto-merge or queues the PR instead of merging it.
  if (retried.code === 0 || after?.autoMergeRequest)
    return {
      ok: true,
      pending: after?.autoMergeRequest ? "auto" : "pending",
      output: after?.autoMergeRequest
        ? "Auto-merge is on: GitHub merges the pull request once its requirements are met."
        : "GitHub accepted the merge but hasn't finished it. Refresh in a moment to see the result.",
    }
  if (!after || unanswered(retried)) return awaitingMerge(UNANSWERED_MERGE)
  const rest = /unexpected end of JSON input/i.test(restOutput)
    ? "GitHub's merge API returned a server error with no details"
    : `GitHub's merge API failed: ${restOutput.trim()}`
  const detail = `${retried.stderr}\n${retried.stdout}`.trim() || "no details"
  return { ok: false, output: `${rest}. Retrying with gh pr merge also failed: ${detail}` }
}

const ASYNC_MERGE_POLL_MS = 1_000
const ASYNC_MERGE_WAIT_MS = 45_000

const AsyncMerge = Schema.Struct({
  status: Schema.optional(Schema.String),
  details: Schema.optional(
    Schema.Struct({ message: Schema.optional(Schema.String), uuid: Schema.optional(Schema.String) }),
  ),
})
type AsyncMerge = typeof AsyncMerge.Type

const parseAsyncMerge = (stdout: string): AsyncMerge | undefined => decodeJson(AsyncMerge, stdout)

/**
 * Merges through the asynchronous endpoint, which GitHub requires for stacked PRs, and waits for the background merge
 * to finish. Returns undefined once the PR is merged; any other outcome is returned as the final result, so callers
 * must not delete the head branch then: deleting it before the merge lands would close the PR instead.
 */
async function mergeAsync(
  repo: string,
  number: number,
  sha: string,
  method: string,
  commit: string[],
): Promise<MergeResult | undefined> {
  const started = await run("gh", [
    "api",
    "-X",
    "PUT",
    `repos/${repo}/pulls/${number}/merge-async`,
    "-f",
    `merge_method=${method}`,
    "-f",
    `sha=${sha}`,
    "-f",
    "merge_action=direct_merge",
    ...commit,
  ])
  let state = parseAsyncMerge(started.stdout)
  // A 409 means a merge for this PR is already pending; follow that one instead.
  if (started.code !== 0 && !state?.details?.uuid)
    return unanswered(started) ? awaitingMerge(UNANSWERED_MERGE) : ghResult(started, "Couldn't merge pull request")
  const uuid = state?.details?.uuid
  const deadline = Date.now() + ASYNC_MERGE_WAIT_MS
  while (state?.status === "pending") {
    if (!uuid || Date.now() > deadline)
      return awaitingMerge("GitHub is still merging in the background. Refresh in a moment to see the result.")
    await new Promise((resolve) => setTimeout(resolve, ASYNC_MERGE_POLL_MS))
    const polled = await run("gh", ["api", `repos/${repo}/pulls/${number}/merge-async/${uuid}`])
    if (polled.code !== 0) return awaitingMerge(ghResult(polled, "Couldn't check the merge result").output)
    state = parseAsyncMerge(polled.stdout)
  }
  if (state?.status === "merged") return undefined
  if (state?.status === "enqueued") return { ok: true, pending: "queued", output: "Added to the merge queue." }
  if (!state?.status) return awaitingMerge("Awaiting confirmation from GitHub.")
  return { ok: false, output: state.details?.message || "Couldn't merge pull request" }
}

/** Submits a "changes requested" review as the `gh` user; GitHub requires the summary `body`. */
export async function requestChanges(repo: string, number: number, body: string, sha: string): Promise<GitResult> {
  const trimmed = body.trim()
  if (!trimmed) return { ok: false, output: "Say what needs to change" }
  return submitReview(repo, number, sha, trimmed)
}
