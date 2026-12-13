import type { ReviewPrItem, ReviewPrSearch } from "../rpc/github-types"
import { LOGGED_OUT, type Output, parseOutput, run, UNEXPECTED_OUTPUT } from "./gh"
import { repoOf } from "./repos"

const REVIEW_PR_FIELDS = `id number title url isDraft state updatedAt headRefName baseRefName isCrossRepository
  author { login } repository { nameWithOwner } headRepositoryOwner { login }`
const REVIEW_SEARCH_QUERY = `query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) { nodes { ... on PullRequest { ${REVIEW_PR_FIELDS} } } }
}`
const REVIEW_NUMBER_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${REVIEW_PR_FIELDS} } }
}`
const MAX_REVIEW_RESULTS = 30
const PR_URL = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i

type ReviewPrNode = {
  id: string
  number: number
  title: string
  url: string
  isDraft: boolean
  state: "OPEN" | "MERGED" | "CLOSED"
  updatedAt: string
  headRefName: string
  baseRefName: string
  isCrossRepository: boolean
  author: { login: string } | null
  repository: { nameWithOwner: string }
  headRepositoryOwner: { login: string } | null
}

const toReviewItem = (node: ReviewPrNode): ReviewPrItem => ({
  repo: node.repository.nameWithOwner,
  number: node.number,
  title: node.title,
  url: node.url,
  branch: node.headRefName,
  base: node.baseRefName,
  author: node.author?.login ?? "",
  draft: node.isDraft,
  state: node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : "open",
  fork: node.isCrossRepository,
  updated: Date.parse(node.updatedAt),
  ...(node.id ? { id: node.id } : {}),
})

const ghFailure = (output: Output): ReviewPrSearch => {
  if (output.code === "ENOENT") return { status: "missing", items: [] }
  const message = `${output.stderr}\n${output.stdout}`.trim()
  const loggedOut = LOGGED_OUT.test(message)
  return { status: loggedOut ? "logged-out" : "error", message, items: [] }
}

/**
 * Pull requests in the GitHub repo behind `directory` for Review PR. An empty query lists recently updated open PRs
 * that aren't drafts; a number (`123`, `#123`) or a PR URL looks that PR up directly, in any state; other text searches
 * the same PRs.
 */
export async function searchReviewPullRequests(directory: string, query: string): Promise<ReviewPrSearch> {
  const repo = await repoOf(directory)
  if (!repo) return { status: "no-repo", items: [] }
  const text = query.trim()
  const url = PR_URL.exec(text)
  if (url && `${url[1]}/${url[2]}`.toLowerCase() !== repo.toLowerCase()) {
    return { status: "mismatch", repo, message: `${url[1]}/${url[2]}`, items: [] }
  }
  const number = url ? Number(url[3]) : /^#?(\d+)$/.test(text) ? Number(text.replace("#", "")) : undefined
  if (number !== undefined) {
    const [owner, name] = repo.split("/")
    const output = await run("gh", [
      "api",
      "graphql",
      "-f",
      `query=${REVIEW_NUMBER_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ])
    // A number that isn't a PR comes back as a GraphQL error; it simply matches nothing.
    if (output.code !== 0 && !/Could not resolve to a PullRequest/i.test(`${output.stderr}${output.stdout}`)) {
      return { ...ghFailure(output), repo }
    }
    const parsed = parseOutput<{ data?: { repository?: { pullRequest?: ReviewPrNode | null } } }>(output.stdout || "{}")
    if (!parsed) return { status: "error", message: UNEXPECTED_OUTPUT, repo, items: [] }
    const node = parsed.data?.repository?.pullRequest
    return { status: "ok", repo, items: node ? [toReviewItem(node)] : [] }
  }
  // Drafts aren't ready for review, so they're left out unless the text asks for them with its own `draft:`.
  const drafts = /(^|\s)-?draft:/i.test(text) ? undefined : "draft:false"
  const search = ["is:pr", "is:open", drafts, `repo:${repo}`, "sort:updated-desc", text].filter(Boolean).join(" ")
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${REVIEW_SEARCH_QUERY}`,
    "-f",
    `q=${search}`,
    "-F",
    `n=${MAX_REVIEW_RESULTS}`,
  ])
  if (output.code !== 0) return { ...ghFailure(output), repo }
  const nodes = parseOutput<{ data?: { search?: { nodes?: Partial<ReviewPrNode>[] } } }>(output.stdout)?.data?.search
    ?.nodes
  if (!nodes) return { status: "error", message: UNEXPECTED_OUTPUT, repo, items: [] }
  return {
    status: "ok",
    repo,
    // Search qualifiers in the text (`repo:`, `org:`) could widen the search past this repo.
    items: nodes
      .filter((node): node is ReviewPrNode => typeof node.number === "number")
      .map(toReviewItem)
      .filter((item) => item.repo.toLowerCase() === repo.toLowerCase()),
  }
}

/** The head and base branches of one PR, for checking it out to review. */
export async function reviewPullRequest(repo: string, number: number) {
  const [owner, name] = repo.split("/")
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${REVIEW_NUMBER_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `number=${number}`,
  ])
  if (output.code !== 0) {
    const failure = ghFailure(output)
    const fallback =
      failure.status === "missing"
        ? "GitHub CLI (gh) isn't installed."
        : `Couldn't look up pull request #${number} in ${repo}.`
    return { ok: false as const, message: failure.message || fallback }
  }
  const parsed = parseOutput<{ data?: { repository?: { pullRequest?: ReviewPrNode | null } } }>(output.stdout)
  if (!parsed) return { ok: false as const, message: UNEXPECTED_OUTPUT }
  const node = parsed.data?.repository?.pullRequest
  return node
    ? {
        ok: true as const,
        pr: toReviewItem(node),
        headOwner: node.isCrossRepository ? (node.headRepositoryOwner?.login ?? node.author?.login) : undefined,
      }
    : { ok: false as const, message: `Pull request #${number} not found in ${repo}` }
}
