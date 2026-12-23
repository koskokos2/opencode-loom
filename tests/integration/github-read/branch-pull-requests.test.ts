import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery, resetGh } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { branchPullRequests, type BranchPullRequests } from "../../support/seams"
import { branchNode, cloneOf, httpsUrl, LOGGED_OUT, Q, time, turnsReply, turnThread, uniqueRepo } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

type Block = Record<string, unknown>
const reply = (blocks: Block[], viewer = "alice") => ({
  data: { viewer: { login: viewer }, ...Object.fromEntries(blocks.map((block, i) => [`r${i}`, block])) },
})
const repoBlock = (branches: Record<string, unknown>, defaultBranch = "main") => ({
  defaultBranchRef: { name: defaultBranch },
  ...branches,
})

describe("branchPullRequests", () => {
  test("finds each branch's PR in one query and reads its state", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const pr = branchNode(4, {
      reviewDecision: "APPROVED",
      mergeStateStatus: "CLEAN",
      commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
      reviewThreads: { nodes: [{ isResolved: true }] },
      latestOpinionatedReviews: {
        nodes: [{ state: "APPROVED" }, { state: "CHANGES_REQUESTED" }, { state: "APPROVED" }],
      },
    })
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [pr] } })]) }])

    const result = await branchPullRequests([{ directory: folder, branch: "feature/login" }])

    expect(result).toEqual({
      status: "ok",
      prs: {
        [folder]: {
          repo,
          branch: "feature/login",
          base: "main",
          number: 4,
          title: "Change 4",
          url: "https://github.com/acme/web/pull/4",
          state: "open",
          id: "PR_4",
          headSha: "c".repeat(40),
          baseSha: "d".repeat(40),
          review: "APPROVED",
          mergeState: "CLEAN",
          checks: "SUCCESS",
          waiting: 0,
          approvals: 2,
        },
      },
    })
    const calls = ghCalls()
    expect(calls).toHaveLength(1)
    const [owner, name] = repo.split("/")
    expect(graphqlQuery(calls[0])).toContain(
      `r0: repository(owner: "${owner}", name: "${name}") { defaultBranchRef { name } b0: pullRequests(headRefName: "feature/login", states: [OPEN, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }, first: 5)`,
    )
  })

  test("leaves out a stranger's PR whose fork branch only shares the name", async () => {
    const clone = cloneOf(httpsUrl(uniqueRepo()))
    clone.commit("Own work")
    clone.git("branch", "topic")
    const own = clone.git("rev-parse", "topic").trim()
    const stranger = { isCrossRepository: true, viewerDidAuthor: false }
    const find = async (...nodes: unknown[]) => {
      fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes } })]) }])
      const result = await branchPullRequests([{ directory: clone.dir, branch: "topic" }])
      expect(ghCalls()).toHaveLength(1)
      return result.prs[clone.dir]?.number
    }
    expect(await find(branchNode(1, stranger))).toBeUndefined()
    expect(await find(branchNode(1, { ...stranger, updatedAt: "2026-04-01T00:00:00Z" }), branchNode(2))).toBe(2)
    // Your own fork's branch, though nothing here tracks it.
    expect(await find(branchNode(3, { isCrossRepository: true }))).toBe(3)
    // Fetched by hand, then committed on.
    expect(await find(branchNode(4, { ...stranger, headRefOid: own }))).toBe(4)
    clone.git("switch", "topic")
    clone.commit("More")
    expect(await find(branchNode(4, { ...stranger, headRefOid: own }))).toBe(4)
    expect(await find(branchNode(4, { ...stranger, headRefOid: own, state: "MERGED" }))).toBeUndefined()
  })

  test("prefers an open PR over a newer merged one, and marks drafts", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const merged = branchNode(1, { state: "MERGED", updatedAt: "2026-03-09T00:00:00Z" })
    const draft = branchNode(2, { isDraft: true, updatedAt: "2026-03-01T00:00:00Z" })
    const closed = branchNode(3, { state: "CLOSED", updatedAt: "2026-03-10T00:00:00Z" })
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [merged, closed, draft, null] } })]) }])
    const result = await branchPullRequests([{ directory: folder, branch: "topic" }])
    expect(result.prs[folder]).toMatchObject({ number: 2, state: "draft" })
  })

  test("falls back to the newest merged PR", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const older = branchNode(1, { state: "MERGED", updatedAt: "2026-03-01T00:00:00Z" })
    const newer = branchNode(2, { state: "MERGED", updatedAt: "2026-03-05T00:00:00Z" })
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [older, newer] } })]) }])
    const result = await branchPullRequests([{ directory: folder, branch: "topic" }])
    expect(result.prs[folder]).toMatchObject({ number: 2, state: "merged" })
  })

  test("shares one lookup between folders on the same branch, and skips default and unnamed branches", async () => {
    const repo = uniqueRepo()
    const first = cloneOf(httpsUrl(repo)).dir
    const second = cloneOf(httpsUrl(repo)).dir
    const onMain = cloneOf(httpsUrl(repo)).dir
    const detached = cloneOf(httpsUrl(repo)).dir
    const elsewhere = cloneOf("https://gitlab.com/acme/web.git").dir
    fakeGh([
      {
        args: [Q.branches],
        json: reply([repoBlock({ b0: { nodes: [branchNode(8)] }, b1: { nodes: [branchNode(9)] } }, "main")]),
      },
    ])

    const result = await branchPullRequests([
      { directory: first, branch: "topic" },
      { directory: second, branch: "topic" },
      { directory: onMain, branch: "main" },
      { directory: detached, branch: "" },
      { directory: elsewhere, branch: "topic" },
    ])

    expect(Object.keys(result.prs).sort()).toEqual([first, second].sort())
    expect(result.prs[first]).toBe(result.prs[second])
    const query = graphqlQuery(ghCalls()[0])!
    expect(query).toContain('b0: pullRequests(headRefName: "topic"')
    expect(query).toContain('b1: pullRequests(headRefName: "main"')
    expect(query).not.toContain("b2:")
  })

  test("tells when someone else last commented, ignoring the user, pending and empty reviews", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const pr = branchNode(5, {
      viewerDidAuthor: false,
      comments: {
        nodes: [
          { author: { login: "bob" }, createdAt: "2026-03-01T00:00:00Z" },
          { author: { login: "alice" }, createdAt: "2026-03-09T00:00:00Z" },
        ],
      },
      reviews: {
        nodes: [
          { author: { login: "carol" }, state: "COMMENTED", submittedAt: "2026-03-03T00:00:00Z", body: "Looks good" },
          { author: { login: "carol" }, state: "APPROVED", submittedAt: "2026-03-08T00:00:00Z", body: "  " },
          { author: { login: "dave" }, state: "PENDING", submittedAt: "2026-03-07T00:00:00Z", body: "Draft" },
          { author: { login: "alice" }, state: "COMMENTED", submittedAt: "2026-03-10T00:00:00Z", body: "Thanks" },
        ],
      },
    })
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [pr] } })], "alice") }])
    const result = await branchPullRequests([{ directory: folder, branch: "topic" }])
    expect(result.prs[folder]).toMatchObject({ othersCommentedAt: time("2026-03-03T00:00:00Z"), byOthers: true })
  })

  test("counts the open threads waiting on the user, as a reviewer on someone else's PR", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const pr = branchNode(6, {
      viewerDidAuthor: false,
      reviewThreads: { nodes: [{ isResolved: false }, { isResolved: false }] },
    })
    fakeGh([
      { args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [pr] } })]) },
      {
        args: [Q.turns],
        json: turnsReply([
          // Someone else's thread the user never joined isn't theirs to answer.
          turnThread(false, [{ id: "c1", viewerDidAuthor: false }]),
          turnThread(false, [
            { id: "c2", viewerDidAuthor: true },
            { id: "c3", viewerDidAuthor: false },
          ]),
        ]),
      },
    ])
    const result = await branchPullRequests([{ directory: folder, branch: "topic" }])
    expect(result.prs[folder]).toMatchObject({ number: 6, waiting: 1, byOthers: true })
  })

  test("marks a PR with more threads than it reads", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const marked = async (totalCount: number) => {
      const pr = branchNode(8, { reviewThreads: { totalCount, nodes: [{ isResolved: true }] } })
      fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [pr] } })]) }])
      const result = await branchPullRequests([{ directory: folder, branch: "topic" }])
      expect(ghCalls()).toHaveLength(1)
      return result.prs[folder].moreThreads
    }
    expect(await marked(1)).toBeUndefined()
    expect(await marked(101)).toBe(true)
  })

  test("doesn't count threads on merged PRs", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const pr = branchNode(7, {
      state: "MERGED",
      reviewThreads: { nodes: [{ isResolved: false }] },
      latestOpinionatedReviews: undefined,
    })
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [pr] } })]) }])
    const result = await branchPullRequests([{ directory: folder, branch: "topic" }])
    expect(result.prs[folder]).toMatchObject({ number: 7, state: "merged" })
    expect(result.prs[folder].waiting).toBeUndefined()
    expect(result.prs[folder].approvals).toBeUndefined()
    expect(ghCalls()).toHaveLength(1)
  })

  test("answers without gh when no folder is on GitHub", async () => {
    const folder = cloneOf("https://gitlab.com/acme/web.git").dir
    expect(await branchPullRequests([{ directory: folder, branch: "topic" }])).toEqual({ status: "ok", prs: {} })
    expect(ghCalls()).toEqual([])
  })

  test("skips a repo GitHub returned nothing for", async () => {
    const folder = cloneOf(httpsUrl(uniqueRepo())).dir
    fakeGh([{ args: [Q.branches], json: { data: { viewer: { login: "alice" }, r0: null } } }])
    expect(await branchPullRequests([{ directory: folder, branch: "topic" }])).toEqual({ status: "ok", prs: {} })
  })

  test("reports a logged-out gh and other failures", async () => {
    const folder = cloneOf(httpsUrl(uniqueRepo())).dir
    fakeGh([{ args: [Q.branches], stderr: LOGGED_OUT, code: 4 }])
    expect(await branchPullRequests([{ directory: folder, branch: "topic" }])).toEqual({
      status: "logged-out",
      prs: {},
    })
    fakeGh([{ args: [Q.branches], stderr: "HTTP 502", code: 1 }])
    expect(await branchPullRequests([{ directory: folder, branch: "topic" }])).toEqual({ status: "error", prs: {} })
  })

  test("githubBranchPullRequests ignores relative folders", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [branchNode(3)] } })]) }])
    const result = (await host.rpc.githubBranchPullRequests(
      {
        folders: [
          { directory: "relative", branch: "topic" },
          { directory: folder, branch: "topic" },
        ],
      },
      host.signal(),
    )) as BranchPullRequests
    expect(Object.keys(result.prs)).toEqual([folder])
  })
})

describe("branchPullRequests for a branch checked out from someone else's PR", () => {
  test("looks the PR up by the PR ref the branch tracks", async () => {
    const repo = uniqueRepo()
    const clone = cloneOf(httpsUrl(repo))
    clone.git("config", "branch.review-12.remote", "origin")
    clone.git("config", "branch.review-12.merge", "refs/pull/12/head")
    fakeGh([
      {
        args: [Q.branches],
        json: reply([repoBlock({ b0: { nodes: [branchNode(3)] }, u0: branchNode(12, { viewerDidAuthor: false }) })]),
      },
    ])

    const result = await branchPullRequests([{ directory: clone.dir, branch: "review-12" }])

    expect(result.prs[clone.dir]).toMatchObject({ number: 12, branch: "review-12", byOthers: true })
    expect(graphqlQuery(ghCalls()[0])).toContain("u0: pullRequest(number: 12) {")
  })

  test("still answers when the tracked PR no longer exists", async () => {
    const repo = uniqueRepo()
    const clone = cloneOf(httpsUrl(repo))
    clone.git("config", "branch.review.remote", "origin")
    clone.git("config", "branch.review.merge", "refs/pull/99/head")
    fakeGh([
      {
        args: [Q.branches],
        stdout: JSON.stringify({
          ...reply([repoBlock({ b0: { nodes: [branchNode(3)] }, u0: null })]),
          errors: [{ type: "NOT_FOUND", path: ["r0", "u0"], message: "Could not resolve to a PullRequest" }],
        }),
        stderr: "gh: Could not resolve to a PullRequest with the number of 99.",
        code: 1,
      },
    ])
    const result = await branchPullRequests([{ directory: clone.dir, branch: "review" }])
    expect(result).toMatchObject({ status: "ok", prs: { [clone.dir]: { number: 3 } } })
  })

  test("fails when GitHub answers nothing", async () => {
    const clone = cloneOf(httpsUrl(uniqueRepo()))
    fakeGh([
      {
        args: [Q.branches],
        stdout: JSON.stringify({
          data: { viewer: null, r0: null },
          errors: [{ type: "NOT_FOUND", path: ["r0"] }],
        }),
        code: 1,
      },
    ])
    expect(await branchPullRequests([{ directory: clone.dir, branch: "topic" }])).toEqual({
      status: "error",
      prs: {},
    })
  })

  test("one repository that is gone or private leaves the others' pull requests", async () => {
    const clone = cloneOf(httpsUrl(uniqueRepo()))
    const gone = cloneOf(httpsUrl(uniqueRepo()))
    const failing = (type: string, path: string[]) =>
      fakeGh([
        {
          args: [Q.branches],
          stdout: JSON.stringify({
            ...reply([repoBlock({ b0: { nodes: [branchNode(3)] } }), null as never]),
            errors: [{ type, path, message: "Could not resolve to a Repository" }],
          }),
          stderr: "gh: Could not resolve to a Repository",
          code: 1,
        },
      ])
    const folders = [clone, gone].map(({ dir }) => ({ directory: dir, branch: "topic" }))

    // GitHub answers FORBIDDEN for an organization your sign-in isn't authorized for.
    for (const type of ["NOT_FOUND", "FORBIDDEN"]) {
      failing(type, ["r1"])
      const result = await branchPullRequests(folders)
      expect(result.status).toBe("ok")
      expect(Object.keys(result.prs)).toEqual([clone.dir])
    }

    for (const [type, path] of [
      ["RATE_LIMITED", ["r1"]],
      ["NOT_FOUND", ["r1", "b0"]],
      ["NOT_FOUND", ["viewer"]],
    ] as const) {
      failing(type, [...path])
      expect((await branchPullRequests(folders)).status).toBe("error")
    }
  })

  test("looks the PR up by the fork branch the branch tracks", async () => {
    const repo = uniqueRepo()
    const clone = cloneOf(httpsUrl(repo), { octo: "git@github.com:Octo/web.git" })
    clone.git("config", "branch.octo/fix.remote", "octo")
    clone.git("config", "branch.octo/fix.merge", "refs/heads/fix")
    const fromFork = branchNode(21, { headRepositoryOwner: { login: "octo" }, updatedAt: "2026-03-01T00:00:00Z" })
    const fromOther = branchNode(22, { headRepositoryOwner: { login: "bob" }, updatedAt: "2026-03-05T00:00:00Z" })
    fakeGh([
      {
        args: [Q.branches],
        json: reply([repoBlock({ b0: { nodes: [] }, u0: { nodes: [fromOther, fromFork] } })]),
      },
    ])

    const result = await branchPullRequests([{ directory: clone.dir, branch: "octo/fix" }])

    expect(result.prs[clone.dir]).toMatchObject({ number: 21, branch: "octo/fix" })
    const query = graphqlQuery(ghCalls()[0])!
    expect(query).toContain('b0: pullRequests(headRefName: "octo/fix"')
    expect(query).toContain('u0: pullRequests(headRefName: "fix"')
    expect(query).toContain("headRepositoryOwner { login }")
  })

  test("uses the branch name when the tracked fork branch has no PR", async () => {
    const repo = uniqueRepo()
    const clone = cloneOf(httpsUrl(repo), { octo: "https://github.com/octo/web.git" })
    clone.git("config", "branch.fix.remote", "octo")
    clone.git("config", "branch.fix.merge", "refs/heads/fix")
    fakeGh([
      {
        args: [Q.branches],
        json: reply([repoBlock({ b0: { nodes: [branchNode(30)] }, u0: { nodes: [] } })]),
      },
    ])
    const result = await branchPullRequests([{ directory: clone.dir, branch: "fix" }])
    expect(result.prs[clone.dir]).toMatchObject({ number: 30 })
  })

  test.each([
    ["one of origin's branches", "origin", "refs/heads/main"],
    ["a local branch", ".", "refs/heads/main"],
    ["a tag", "origin", "refs/tags/v1"],
    ["a remote outside GitHub", "mirror", "refs/heads/fix"],
  ])("only looks by name for a branch tracking %s", async (_label, remote, merge) => {
    const repo = uniqueRepo()
    const clone = cloneOf(httpsUrl(repo), { mirror: "https://gitlab.com/acme/web.git" })
    clone.git("config", "branch.topic.remote", remote)
    clone.git("config", "branch.topic.merge", merge)
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [branchNode(40)] } })]) }])
    const result = await branchPullRequests([{ directory: clone.dir, branch: "topic" }])
    expect(result.prs[clone.dir]).toMatchObject({ number: 40 })
    expect(graphqlQuery(ghCalls()[0])).not.toContain("u0:")
  })

  test("treats an origin URL under another owner's casing as origin", async () => {
    const repo = uniqueRepo()
    const clone = cloneOf(httpsUrl(repo), { upper: `https://github.com/${repo.toUpperCase()}.git` })
    clone.git("config", "branch.topic.remote", "upper")
    clone.git("config", "branch.topic.merge", "refs/heads/topic")
    fakeGh([{ args: [Q.branches], json: reply([repoBlock({ b0: { nodes: [branchNode(41)] } })]) }])
    await branchPullRequests([{ directory: clone.dir, branch: "topic" }])
    expect(graphqlQuery(ghCalls()[0])).not.toContain("u0:")
  })
})
