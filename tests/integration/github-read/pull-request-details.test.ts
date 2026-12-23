import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery, resetGh, type GhRule } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { pullRequestDetails, pullRequestsByRef, type PullRequestDetails } from "../../support/seams"
import {
  argValue,
  bot,
  checkRun,
  commentNode,
  detailsPr,
  detailsReply,
  detailsThread,
  LOGGED_OUT,
  page,
  Q,
  reviewNode,
  statusContext,
  threadComment,
  time,
  user,
} from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

const behindReply = (behindBy: unknown) => ({
  data: { repository: { pullRequest: { baseRef: { compare: { behindBy } } } } },
})
/** The details reply, with the side lookups for commits behind and CODEOWNERS answered as given. */
const answer = (
  details: Partial<GhRule>,
  behind: Partial<GhRule> = { code: 1 },
  codeOwners: Partial<GhRule> = { code: 1 },
) =>
  fakeGh([
    { args: [Q.behind], ...behind },
    { args: [Q.codeOwners], ...codeOwners },
    { args: [Q.details], ...details },
  ])
const load = async (pr: ReturnType<typeof detailsPr>, options: Parameters<typeof detailsReply>[1] = {}) => {
  answer({ json: detailsReply(pr, options) })
  const result = await pullRequestDetails("acme/web", pr.number)
  expect(result.status).toBe("ok")
  return result.pr!
}

describe("pullRequestDetails", () => {
  test("a pull request read as closed or merged isn't reused as open by a repeat Sprint request", async () => {
    const node = {
      number: 88,
      title: "Change",
      url: "https://github.com/acme/web/pull/88",
      isDraft: false,
      updatedAt: "2026-01-02T00:00:00Z",
      headRefName: "change",
      baseRefName: "main",
      isCrossRepository: false,
      author: { login: "alice" },
      repository: { nameWithOwner: "acme/web" },
      comments: { totalCount: 0 },
      reviewThreads: { nodes: [] },
    }
    const refs = [{ repo: "acme/web", number: 88 }]
    const listed = async (state: string) => {
      fakeGh([{ args: ["api", "graphql", "/n0=88/"], json: { data: { p0: { pullRequest: { ...node, state } } } } }])
      return (await pullRequestsByRef(refs, true)).prs[0]?.state
    }
    expect(await listed("OPEN")).toBe("open")
    await load(detailsPr(88))
    expect(await listed("CLOSED")).toBe("open")
    await load(detailsPr(88, { state: "CLOSED" }))
    expect(await listed("CLOSED")).toBe("closed")
    await load(detailsPr(88))
    expect(await listed("OPEN")).toBe("open")
  })

  test("reads the pull request and asks for its details, commits behind and code owners", async () => {
    answer(
      {
        json: detailsReply(
          detailsPr(7, {
            author: {
              login: "alice",
              __typename: "User",
              avatarUrl: "https://avatars.example/alice",
              url: "https://github.com/alice",
              name: "Alice A",
            },
            reviewDecision: "REVIEW_REQUIRED",
            mergeable: "CONFLICTING",
            mergeStateStatus: "DIRTY",
            viewerDidAuthor: true,
            viewerCanUpdateBranch: true,
            viewerCanUpdate: true,
            viewerCanClose: true,
            viewerCanReopen: true,
            commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING", contexts: { nodes: [] } } } }] },
          }),
          { viewer: "alice" },
        ),
      },
      { json: behindReply(4) },
    )

    const result = await pullRequestDetails("acme/web", 7)

    expect(result).toEqual({
      status: "ok",
      pr: {
        id: "PR_7",
        repo: "acme/web",
        number: 7,
        title: "Change 7",
        url: "https://github.com/acme/web/pull/7",
        author: "alice",
        authorProfile: { name: "Alice A", avatarUrl: "https://avatars.example/alice", url: "https://github.com/alice" },
        draft: false,
        state: "OPEN",
        created: time("2026-02-01T09:00:00Z"),
        updated: time("2026-02-03T09:00:00Z"),
        branch: "feature",
        localBranch: "feature",
        base: "main",
        additions: 10,
        deletions: 2,
        files: 3,
        review: "REVIEW_REQUIRED",
        mergeable: "CONFLICTING",
        mergeState: "DIRTY",
        behindBy: 4,
        viewerIsAuthor: true,
        canUpdateBranch: true,
        viewer: "alice",
        viewerReview: "",
        description: "Description",
        canEditDescription: true,
        canClose: true,
        canReopen: true,
        headSha: "a".repeat(40),
        baseSha: "b".repeat(40),
        fork: false,
        merge: { canMerge: false, methods: [], defaultMethod: "merge", deleteBranch: false, queue: false },
        checks: "PENDING",
        checkItems: [],
        reviewers: [],
        conversation: [],
        threads: [],
      },
    })
    const byQuery = (pattern: string) => ghCalls().find((call) => graphqlQuery(call)?.includes(pattern))!
    for (const call of [byQuery("isMergeQueueEnabled"), byQuery("behindBy"), byQuery("codeowners @include")]) {
      expect([argValue(call.args, "owner"), argValue(call.args, "name"), argValue(call.args, "number")]).toEqual([
        "acme",
        "web",
        "7",
      ])
    }
    expect(argValue(byQuery("behindBy").args, "head")).toBe("refs/pull/7/head")
  })

  test("leaves out what GitHub didn't say", async () => {
    const pr = await load(
      detailsPr(8, {
        author: null,
        reviewDecision: null,
        mergeable: null,
        mergeStateStatus: null,
        body: null,
        headRefOid: null,
        baseRefOid: "",
      }),
    )
    expect(pr).toMatchObject({ author: "ghost", authorProfile: {}, review: "", mergeable: "", mergeState: "" })
    expect(pr).toMatchObject({ description: "", headSha: "", checks: "" })
    expect(pr.baseSha).toBeUndefined()
    expect(pr.behindBy).toBeUndefined()
    expect(pr.canEditDescription).toBeUndefined()
  })

  test("names a fork's local branch after the fork's owner, or the author without one", async () => {
    expect(
      (await load(detailsPr(9, { isCrossRepository: true, headRepositoryOwner: { login: "octo" } }))).localBranch,
    ).toBe("octo/feature")
    const ownerless = await load(detailsPr(9, { isCrossRepository: true, headRepositoryOwner: null }))
    expect([ownerless.localBranch, ownerless.fork]).toEqual(["alice/feature", true])
  })

  test("reads how the viewer may merge", async () => {
    const pr = await load(detailsPr(10, { isMergeQueueEnabled: true }), {
      repository: {
        viewerPermission: "MAINTAIN",
        mergeCommitAllowed: true,
        squashMergeAllowed: true,
        rebaseMergeAllowed: true,
        viewerDefaultMergeMethod: "SQUASH",
        deleteBranchOnMerge: true,
      },
    })
    expect(pr.merge).toEqual({
      canMerge: true,
      methods: ["merge", "squash", "rebase"],
      defaultMethod: "squash",
      deleteBranch: true,
      queue: true,
    })
  })

  test.each(["ADMIN", "WRITE"])("lets %s merge", async (viewerPermission) => {
    expect((await load(detailsPr(11), { repository: { viewerPermission } })).merge?.canMerge).toBe(true)
  })

  test("takes the viewer's latest approving or blocking review over a later comment", async () => {
    const reviews = {
      nodes: [
        { author: { login: "bob" }, state: "CHANGES_REQUESTED" },
        { author: { login: "carol" }, state: "APPROVED" },
      ],
    }
    const pr = await load(
      detailsPr(12, { latestOpinionatedReviews: reviews, viewerLatestReview: { state: "COMMENTED" } }),
    )
    expect(pr.viewerReview).toBe("APPROVED")
    const fallback = await load(detailsPr(12, { viewerLatestReview: { state: "COMMENTED" } }))
    expect(fallback.viewerReview).toBe("COMMENTED")
  })

  test("lists checks, failures first, with durations and Actions job ids", async () => {
    const contexts = [
      checkRun("lint", {
        conclusion: "SUCCESS",
        detailsUrl: "https://ci.example/lint",
        startedAt: "2026-02-01T10:00:00Z",
        completedAt: "2026-02-01T10:01:30Z",
        databaseId: 55,
        checkSuite: { workflowRun: { databaseId: 9 } },
      }),
      checkRun("build", { status: "IN_PROGRESS", conclusion: null, startedAt: "2026-02-01T10:00:00Z" }),
      checkRun("deploy", { conclusion: "CANCELLED" }),
      checkRun("test", { conclusion: "FAILURE", databaseId: 56, checkSuite: { workflowRun: null } }),
      checkRun("docs", { conclusion: "SKIPPED" }),
      checkRun("audit", { conclusion: "NEUTRAL" }),
      checkRun("clock", { startedAt: "2026-02-01T10:00:05Z", completedAt: "2026-02-01T10:00:00Z" }),
      checkRun("timeout", { conclusion: "TIMED_OUT" }),
      statusContext("ci/legacy", "SUCCESS", "https://ci.example/legacy"),
      statusContext("ci/queued", "PENDING"),
      statusContext("ci/expected", "EXPECTED"),
      statusContext("ci/broken", "ERROR"),
      null,
      { __typename: "Unknown" },
    ]
    const pr = await load(
      detailsPr(13, {
        commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: contexts } } } }] },
      }),
    )
    expect(pr.checks).toBe("FAILURE")
    expect(pr.checkItems).toEqual([
      { name: "ci/broken", status: "fail" },
      { name: "test", status: "fail" },
      { name: "timeout", status: "fail" },
      { name: "deploy", status: "cancelled" },
      { name: "build", status: "pending" },
      { name: "ci/expected", status: "pending" },
      { name: "ci/queued", status: "pending" },
      { name: "audit", status: "pass" },
      { name: "ci/legacy", status: "pass", url: "https://ci.example/legacy" },
      { name: "clock", status: "pass", duration: 0 },
      { name: "docs", status: "pass" },
      { name: "lint", status: "pass", url: "https://ci.example/lint", duration: 90, runId: 9, jobId: 55 },
    ])
  })

  test("lists conversation comments and review summaries oldest first, leaving out empty, pending and unsent ones", async () => {
    const pr = await load(
      detailsPr(14, {
        comments: page(
          [
            commentNode("IC_2", "2026-02-02T00:00:00Z", {
              author: bot("ci-bot"),
              lastEditedAt: "2026-02-02T01:00:00Z",
              viewerCanUpdate: true,
              viewerCanDelete: true,
            }),
            commentNode("IC_blank", "2026-02-02T00:00:00Z", { body: "  \n" }),
            commentNode("IC_ghost", "2026-02-05T00:00:00Z", { author: null }),
          ],
          "comments-cursor",
        ),
        reviews: page([
          reviewNode("R_1", "2026-02-01T00:00:00Z", {
            state: "APPROVED",
            viewerCanUpdate: true,
            lastEditedAt: "2026-02-01T02:00:00Z",
          }),
          reviewNode("R_2", "2026-02-03T00:00:00Z", { state: "CHANGES_REQUESTED", author: null }),
          reviewNode("R_3", "2026-02-04T00:00:00Z", { state: "COMMENTED" }),
          reviewNode("R_4", "2026-02-04T00:00:00Z", { state: "DISMISSED" }),
          reviewNode("R_empty", "2026-02-04T00:00:00Z", { body: "" }),
          reviewNode("R_pending", "2026-02-04T00:00:00Z", { state: "PENDING" }),
          reviewNode("R_unsent", null),
        ]),
      }),
    )
    expect(pr.conversation).toEqual([
      {
        id: "R_1",
        author: "bob",
        avatarUrl: "https://avatars.example/bob",
        isBot: false,
        role: "Approved",
        body: "Review R_1",
        created: time("2026-02-01T00:00:00Z"),
        edited: time("2026-02-01T02:00:00Z"),
        url: "https://github.com/acme/web/pull/1#pullrequestreview-R_1",
        canEdit: true,
      },
      {
        id: "IC_2",
        author: "ci-bot",
        isBot: true,
        body: "Comment IC_2",
        created: time("2026-02-02T00:00:00Z"),
        edited: time("2026-02-02T01:00:00Z"),
        url: "https://github.com/acme/web/pull/1#issuecomment-IC_2",
        canEdit: true,
        canDelete: true,
      },
      expect.objectContaining({ id: "R_2", author: "ghost", role: "Changes requested" }),
      expect.objectContaining({ id: "R_3", role: "Reviewed" }),
      expect.objectContaining({ id: "R_4", author: "bob" }),
      expect.objectContaining({ id: "IC_ghost", author: "ghost", isBot: false }),
    ])
    expect(pr.conversation.find((item) => item.id === "R_4")?.role).toBeUndefined()
    expect(pr.conversationMore).toEqual({ comments: "comments-cursor" })
  })

  test("pages back through reviews too when both sides have more", async () => {
    const pr = await load(detailsPr(15, { comments: page([], "c-cursor"), reviews: page([], "r-cursor") }))
    expect(pr.conversationMore).toEqual({ comments: "c-cursor", reviews: "r-cursor" })
  })

  test("lists review threads with their first and latest comments", async () => {
    const head = threadComment("TC_1", 101, "2026-02-01T00:00:00Z", {
      author: { login: "bob", __typename: "User", databaseId: 77 },
      viewerCanUpdate: true,
      viewerCanDelete: true,
    })
    const latest = [
      threadComment("TC_8", 108, "2026-02-08T00:00:00Z", { author: bot("review-bot"), diffHunk: "other" }),
      threadComment("TC_9", 109, "2026-02-09T00:00:00Z", { author: null, state: "PENDING" }),
    ]
    const pr = await load(
      detailsPr(16, {
        reviewThreads: {
          nodes: [
            detailsThread(
              "T_1",
              head,
              latest,
              { line: 20, startLine: 18, originalLine: 15, originalStartLine: 14, isResolved: true },
              9,
              "older-cursor",
            ),
          ],
        },
      }),
    )
    expect(pr.threads).toEqual([
      {
        id: "T_1",
        replyTo: 101,
        path: "src/app.ts",
        line: 20,
        startLine: 18,
        originalLine: 15,
        originalStartLine: 14,
        outdated: false,
        resolved: true,
        diffHunk: "@@ -1,2 +1,3 @@\n line\n+added",
        comments: [
          {
            id: "TC_1",
            author: "bob",
            authorId: 77,
            isBot: false,
            body: "Thread comment TC_1",
            created: time("2026-02-01T00:00:00Z"),
            url: "https://github.com/acme/web/pull/1#discussion_r101",
            canEdit: true,
            canDelete: true,
          },
          expect.objectContaining({ id: "TC_8", author: "review-bot", isBot: true }),
          {
            id: "TC_9",
            author: "ghost",
            isBot: false,
            body: "Thread comment TC_9",
            created: time("2026-02-09T00:00:00Z"),
            url: "https://github.com/acme/web/pull/1#discussion_r109",
            pending: true,
          },
        ],
        earlier: { count: 6, cursor: "older-cursor" },
      },
    ])
  })

  test("doesn't repeat a thread's first comment when it's among the latest, and reads where outdated threads were", async () => {
    const first = threadComment("TC_1", 201, "2026-02-01T00:00:00Z", { author: user("carol") })
    const reply = threadComment("TC_2", 202, "2026-02-02T00:00:00Z")
    const pr = await load(
      detailsPr(17, {
        reviewThreads: {
          nodes: [
            detailsThread("T_2", first, [first, reply], {
              line: null,
              originalLine: 30,
              startLine: null,
              originalStartLine: 30,
              isOutdated: true,
              diffSide: "LEFT",
            }),
            detailsThread("T_3", first, [first], { line: 5, startLine: 5, originalLine: null }),
            detailsThread("T_4", first, [], { line: null, originalLine: null }),
          ],
        },
      }),
    )
    expect(pr.threads[0]).toMatchObject({
      id: "T_2",
      replyTo: 201,
      line: 30,
      originalLine: 30,
      leftSide: true,
      outdated: true,
    })
    expect(pr.threads[0].comments.map((comment) => comment.id)).toEqual(["TC_1", "TC_2"])
    expect(pr.threads[0].originalStartLine).toBeUndefined()
    expect(pr.threads[0].earlier).toBeUndefined()
    expect(pr.threads[1]).toMatchObject({ line: 5 })
    expect(pr.threads[1].startLine).toBeUndefined()
    expect(pr.threads[1].originalLine).toBeUndefined()
    expect(pr.threads[2]).toMatchObject({ line: 0, replyTo: 201 })
  })

  test("works without the commits-behind count", async () => {
    answer({ json: detailsReply(detailsPr(18)) }, { json: behindReply(null) })
    expect((await pullRequestDetails("acme/web", 18)).pr!.behindBy).toBeUndefined()
    answer({ json: detailsReply(detailsPr(18)) }, { stdout: "not json" })
    expect((await pullRequestDetails("acme/web", 18)).pr!.behindBy).toBeUndefined()
    answer({ json: detailsReply(detailsPr(18)) }, { json: behindReply(0) })
    expect((await pullRequestDetails("acme/web", 18)).pr!.behindBy).toBe(0)
  })

  test.each([
    ["acme", 1],
    ["", 1],
    ["acme/web", 1.5],
  ])("refuses %j #%d without asking gh", async (repo, number) => {
    expect(await pullRequestDetails(repo, number)).toEqual({ status: "error", message: "Invalid pull request" })
    expect(ghCalls()).toEqual([])
  })

  test("says when the number isn't a pull request", async () => {
    answer({
      stderr: "GraphQL: Could not resolve to a PullRequest with the number of 3. (repository.pullRequest)",
      code: 1,
    })
    expect(await pullRequestDetails("acme/web", 3)).toEqual({
      status: "error",
      message: "No pull request #3 in acme/web",
    })
  })

  test("reports a logged-out gh and other failures", async () => {
    answer({ stderr: LOGGED_OUT, code: 4 })
    expect(await pullRequestDetails("acme/web", 3)).toEqual({ status: "logged-out", message: LOGGED_OUT })
    answer({ stderr: "HTTP 502", stdout: "Bad gateway", code: 1 })
    expect(await pullRequestDetails("acme/web", 3)).toEqual({ status: "error", message: "HTTP 502\nBad gateway" })
  })

  test("reports a reply it can't read, and a missing pull request", async () => {
    answer({ stdout: "<html>" })
    expect(await pullRequestDetails("acme/web", 3)).toEqual({
      status: "error",
      message: "Unexpected response from GitHub CLI",
    })
    answer({ json: detailsReply(null) })
    expect(await pullRequestDetails("acme/web", 3)).toEqual({ status: "error", message: "Pull request not found" })
    answer({ json: { data: { viewer: null, repository: null } } })
    expect(await pullRequestDetails("acme/web", 3)).toEqual({ status: "error", message: "Pull request not found" })
  })

  test("githubPullRequest passes the repo and number through", async () => {
    answer({ json: detailsReply(detailsPr(19)) })
    const result = (await host.rpc.githubPullRequest(
      { repo: "acme/web", number: 19 },
      host.signal(),
    )) as PullRequestDetails
    expect(result.pr).toMatchObject({ repo: "acme/web", number: 19 })
  })
})
