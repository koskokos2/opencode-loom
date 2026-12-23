import { Schema } from "effect"
import { decode, decodeJson } from "../decode"
import type { GitResult } from "../rpc/git-types"
import { setTask } from "../task-list"
import { COMMIT_SHA, ghResult, REPO_NAME, run, writeResult } from "./gh"
import { UNCONFIRMED_POST } from "./unconfirmed"

const CommentBody = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        node: Schema.optional(Schema.NullOr(Schema.Struct({ __typename: Schema.NonEmptyString, body: Schema.String }))),
      }),
    ),
  ),
})
const Posted = Schema.Struct({ html_url: Schema.optional(Schema.String) })

const RESOLVE_MUTATION = `mutation($id: ID!) {
  resolveReviewThread(input: { threadId: $id }) { thread { isResolved } }
}`

const UNRESOLVE_MUTATION = `mutation($id: ID!) {
  unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } }
}`

export async function resolveReviewThread(threadId: string, resolved: boolean): Promise<GitResult> {
  if (!threadId) return { ok: false, output: "Missing thread id" }
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION}`,
    "-f",
    `id=${threadId}`,
  ])
  return writeResult(output, "Couldn't update review thread")
}

export async function replyReviewThread(
  repo: string,
  number: number,
  replyTo: number,
  body: string,
): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || !Number.isInteger(replyTo) || replyTo <= 0)
    return { ok: false, output: "Invalid pull request thread" }
  const trimmed = body.trim()
  if (!trimmed) return { ok: false, output: "Reply cannot be empty" }
  const output = await run("gh", [
    "api",
    `repos/${repo}/pulls/${number}/comments/${replyTo}/replies`,
    "-f",
    `body=${trimmed}`,
  ])
  return writeResult(output, "Couldn't post reply", UNCONFIRMED_POST)
}

const COMMENT_BODY_QUERY = `query($id: ID!) {
  node(id: $id) {
    __typename
    ... on IssueComment { body }
    ... on PullRequestReview { body }
    ... on PullRequestReviewComment { body }
    ... on PullRequest { body }
  }
}`

const UPDATE_COMMENT_MUTATIONS: Record<string, string> = {
  IssueComment: `mutation($id: ID!, $body: String!) {
  updateIssueComment(input: { id: $id, body: $body }) { issueComment { id } }
}`,
  PullRequestReview: `mutation($id: ID!, $body: String!) {
  updatePullRequestReview(input: { pullRequestReviewId: $id, body: $body }) { pullRequestReview { id } }
}`,
  PullRequestReviewComment: `mutation($id: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { pullRequestReviewComment { id } }
}`,
  PullRequest: `mutation($id: ID!, $body: String!) {
  updatePullRequest(input: { pullRequestId: $id, body: $body }) { pullRequest { id } }
}`,
}

/**
 * Checks or clears the `index`th task item in a comment, review summary, review thread comment or PR description.
 * `expected` is the body the user saw: if it changed on GitHub since, nothing is written, so a newer edit isn't
 * overwritten.
 */
const DELETE_COMMENT_MUTATIONS: Record<string, string> = {
  IssueComment: `mutation($id: ID!) {
  deleteIssueComment(input: { id: $id }) { clientMutationId }
}`,
  PullRequestReviewComment: `mutation($id: ID!) {
  deletePullRequestReviewComment(input: { id: $id }) { clientMutationId }
}`,
}

const sameBody = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n")

async function readComment(id: string): Promise<{ type: string; body: string } | GitResult> {
  const fetched = await run("gh", ["api", "graphql", "-f", `query=${COMMENT_BODY_QUERY}`, "-f", `id=${id}`])
  if (fetched.code !== 0) return ghResult(fetched, "Couldn't read the comment")
  const node = decodeJson(CommentBody, fetched.stdout)?.data?.node
  if (!node) return { ok: false, output: "Couldn't read the comment" }
  return { type: node.__typename, body: node.body }
}

export async function setCommentTask(input: {
  id: string
  index: number
  checked: boolean
  expected: string
}): Promise<GitResult> {
  const { id, index, checked, expected } = input
  if (!id || !Number.isInteger(index) || index < 0) return { ok: false, output: "Invalid checklist item" }
  const node = await readComment(id)
  if ("ok" in node) return node
  const mutation = UPDATE_COMMENT_MUTATIONS[node.type]
  if (!mutation) return { ok: false, output: "Couldn't read the comment" }
  if (!sameBody(node.body, expected))
    return { ok: false, output: "The comment changed on GitHub. Refresh and try again." }
  const body = setTask(node.body, index, checked)
  if (body === undefined) return { ok: false, output: "Couldn't find that checklist item" }
  if (body === node.body) return { ok: true, output: "" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${id}`, "-f", `body=${body}`])
  return writeResult(output, "Couldn't update the checklist")
}

/**
 * Replaces the text of a comment, review summary or review thread comment. `expected` is the body the user started
 * editing from: if it changed on GitHub since, nothing is written, so a newer edit isn't overwritten.
 */
export async function editComment(input: { id: string; body: string; expected: string }): Promise<GitResult> {
  const { id, expected } = input
  const body = input.body.trimEnd()
  if (!id) return { ok: false, output: "Missing comment id" }
  if (!body.trim()) return { ok: false, output: "Comment cannot be empty" }
  const node = await readComment(id)
  if ("ok" in node) return node
  const mutation = node.type === "PullRequest" ? undefined : UPDATE_COMMENT_MUTATIONS[node.type]
  if (!mutation) return { ok: false, output: "This comment can't be edited" }
  if (!sameBody(node.body, expected))
    return { ok: false, output: "The comment changed on GitHub. Refresh and try again." }
  if (sameBody(node.body, body)) return { ok: true, output: "" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${id}`, "-f", `body=${body}`])
  return writeResult(output, "Couldn't save the comment")
}

/** Deletes a conversation comment or review thread comment. Review summaries can't be deleted once submitted. */
export async function deleteComment(id: string): Promise<GitResult> {
  if (!id) return { ok: false, output: "Missing comment id" }
  const node = await readComment(id)
  if ("ok" in node) return node
  const mutation = DELETE_COMMENT_MUTATIONS[node.type]
  if (!mutation) return { ok: false, output: "This comment can't be deleted" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${id}`])
  return writeResult(output, "Couldn't delete the comment")
}

export async function commentPullRequest(repo: string, number: number, body: string): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  const trimmed = body.trim()
  if (!trimmed) return { ok: false, output: "Comment cannot be empty" }
  const output = await run("gh", ["api", `repos/${repo}/issues/${number}/comments`, "-f", `body=${trimmed}`])
  return writeResult(output, "Couldn't post comment", UNCONFIRMED_POST)
}

/**
 * Posts a single review comment on lines of a PR's diff at `commitId`. `line` is a new-file line on the RIGHT side or
 * an old-file line on the LEFT; `startLine` makes it a range. GitHub refuses lines outside its diff sections.
 */
export async function commentPullRequestLines(input: {
  repo: string
  number: number
  commitId: string
  path: string
  line: number
  side: "LEFT" | "RIGHT"
  startLine?: number
  startSide?: "LEFT" | "RIGHT"
  body: string
}): Promise<GitResult & { url?: string }> {
  const { repo, number, commitId, path, line, side, startLine, startSide } = input
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  if (!COMMIT_SHA.test(commitId) || !path || !Number.isInteger(line) || line <= 0)
    return { ok: false, output: "Invalid comment position" }
  const body = input.body.trim()
  if (!body) return { ok: false, output: "Comment cannot be empty" }
  const args = [
    "api",
    `repos/${repo}/pulls/${number}/comments`,
    "-f",
    `body=${body}`,
    "-f",
    `commit_id=${commitId}`,
    "-f",
    `path=${path}`,
    "-F",
    `line=${line}`,
    "-f",
    `side=${side}`,
  ]
  if (startLine !== undefined && Number.isInteger(startLine) && startLine > 0 && startLine !== line) {
    args.push("-F", `start_line=${startLine}`, "-f", `start_side=${startSide ?? side}`)
  }
  const output = await run("gh", args)
  if (output.code !== 0) return writeResult(output, "Couldn't post comment", UNCONFIRMED_POST)
  try {
    const url = decode(Posted, JSON.parse(output.stdout))?.html_url
    return { ok: true, output: "", ...(url ? { url } : {}) }
  } catch {
    return { ok: true, output: "" }
  }
}
