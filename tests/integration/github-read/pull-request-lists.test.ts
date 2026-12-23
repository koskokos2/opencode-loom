import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery, resetGh } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import {
  pullRequestDetails,
  pullRequestList,
  pullRequests,
  pullRequestsByRef,
  type PullRequests,
} from "../../support/seams"
import {
  argValue,
  cloneOf,
  detailsPr,
  detailsReply,
  detailsThread,
  httpsUrl,
  listNode,
  listThread,
  LOGGED_OUT,
  Q,
  threadComment,
  time,
  turnsReply,
  turnThread,
  uniqueRepo,
} from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

const listsReply = (viewer: string, mine: unknown[], requested: unknown[]) => ({
  data: { viewer: { login: viewer }, mine: { nodes: mine }, requested: { nodes: requested } },
})
const lightReply = (nodes: unknown[]) => ({ data: { viewer: { login: "alice" }, search: { nodes } } })

describe("pullRequests", () => {
  test("searches the folders' repos for the user's PRs and those waiting on their review", async () => {
    const web = uniqueRepo("web")
    const api = uniqueRepo("api")
    const folders = [cloneOf(httpsUrl(web)).dir, cloneOf(httpsUrl(api)).dir, cloneOf(httpsUrl(web)).dir]
    fakeGh([{ args: [Q.lists], json: listsReply("alice", [], []) }])

    const result = await pullRequests(folders)

    expect(result).toEqual({
      status: "ok",
      repos: [api, web].sort(),
      folders: { [web]: [folders[0], folders[2]], [api]: [folders[1]] },
      prs: [],
      requested: [],
    })
    const [call] = ghCalls()
    expect(call.args.slice(0, 2)).toEqual(["api", "graphql"])
    const scope = [api, web]
      .sort()
      .map((repo) => `repo:${repo}`)
      .join(" ")
    expect(argValue(call.args, "q")).toBe(`is:pr is:open author:@me ${scope}`)
    expect(argValue(call.args, "r")).toBe(`is:pr is:open draft:false review-requested:@me ${scope}`)
    expect(call.args).toContain("n=50")
    expect(call.args[call.args.indexOf("n=50") - 1]).toBe("-F")
  })

  test("reads each PR's state, counts its comments and threads, and lists the newest first", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const older = listNode(repo, 1, {
      updatedAt: "2026-03-01T10:00:00Z",
      isDraft: true,
      isCrossRepository: true,
      reviewDecision: null,
      author: null,
      comments: { totalCount: 2 },
      reviewThreads: { nodes: [listThread(true, 3), listThread(true, 1)] },
      commits: { nodes: [] },
    })
    const newer = listNode(repo, 2, {
      updatedAt: "2026-03-02T10:00:00Z",
      headRefOid: "a".repeat(40),
      latestReviews: { nodes: [{ author: { login: "reviewer" } }, { author: null }] },
      reviewRequests: {
        nodes: [
          { requestedReviewer: { login: "reviewer" } },
          { requestedReviewer: { combinedSlug: "group/frontend" } },
          { requestedReviewer: null },
        ],
      },
      reviewDecision: "APPROVED",
      commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
    })
    const requested = listNode(repo, 3, {
      author: { login: "bob" },
      reviewThreads: { nodes: [listThread(false, 2)] },
      commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
    })
    fakeGh([{ args: [Q.lists], json: listsReply("alice", [older, {}, newer], [requested]) }])

    const result = await pullRequests([folder])

    expect(result.prs).toEqual([
      {
        repo,
        number: 2,
        title: "Change 2",
        url: `https://github.com/${repo}/pull/2`,
        draft: false,
        branch: "feature-2",
        headSha: "a".repeat(40),
        reviewers: ["reviewer", "group/frontend"],
        base: "main",
        fork: false,
        updated: time("2026-03-02T10:00:00Z"),
        review: "APPROVED",
        checks: "",
        comments: 0,
        unresolved: 0,
        waiting: 0,
        author: "alice",
        id: "PR_2",
      },
      {
        repo,
        number: 1,
        title: "Change 1",
        url: `https://github.com/${repo}/pull/1`,
        draft: true,
        branch: "feature-1",
        base: "main",
        fork: true,
        updated: time("2026-03-01T10:00:00Z"),
        review: "",
        checks: "",
        comments: 6,
        unresolved: 0,
        waiting: 0,
        id: "PR_1",
      },
    ])
    expect(result.requested).toEqual([
      expect.objectContaining({ number: 3, author: "bob", checks: "FAILURE", comments: 2, unresolved: 1 }),
    ])
    expect(result.requested![0].waiting).toBeUndefined()
    expect(ghCalls()).toHaveLength(1)
  })

  test("counts the open threads where someone else had the last word on the user's ready PRs", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const ready = listNode(repo, 7, { reviewThreads: { nodes: [listThread(false, 2), listThread(false, 2)] } })
    const draft = listNode(repo, 8, { isDraft: true, reviewThreads: { nodes: [listThread(false, 1)] } })
    fakeGh([
      { args: [Q.lists], json: listsReply("alice", [ready, draft], []) },
      {
        args: [Q.turns],
        json: turnsReply([
          turnThread(false, [
            { id: "c1", viewerDidAuthor: true },
            { id: "c2", viewerDidAuthor: false },
          ]),
          turnThread(false, [
            { id: "c3", viewerDidAuthor: false },
            { id: "c4", viewerDidAuthor: true },
          ]),
        ]),
      },
    ])

    const result = await pullRequests([folder])

    expect(result.prs.find((pr) => pr.number === 7)?.waiting).toBe(1)
    expect(result.prs.find((pr) => pr.number === 8)?.waiting).toBeUndefined()
    const turns = ghCalls().filter((call) => graphqlQuery(call)?.includes("viewerDidAuthor"))
    expect(turns).toHaveLength(1)
    const [owner, name] = repo.split("/")
    expect(graphqlQuery(turns[0])).toContain(
      `p0: repository(owner: "${owner}", name: "${name}") { pullRequest(number: 7)`,
    )
  })

  test("marks a PR with more threads than a list reads until the PR panel has counted them all", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const updatedAt = "2026-03-01T10:00:00Z"
    const later = { updatedAt: "2026-03-02T10:00:00Z" }
    /** The PR's mark and count as the user's own PR, as a review request and as one linked from Sprint. */
    const listed = async (changes: Record<string, unknown> = {}) => {
      const reviewThreads = { totalCount: 101, nodes: [listThread(true, 1)] }
      const pr = listNode(repo, 9, { updatedAt, state: "OPEN", reviewThreads, ...changes })
      const viewer = { login: "alice" }
      fakeGh([
        { args: [Q.lists], json: listsReply("alice", [pr], [pr]) },
        { args: [Q.byRef], json: { data: { viewer, p0: { pullRequest: pr } } } },
        { args: [Q.light], json: lightReply([pr]) },
      ])
      const lists = await pullRequests([folder])
      const light = await pullRequestList([folder], "requested")
      const sprint = await pullRequestsByRef([{ repo, number: 9 }])
      expect(light.requested![0]).toEqual({ ...lists.requested![0], review: "", checks: "" })
      expect(ghCalls()).toHaveLength(3)
      return [lists.prs[0], lists.requested![0], sprint.prs[0]].map((row) => [!!row.moreThreads, row.waiting])
    }
    const openPanel = async (threads: number, missing = 0) => {
      const nodes = Array.from({ length: threads }, (_, i) => {
        const comment = threadComment(`C${i}`, i, updatedAt)
        return detailsThread(`T${i}`, comment, [comment])
      })
      const pageInfo = { hasNextPage: missing > 0, endCursor: missing ? "t1" : null }
      const reviewThreads = { totalCount: threads + missing, pageInfo, nodes }
      const pr = detailsPr(9, { updatedAt, viewerDidAuthor: true, reviewThreads })
      fakeGh([
        { args: [Q.behind], code: 1 },
        { args: [Q.codeOwners], code: 1 },
        { args: ["/\\$checksAfter/"], code: 1 },
        { args: [Q.details], json: detailsReply(pr, { viewer: "alice" }) },
      ])
      expect((await pullRequestDetails(repo, 9)).status).toBe("ok")
    }
    const all = (more: boolean, waiting: number) => Array(3).fill([more, waiting])
    const uncounted = [
      [true, 0],
      [true, undefined],
      [true, undefined],
    ]
    expect(await listed()).toEqual(uncounted)
    await openPanel(2)
    expect(await listed()).toEqual(all(false, 2))
    expect(await listed(later)).toEqual(all(true, 2))
    await openPanel(0)
    expect(await listed(later)).toEqual(uncounted)
    expect(await listed()).toEqual(all(false, 0))
    await openPanel(0, 5)
    // A Sprint poll takes the PR it just read, with what the panel has counted since.
    const [polled] = (await pullRequestsByRef([{ repo, number: 9 }], true)).prs
    expect(polled.moreThreads).toBe(true)
    expect(await listed()).toEqual(uncounted)
    const reviewThreads = { totalCount: 1, nodes: [listThread(true, 1)] }
    expect(await listed({ reviewThreads })).toEqual(uncounted.map(([, waiting]) => [false, waiting]))
  })

  test("reuses a thread count until the PR changes", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const pr = listNode(repo, 4, { reviewThreads: { nodes: [listThread(false, 1)] } })
    const turns = turnsReply([turnThread(false, [{ id: "c1", viewerDidAuthor: false }])])
    fakeGh([
      { args: [Q.lists], json: listsReply("alice", [pr], []) },
      { args: [Q.turns], json: turns },
    ])
    expect((await pullRequests([folder])).prs[0].waiting).toBe(1)
    expect(ghCalls()).toHaveLength(2)

    fakeGh([
      { args: [Q.lists], json: listsReply("alice", [pr], []) },
      { args: [Q.turns], json: turns },
    ])
    expect((await pullRequests([folder])).prs[0].waiting).toBe(1)
    expect(ghCalls()).toHaveLength(1)

    const changed = { ...pr, updatedAt: "2026-03-05T10:00:00Z" }
    fakeGh([
      { args: [Q.lists], json: listsReply("alice", [changed], []) },
      { args: [Q.turns], json: turnsReply([turnThread(false, [{ id: "c1", viewerDidAuthor: true }])]) },
    ])
    expect((await pullRequests([folder])).prs[0].waiting).toBe(0)
    expect(ghCalls()).toHaveLength(2)
  })

  test("leaves a PR never counted without a count when the thread lookup fails", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const pr = listNode(repo, 5, { reviewThreads: { nodes: [listThread(false, 1)] } })
    fakeGh([
      { args: [Q.lists], json: listsReply("alice", [pr], []) },
      { args: [Q.turns], stderr: "HTTP 502", code: 1 },
    ])
    const result = await pullRequests([folder])
    expect(result.status).toBe("ok")
    expect(result.prs[0].unresolved).toBe(1)
    expect(result.prs[0].waiting).toBeUndefined()
  })

  test("answers without gh when no folder is on GitHub", async () => {
    const result = await pullRequests([cloneOf("https://gitlab.com/acme/web.git").dir])
    expect(result).toEqual({ status: "ok", repos: [], folders: {}, prs: [], requested: [] })
    expect(ghCalls()).toEqual([])
  })

  test("reports a logged-out gh", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.lists], stderr: LOGGED_OUT, code: 4 }])
    expect(await pullRequests([folder])).toEqual({
      status: "logged-out",
      message: LOGGED_OUT,
      repos: [repo],
      folders: { [repo]: [folder] },
      prs: [],
    })
  })

  test.each(["HTTP 401: Bad credentials", "error: not logged in to github.com", "authentication required"])(
    "treats %j as logged out",
    async (stderr) => {
      fakeGh([{ args: [Q.lists], stderr, code: 1 }])
      const result = await pullRequests([cloneOf(httpsUrl(uniqueRepo())).dir])
      expect(result.status).toBe("logged-out")
    },
  )

  test("reports other failures with gh's output", async () => {
    fakeGh([{ args: [Q.lists], stderr: "HTTP 502: Bad gateway", stdout: "{}", code: 1 }])
    const result = await pullRequests([cloneOf(httpsUrl(uniqueRepo())).dir])
    expect(result).toMatchObject({ status: "error", message: "HTTP 502: Bad gateway\n{}", prs: [] })
    expect(result.requested).toBeUndefined()
  })
})

// What `gh` 2.86 prints and exits with when GitHub refuses part of a query.
const refused = (data: unknown, type = "FORBIDDEN") => ({
  json: { data, errors: [{ type, message: "Resource protected by organization SAML enforcement." }] },
  stderr: "gh: Resource protected by organization SAML enforcement.",
  code: 1,
})

describe("a list GitHub refuses part of", () => {
  test("shows the pull requests it did send", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const node = listNode(repo, 21)
    fakeGh([
      { args: [Q.lists], ...refused(listsReply("alice", [node, null], [null]).data) },
      { args: [Q.light], ...refused(lightReply([null, node]).data) },
    ])
    const full = await pullRequests([folder])
    expect([full.status, full.prs.map((pr) => pr.number), full.requested]).toEqual(["ok", [21], []])
    const light = await pullRequestList([folder], "requested")
    expect([light.status, light.requested?.map((pr) => pr.number)]).toEqual(["ok", [21]])
    const notice = "Some repositories couldn't be read. Their organization probably requires single sign-on."
    expect([full.notice, light.notice]).toEqual([notice, notice])
  })

  test.each([
    [
      "names what GitHub names",
      [
        { message: "Although you appear to have the correct authorization, the `acme` organization has restrictions." },
        { message: "`acme` forbids access via a personal access token (classic).", path: ["search", "nodes", 1] },
        { message: "Could not resolve to a Repository with the name 'other/gone'.", type: "NOT_FOUND" },
      ],
      "Some repositories couldn't be read: acme, other/gone.",
    ],
    [
      "says nothing when only a detail of a pull request was refused",
      [{ message: "Resource not accessible", path: ["search", "nodes", 0, "reviewRequests"] }],
      undefined,
    ],
  ])("%s", async (_, errors, notice) => {
    const repo = uniqueRepo()
    const data = lightReply([listNode(repo, 22)]).data
    fakeGh([
      { args: [Q.light], json: { data, errors: errors.map((error) => ({ type: "FORBIDDEN", ...error })) }, code: 1 },
    ])
    const result = await pullRequestList([cloneOf(httpsUrl(repo)).dir], "mine")
    expect(result.prs).toHaveLength(1)
    expect(result.notice).toBe(notice)
  })

  test.each([
    ["nothing came back", refused({ viewer: { login: "alice" }, search: null })],
    ["GitHub gave up part way", refused({ viewer: { login: "alice" }, search: { nodes: [] } }, "RATE_LIMITED")],
  ])("still fails when %s", async (_, reply) => {
    fakeGh([{ args: [Q.light], ...reply }])
    const result = await pullRequestList([cloneOf(httpsUrl(uniqueRepo())).dir], "mine")
    expect(result).toMatchObject({ status: "error", prs: [] })
    expect(result.message).toContain("SAML")
  })
})

describe("a pull request whose row can't be shown", () => {
  const path = ["search", "nodes", 0, "comments"]
  test.each([
    ["is missed aloud", { comments: null }, "Some pull requests couldn't be read."],
    ["isn't counted when GitHub sent nothing of it", undefined, undefined],
  ])("%s", async (_, overrides, notice) => {
    const repo = uniqueRepo()
    const node = overrides ? { ...listNode(repo, 31), ...overrides } : {}
    const errors = [{ type: "FORBIDDEN", message: "Resource not accessible", path }]
    fakeGh([{ args: [Q.light], json: { data: lightReply([node, listNode(repo, 32)]).data, errors }, code: 1 }])
    const result = await pullRequestList([cloneOf(httpsUrl(repo)).dir], "mine")
    expect([result.status, result.prs.map((pr) => pr.number), result.notice]).toEqual(["ok", [32], notice])
  })
})

describe("pullRequestList", () => {
  test("lists the user's own PRs without review decisions or checks", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const { reviewDecision: _review, commits: _commits, ...light } = listNode(repo, 11)
    fakeGh([{ args: [Q.light], json: lightReply([light]) }])

    const result = await pullRequestList([folder], "mine")

    expect(result).toEqual({
      status: "ok",
      repos: [repo],
      folders: { [repo]: [folder] },
      prs: [expect.objectContaining({ number: 11, id: "PR_11", review: "", checks: "", waiting: 0 })],
      partial: true,
    })
    const [call] = ghCalls()
    expect(argValue(call.args, "q")).toBe(`is:pr is:open author:@me repo:${repo}`)
    expect(argValue(call.args, "n")).toBe("50")
    expect(argValue(call.args, "r")).toBeUndefined()
  })

  test("lists the PRs waiting on the user's review, without thread counts", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    const node = listNode(repo, 12, { reviewThreads: { nodes: [listThread(false, 1)] } })
    fakeGh([{ args: [Q.light], json: lightReply([node]) }])

    const result = await pullRequestList([folder], "requested")

    expect(result).toMatchObject({ status: "ok", repos: [repo], prs: [], partial: true })
    expect(result.requested).toEqual([expect.objectContaining({ number: 12, unresolved: 1, review: "", checks: "" })])
    expect(result.requested![0].waiting).toBeUndefined()
    expect(ghCalls()).toHaveLength(1)
    expect(argValue(ghCalls()[0].args, "q")).toBe(`is:pr is:open draft:false review-requested:@me repo:${repo}`)
  })

  test("is complete and empty when no folder is on GitHub", async () => {
    expect(await pullRequestList([], "mine")).toEqual({
      status: "ok",
      repos: [],
      folders: {},
      prs: [],
      requested: [],
      partial: false,
    })
  })

  test("tolerates a search that returned nothing", async () => {
    fakeGh([{ args: [Q.light], json: { data: { viewer: null, search: null } } }])
    const result = await pullRequestList([cloneOf(httpsUrl(uniqueRepo())).dir], "mine")
    expect(result).toMatchObject({ status: "ok", prs: [], partial: true })
  })

  test("reports a logged-out gh", async () => {
    fakeGh([{ args: [Q.light], stderr: LOGGED_OUT, code: 4 }])
    const result = await pullRequestList([cloneOf(httpsUrl(uniqueRepo())).dir], "requested")
    expect(result).toMatchObject({ status: "logged-out", message: LOGGED_OUT, prs: [] })
  })
})

describe("the list handlers", () => {
  test("githubPullRequests ignores relative folders", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.lists], json: listsReply("alice", [], []) }])
    const result = (await host.rpc.githubPullRequests(
      { directories: ["relative", folder] },
      host.signal(),
    )) as PullRequests
    expect(result).toMatchObject({ status: "ok", repos: [repo], folders: { [repo]: [folder] } })
  })

  test("githubPullRequests looks at no more than 100 folders", async () => {
    const repo = uniqueRepo()
    const late = cloneOf(httpsUrl(uniqueRepo("late"))).dir
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.lists], json: listsReply("alice", [], []) }])
    const directories = [...Array.from({ length: 100 }, () => folder), late]
    const result = (await host.rpc.githubPullRequests({ directories }, host.signal())) as PullRequests
    expect(result.repos).toEqual([repo])
  })

  test("githubPullRequestList lists the user's own PRs unless asked for review requests", async () => {
    const repo = uniqueRepo()
    const folder = cloneOf(httpsUrl(repo)).dir
    fakeGh([{ args: [Q.light], json: lightReply([]) }])

    await host.rpc.githubPullRequestList({ directories: [folder], only: "other" }, host.signal())
    await host.rpc.githubPullRequestList({ directories: [folder, "relative"], only: "requested" }, host.signal())

    expect(ghCalls().map((call) => argValue(call.args, "q"))).toEqual([
      `is:pr is:open author:@me repo:${repo}`,
      `is:pr is:open draft:false review-requested:@me repo:${repo}`,
    ])
  })
})
