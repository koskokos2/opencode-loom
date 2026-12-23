import { Schema } from "effect"
import { decodeJson } from "../decode"
import type { PullRequestSummary } from "../rpc/github-types"
import { REPO_NAME, run } from "./gh"

// GitHub works out merge state, review decisions, checks and threads at query time, which takes about twice as long as
// these fields alone.
const SUMMARY_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      number
      title
      url
      isDraft
      state
      createdAt
      updatedAt
      headRefName
      baseRefName
      headRefOid
      baseRefOid
      isCrossRepository
      additions
      deletions
      body
      author { login avatarUrl(size: 64) url ... on User { name } }
    }
  }
}`

const NullableString = Schema.optional(Schema.NullOr(Schema.String))
const SummaryResult = Schema.Struct({
  data: Schema.Struct({
    viewer: Schema.Struct({ login: Schema.String }),
    repository: Schema.Struct({
      pullRequest: Schema.Struct({
        id: Schema.String,
        number: Schema.Number,
        title: Schema.String,
        url: Schema.String,
        isDraft: Schema.Boolean,
        state: Schema.String,
        createdAt: Schema.String,
        updatedAt: Schema.String,
        headRefName: Schema.String,
        baseRefName: Schema.String,
        headRefOid: Schema.String,
        baseRefOid: NullableString,
        isCrossRepository: Schema.Boolean,
        additions: Schema.Number,
        deletions: Schema.Number,
        body: NullableString,
        author: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              login: Schema.String,
              avatarUrl: Schema.optional(Schema.String),
              url: Schema.optional(Schema.String),
              name: NullableString,
            }),
          ),
        ),
      }),
    }),
  }),
})

/** What a pull request's header shows and its diff is read from, for while its full details load; `pr` is absent when it couldn't be read. */
export async function pullRequestSummary(repo: string, number: number): Promise<{ pr?: PullRequestSummary }> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0) return {}
  const [owner, name] = repo.split("/")
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${SUMMARY_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `number=${number}`,
  ])
  const data = output.code === 0 ? decodeJson(SummaryResult, output.stdout)?.data : undefined
  if (!data) return {}
  const pr = data.repository.pullRequest
  const { author } = pr
  return {
    pr: {
      id: pr.id,
      viewer: data.viewer.login,
      headSha: pr.headRefOid,
      ...(pr.baseRefOid ? { baseSha: pr.baseRefOid } : {}),
      fork: pr.isCrossRepository,
      repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      author: author?.login ?? "ghost",
      authorProfile: {
        ...(author?.name ? { name: author.name } : {}),
        ...(author?.avatarUrl ? { avatarUrl: author.avatarUrl } : {}),
        ...(author?.url ? { url: author.url } : {}),
      },
      draft: pr.isDraft,
      state: pr.state,
      created: Date.parse(pr.createdAt),
      updated: Date.parse(pr.updatedAt),
      branch: pr.headRefName,
      base: pr.baseRefName,
      additions: pr.additions,
      deletions: pr.deletions,
      description: pr.body ?? "",
    },
  }
}
