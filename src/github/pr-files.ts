import { Schema } from "effect"
import type { PrFilePatch, PrFilePatches } from "../rpc/github-types"
import type { GitResult } from "../rpc/git-types"
import { COMMIT_SHA, ghResult, type Output, parseOutput, REPO_NAME, run, UNEXPECTED_OUTPUT, writeResult } from "./gh"

const VIEWED_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) {
        nodes { path viewerViewedState }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`
// GitHub lists at most 3,000 files for a pull request.
const MAX_VIEWED_PAGES = 30
const ViewedState = Schema.Literals(["VIEWED", "UNVIEWED", "DISMISSED"])
type ViewedState = typeof ViewedState.Type
const ViewedPage = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        repository: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              pullRequest: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    files: Schema.optional(
                      Schema.NullOr(
                        Schema.Struct({
                          nodes: Schema.Array(Schema.Struct({ path: Schema.String, viewerViewedState: ViewedState })),
                          pageInfo: Schema.Struct({
                            hasNextPage: Schema.Boolean,
                            endCursor: Schema.NullOr(Schema.String),
                          }),
                        }),
                      ),
                    ),
                  }),
                ),
              ),
            }),
          ),
        ),
      }),
    ),
  ),
})

/**
 * The `gh` user's viewed state of every file in a pull request, by path: VIEWED, UNVIEWED, or DISMISSED (viewed, then
 * changed by a later push, which is how GitHub un-marks a file). Pages through GitHub's 100-file pages in one call.
 */
export async function pullRequestViewedFiles(
  repo: string,
  number: number,
): Promise<{ ok: boolean; output: string; files: Record<string, ViewedState> }> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request", files: {} }
  const [owner, name] = repo.split("/")
  const files: Record<string, ViewedState> = {}
  let after: string | undefined
  for (let page = 0; page < MAX_VIEWED_PAGES; page++) {
    const args = ["api", "graphql", "-f", `query=${VIEWED_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`]
    args.push("-F", `number=${number}`)
    if (after) args.push("-f", `after=${after}`)
    const output = await run("gh", args)
    if (output.code !== 0) return { ...ghResult(output, "Couldn't load viewed files"), files }
    const parsed = parseOutput(ViewedPage, output.stdout)
    if (!parsed) return { ok: false, output: UNEXPECTED_OUTPUT, files }
    const result = parsed.data?.repository?.pullRequest?.files
    if (!result) break
    for (const node of result.nodes) files[node.path] = node.viewerViewedState
    if (!result.pageInfo.hasNextPage || !result.pageInfo.endCursor) break
    after = result.pageInfo.endCursor
  }
  return { ok: true, output: "", files }
}

const RestPrFiles = Schema.Array(
  Schema.Struct({
    filename: Schema.String,
    previous_filename: Schema.optional(Schema.String),
    status: Schema.String,
    additions: Schema.Number,
    deletions: Schema.Number,
    patch: Schema.optional(Schema.String),
  }),
)
const PR_FILE_STATUS: Record<string, PrFilePatch["status"]> = {
  added: "A",
  removed: "D",
  renamed: "R",
  copied: "C",
}
const MAX_PR_FILE_PAGES = 30

// GitHub caps each file's patch, but a page of 100 large ones can still run to tens of megabytes.
const PR_FILES_BUFFER = 64 * 1024 * 1024

const prHeadSha = async (repo: string, number: number): Promise<{ sha: string } | { error: Output }> => {
  const output = await run("gh", ["api", `repos/${repo}/pulls/${number}`, "--jq", ".head.sha"])
  const sha = output.stdout.trim()
  return output.code === 0 && COMMIT_SHA.test(sha) ? { sha } : { error: output }
}

/**
 * A pull request's changed files with GitHub's own patches, for showing it without a local clone. GitHub leaves out
 * the patch of binary and very large files, and lists at most 3,000 files. `headSha` is the commit the patches are
 * of; the list is read again if the PR moved on while it was being paged through.
 */
export async function pullRequestFilePatches(repo: string, number: number): Promise<PrFilePatches> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request", files: [], truncated: false }
  let failure = ""
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await prHeadSha(repo, number)
    if ("error" in read) {
      // `gh` can exit 0 without a commit id, such as when GitHub answers with something other than the PR.
      const output =
        read.error.code === 0 ? UNEXPECTED_OUTPUT : ghResult(read.error, "Couldn't read the pull request").output
      return { ok: false, output, files: [], truncated: false }
    }
    const before = read.sha
    const files: PrFilePatch[] = []
    let truncated = true
    let failed: Output | undefined
    for (let page = 1; page <= MAX_PR_FILE_PAGES; page++) {
      const output = await run(
        "gh",
        ["api", `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`],
        PR_FILES_BUFFER,
      )
      if (output.code !== 0) {
        failed = output
        break
      }
      const items = parseOutput(RestPrFiles, output.stdout)
      if (!items) {
        failed = { code: 1, stdout: "", stderr: UNEXPECTED_OUTPUT }
        break
      }
      for (const item of items) {
        files.push({
          path: item.filename,
          ...(item.previous_filename && item.previous_filename !== item.filename
            ? { oldPath: item.previous_filename }
            : {}),
          status: PR_FILE_STATUS[item.status] ?? "M",
          added: item.additions,
          deleted: item.deletions,
          ...(item.patch !== undefined ? { patch: item.patch } : {}),
        })
      }
      if (items.length < 100) {
        truncated = false
        break
      }
    }
    if (failed) return { ...ghResult(failed, "Couldn't load the pull request's files"), files: [], truncated: false }
    const after = await prHeadSha(repo, number)
    if ("sha" in after && after.sha === before) return { ok: true, output: "", headSha: before, files, truncated }
    failure = "The pull request changed while its files were loading"
  }
  return { ok: false, output: failure, files: [], truncated: false }
}

const MARK_VIEWED = `mutation($id: ID!, $path: String!) {
  markFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId }
}`
const UNMARK_VIEWED = `mutation($id: ID!, $path: String!) {
  unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId }
}`

/** Marks or unmarks one file of a pull request as viewed for the `gh` user. */
export async function setFileViewed(prId: string, path: string, viewed: boolean): Promise<GitResult> {
  if (!prId || !path) return { ok: false, output: "Missing pull request or path" }
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${viewed ? MARK_VIEWED : UNMARK_VIEWED}`,
    "-f",
    `id=${prId}`,
    "-f",
    `path=${path}`,
  ])
  return writeResult(output, viewed ? "Couldn't mark the file as viewed" : "Couldn't unmark the file")
}
