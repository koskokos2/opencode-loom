import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import { fakeGh, ghCalls, resetGh, type GhRule } from "../../support/fake-gh"
import { createRepo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { SprintPullRequest, SprintPullRequests } from "../../support/seams"
import { fakeLinear, fakeSessions, issue, prUrl, resetLinear, server, sprintLinear, type FakeLinear } from "./helpers"

beforeEach(resetLinear)
afterEach(resetGh)

// GitHub remembers merged PRs and recently seen open ones for the whole process, so every test uses its own repos.
let repos = 0
const newRepo = () => `acme/sprint-${repos++}`

const prNode = (repo: string, number: number, state: "OPEN" | "MERGED" | "CLOSED" = "OPEN") => ({
  id: `PR_${repo}_${number}`,
  number,
  title: `Change ${number}`,
  url: prUrl(repo, number),
  isDraft: false,
  updatedAt: "2026-01-02T00:00:00Z",
  headRefName: `feature-${number}`,
  baseRefName: "main",
  isCrossRepository: false,
  author: { login: "alice" },
  repository: { nameWithOwner: repo },
  comments: { totalCount: 1 },
  reviewThreads: { nodes: [{ isResolved: false, comments: { totalCount: 2 } }] },
  state,
})

const expectedPr = (repo: string, number: number): SprintPullRequest => ({
  repo,
  number,
  title: `Change ${number}`,
  url: prUrl(repo, number),
  draft: false,
  branch: `feature-${number}`,
  base: "main",
  fork: false,
  updated: Date.parse("2026-01-02T00:00:00Z"),
  review: "",
  checks: "",
  comments: 3,
  unresolved: 1,
  author: "alice",
  id: `PR_${repo}_${number}`,
  state: "open",
})

/** `renamed` lists the repos that GitHub also answers to by an old name, as old to current. */
const byRefRule = (nodes: ReturnType<typeof prNode>[], renamed: Record<string, string> = {}): GhRule => ({
  args: ["api", "graphql", "/pullRequest\\(number/"],
  byRef: Object.fromEntries(
    nodes.flatMap((node) => {
      const { nameWithOwner } = node.repository
      const old = Object.keys(renamed).filter((name) => renamed[name] === nameWithOwner)
      return [nameWithOwner, ...old].map((repo) => [`${repo}#${node.number}`, node])
    }),
  ),
})

const prLookups = () => ghCalls().filter((call) => call.args.some((arg) => /pullRequest\(number/.test(arg)))

async function pluginFor(linear: FakeLinear) {
  return startPlugin({ toolList: async () => linear.tools(), extra: { session: fakeSessions() } })
}

async function ask(host: PluginHost, input: Record<string, unknown> = {}) {
  return (await host.rpc.linearSprintPrs({ directories: [], ...input }, host.signal())) as SprintPullRequests
}

/** Asks with `poll` until the Linear side has finished loading. */
async function settledPrs(host: PluginHost, input: Record<string, unknown> = {}) {
  for (let i = 0; i < 500; i++) {
    const result = await ask(host, { ...input, poll: true })
    if (!result.refreshing) return result
    await Bun.sleep(2)
  }
  throw new Error("The sprint list did not finish loading")
}

describe("linearSprintPrs", () => {
  test("polling stops when registration stalls or the server is disabled, and a new visit can retry", async () => {
    let status = "pending"
    const host = await startPlugin({ mcp: { list: async () => [server({ status: { status } })] } })
    const start = Date.now()
    try {
      setSystemTime(start)
      expect((await ask(host)).refreshing).toBe(true)
      setSystemTime(start + 16_000)
      expect((await ask(host, { poll: true })).refreshing).toBeUndefined()
      expect((await ask(host)).refreshing).toBe(true)
      status = "disabled"
      expect((await ask(host, { poll: true })).refreshing).toBeUndefined()
      status = "needs_auth"
      expect(await ask(host)).toMatchObject({ status: "needs-auth" })
    } finally {
      setSystemTime()
      await host.dispose()
    }
  })

  test("startup misses and partial registration do not hide tools on the next Sprint poll", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    linear.prefix = "tracker_"
    linear.attachments = { "WEB-1": [prUrl(repo, 42)] }
    fakeGh([byRefRule([prNode(repo, 42)])])
    const session = fakeSessions()
    let registered = 0
    let reads = 0
    const host = await startPlugin({
      toolList: async () => {
        reads++
        return linear.tools().slice(0, registered)
      },
      mcp: {
        list: async () => [
          server({ name: "tracker", title: "Linear", status: { status: registered === 4 ? "connected" : "pending" } }),
        ],
      },
      extra: { session },
    })
    const start = Date.now()
    try {
      setSystemTime(start)
      const first = await ask(host)
      expect(first.status).toBe("unavailable")
      // The host validates optional properties before JSON serialization.
      expect(first).not.toHaveProperty("message")
      registered = 3
      setSystemTime(start + 500)
      await Promise.all(Array.from({ length: 8 }, () => host.rpc.linearAvailable({}, host.signal())))
      expect(session.created).toHaveLength(0)
      registered = 4
      setSystemTime(start + 1_000)
      const result = await settledPrs(host)
      expect(result.status).toBe("ok")
      expect(result.tickets[0]?.prs).toEqual([expectedPr(repo, 42)])
      expect(first.refreshing).toBe(true)
      expect(await host.rpc.linearTeams({}, host.signal())).toMatchObject({ status: "ok" })
      expect(session.created).toHaveLength(1)
      expect(reads).toBe(3)
    } finally {
      setSystemTime()
    }
  })

  test("lists each ticket with its open PRs and the folders checked out from each repo", async () => {
    const web = newRepo()
    const api = newRepo()
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [prUrl(web, 1), prUrl(web, 2)]
    linear.attachments["WEB-4"] = [prUrl(web, 3)]
    linear.attachments["API-1"] = [prUrl(api, 4)]
    fakeGh([byRefRule([prNode(web, 1), prNode(web, 2, "MERGED"), prNode(web, 3, "CLOSED"), prNode(api, 4)])])
    const checkout = createRepo({ name: "web" })
    checkout.git("remote", "add", "origin", `https://github.com/${web}.git`)
    const plain = createRepo({ name: "plain" })
    const host = await pluginFor(linear)
    const directories = [checkout.dir, plain.dir, "relative/web"]

    const first = await ask(host, { directories })
    expect(first).toMatchObject({ status: "ok", tickets: [], refreshing: true, folders: { [web]: [checkout.dir] } })
    const result = await settledPrs(host, { directories })
    expect(result.cycles.map((cycle) => cycle.team)).toEqual(["WEB", "API"])
    expect(result.folders).toEqual({ [web]: [checkout.dir] })
    // WEB-4's only PR is closed, so it drops out; WEB-1 keeps only its open PR.
    expect(result.tickets.map((ticket) => [ticket.id, ticket.prs.map((pr) => pr.number)])).toEqual([
      ["WEB-1", [1]],
      ["API-1", [4]],
    ])
    expect(result.tickets[0]).toEqual({
      id: "WEB-1",
      title: "Ticket WEB-1",
      url: "https://linear.app/acme/issue/WEB-1",
      status: "In Progress",
      statusType: "started",
      assignee: "alice",
      team: "WEB",
      prs: [expectedPr(web, 1)],
    })
    expect(result.at).toEqual(expect.any(Number))
    expect(result).not.toHaveProperty("refreshError")
  })

  test("asks GitHub for every linked PR in one batch, by owner, name and number", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [prUrl(repo, 11)]
    linear.attachments["WEB-4"] = [prUrl(repo, 12)]
    linear.attachments["API-1"] = [prUrl(repo, 11)]
    fakeGh([byRefRule([prNode(repo, 11), prNode(repo, 12)])])
    const host = await pluginFor(linear)
    const result = await settledPrs(host)
    expect(result.tickets.map((ticket) => ticket.id)).toEqual(["WEB-1", "WEB-4", "API-1"])
    const calls = prLookups()
    const last = calls.at(-1)!.args
    const [owner, name] = repo.split("/")
    expect(last).toEqual(
      expect.arrayContaining(["-f", `o0=${owner}`, `r0=${name}`, "-F", "n0=11", `o1=${owner}`, "n1=12"]),
    )
    expect(last.some((arg) => arg.startsWith("n2="))).toBe(false)
  })

  test("a refresh someone asked for sees a changed origin, polls keep the folders read a moment ago", async () => {
    const [before, after] = [newRepo(), newRepo()]
    const checkout = createRepo()
    checkout.git("remote", "add", "origin", `https://github.com/${before}.git`)
    fakeGh([byRefRule([])])
    const host = await pluginFor(sprintLinear())
    const directories = [checkout.dir]
    const start = Date.now()
    try {
      setSystemTime(start)
      expect((await ask(host, { directories })).folders).toEqual({ [before]: directories })
      checkout.git("remote", "set-url", "origin", `https://github.com/${after}.git`)
      setSystemTime(start + 6_000)
      expect((await ask(host, { directories, poll: true })).folders).toEqual({ [before]: directories })
      expect((await ask(host, { directories, force: true })).folders).toEqual({ [after]: directories })
    } finally {
      setSystemTime()
    }
  })

  test("a ticket's links to a renamed repository find its PRs and folders, without asking for its name", async () => {
    const old = newRepo()
    const now = newRepo()
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [prUrl(old, 51), prUrl(now, 51), prUrl(old, 52)]
    linear.attachments["WEB-4"] = [prUrl(old, 53)]
    linear.attachments["API-1"] = [prUrl(old, 54)]
    const nodes = [prNode(now, 51), prNode(now, 52), prNode(now, 53, "MERGED"), prNode(now, 54)]
    fakeGh([byRefRule(nodes, { [old]: now })])
    const checkout = createRepo({ name: "renamed" })
    checkout.git("remote", "add", "origin", `https://github.com/${old}.git`)
    const host = await pluginFor(linear)
    const result = await settledPrs(host, { directories: [checkout.dir] })
    expect(result.tickets.map((ticket) => [ticket.id, ticket.prs.map((pr) => pr.number)])).toEqual([
      ["WEB-1", [51, 52]],
      ["API-1", [54]],
    ])
    expect(result.tickets[0].prs[0]).toEqual(expectedPr(now, 51))
    expect(result.folders).toEqual({ [now]: [checkout.dir], [old]: [checkout.dir] })
    expect(ghCalls()).toHaveLength(prLookups().length)

    // Polls reuse them, and a merged one is never looked up again, by the old name too.
    const before = prLookups().length
    expect((await ask(host, { poll: true })).tickets).toHaveLength(2)
    expect(prLookups()).toHaveLength(before)
    await ask(host)
    expect(prLookups().at(-1)!.args).not.toContain("n0=53")
    expect(
      prLookups()
        .at(-1)!
        .args.some((arg) => arg.startsWith("n3=")),
    ).toBe(false)
  })

  test("a clone that still has a renamed repository's old name matches links with the new one", async () => {
    const old = newRepo()
    const now = newRepo()
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [prUrl(now, 61)]
    linear.attachments["WEB-4"] = [prUrl(now, 62)]
    linear.attachments["API-1"] = []
    const names = { args: ["/^query=query \\{ r0: repository/"], json: { data: { r0: { nameWithOwner: now } } } }
    fakeGh([names, byRefRule([prNode(now, 61), prNode(now, 62)])])
    const checkout = createRepo({ name: "old-clone" })
    checkout.git("remote", "add", "origin", `https://github.com/${old}.git`)
    const host = await pluginFor(linear)
    const directories = [checkout.dir]
    const result = await settledPrs(host, { directories })
    expect(result.folders[now]).toEqual(directories)
    await ask(host, { directories })
    // One question covers every folder, however many tickets and polls there are.
    expect(ghCalls().length - prLookups().length).toBe(1)
  })

  test("polls reuse the open PRs just looked up, and merged ones are never looked up again", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [prUrl(repo, 21), prUrl(repo, 22)]
    linear.attachments["WEB-4"] = []
    linear.attachments["API-1"] = []
    fakeGh([byRefRule([prNode(repo, 21), prNode(repo, 22, "MERGED")])])
    const host = await pluginFor(linear)
    await settledPrs(host)
    const before = prLookups().length
    expect((await ask(host, { poll: true })).tickets.map((ticket) => ticket.id)).toEqual(["WEB-1"])
    expect(prLookups()).toHaveLength(before)
    await ask(host)
    const again = prLookups().slice(before)
    expect(again).toHaveLength(1)
    expect(again[0].args).toContain("n0=21")
    expect(again[0].args.some((arg) => arg.startsWith("n1="))).toBe(false)
  })

  test("passes Linear's status on when the sprint can't be read", async () => {
    const host = await startPlugin()
    expect(await ask(host, { directories: ["relative"] })).toEqual({
      status: "unavailable",
      cycles: [],
      tickets: [],
      folders: {},
    })
    const waiting = await startPlugin({ mcp: { list: async () => [server({ status: { status: "needs_auth" } })] } })
    expect(await ask(waiting)).toMatchObject({ status: "needs-auth", tickets: [] })
    const linear = sprintLinear()
    linear.user = new Error("Linear is down")
    expect(await ask(await pluginFor(linear))).toEqual({
      status: "error",
      message: "Linear is down",
      cycles: [],
      tickets: [],
      folders: {},
    })
  })

  test("keeps the cycles but lists no tickets when GitHub can't be asked", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [prUrl(repo, 31)]
    fakeGh([{ args: ["api", "graphql"], code: 1, stderr: "To get started with GitHub CLI, please run: gh auth login" }])
    const result = await settledPrs(await pluginFor(linear))
    expect(result).toMatchObject({ status: "logged-out", tickets: [], at: expect.any(Number) })
    expect(result).not.toHaveProperty("refreshing")
    expect(result.cycles.map((cycle) => cycle.team)).toEqual(["WEB", "API"])
    expect(result.message).toContain("gh auth login")
  })

  test("a merged PR already known doesn't pass off a complete failure as an empty Sprint", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    linear.attachments = { "WEB-1": [prUrl(repo, 1), prUrl(repo, 2)], "WEB-4": [prUrl(repo, 3)] }
    const working = byRefRule([prNode(repo, 1), prNode(repo, 2, "MERGED"), prNode(repo, 3)])
    fakeGh([working])
    const host = await pluginFor(linear)
    expect((await settledPrs(host)).tickets).toHaveLength(2)
    for (const [stderr, status, message] of [
      ["gh: HTTP 502", "error", "gh: HTTP 502"],
      ["gh: API rate limit exceeded", "error", "gh: API rate limit exceeded"],
      ["gh: Bad credentials (HTTP 401)", "logged-out", expect.stringContaining("gh auth login")],
    ] as const) {
      fakeGh([{ args: ["api", "graphql"], code: 1, stderr }])
      expect(await ask(host)).toMatchObject({ status, message, tickets: [] })
    }
    fakeGh([working])
    const back = await ask(host)
    expect(back.tickets).toHaveLength(2)
    expect(back).not.toHaveProperty("refreshError")
  })

  test("when only some lookups fail, their PRs stay as last seen and the list says so", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    const numbers = Array.from({ length: 30 }, (_, i) => i + 1)
    linear.attachments = { "WEB-1": numbers.slice(0, 25).map((n) => prUrl(repo, n)) }
    linear.attachments["WEB-4"] = numbers.slice(25).map((n) => prUrl(repo, n))
    const nodes = numbers.map((number) => prNode(repo, number))
    const broken = { args: ["/^n0=26$/"], code: 1, stderr: "gh: HTTP 502" }
    const listed = (result: SprintPullRequests) => result.tickets.map(({ id, prs }) => [id, prs.length])

    // Nothing was seen of the second lookup yet.
    fakeGh([broken, byRefRule(nodes)])
    const host = await pluginFor(linear)
    const first = await settledPrs(host)
    expect(first).toMatchObject({ status: "ok", refreshError: "gh: HTTP 502" })
    expect(listed(first)).toEqual([["WEB-1", 25]])

    fakeGh([byRefRule(nodes)])
    expect(listed(await ask(host))).toEqual([
      ["WEB-1", 25],
      ["WEB-4", 5],
    ])
    // The first lookup answers without PR 1, which is gone.
    fakeGh([broken, byRefRule(nodes.slice(1))])
    const partial = await ask(host)
    expect(partial).toMatchObject({ status: "ok", refreshError: "gh: HTTP 502" })
    expect(listed(partial)).toEqual([
      ["WEB-1", 24],
      ["WEB-4", 5],
    ])
  })

  test("a lookup that ran out of time for some PRs keeps those, and drops the ones GitHub can't find", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    linear.attachments = { "WEB-1": [prUrl(repo, 1), prUrl(repo, 2), prUrl(repo, 3)] }
    fakeGh([byRefRule([1, 2, 3].map((number) => prNode(repo, number)))])
    const host = await pluginFor(linear)
    await settledPrs(host)
    const answer = (p0: unknown, errors: unknown[]) =>
      fakeGh([
        {
          args: ["api", "graphql"],
          code: 1,
          stderr: "gh: Something went wrong",
          json: { data: { p0: { pullRequest: p0 }, p1: { pullRequest: null }, p2: null }, errors },
        },
      ])
    const slow = { message: "Something went wrong", path: ["p1", "pullRequest"] }
    const gone = { type: "NOT_FOUND", message: "Could not resolve", path: ["p2"] }
    answer(prNode(repo, 1), [slow, gone])
    const result = await ask(host)
    expect(result.refreshError).toBe("gh: Something went wrong")
    expect(result.tickets[0].prs.map((pr) => pr.number).sort((a, b) => a - b)).toEqual([1, 2])

    answer(prNode(repo, 1), [{ message: "Something went wrong" }, gone])
    expect((await ask(host)).tickets[0].prs.map((pr) => pr.number).sort((a, b) => a - b)).toEqual([1, 2])

    answer(prNode(repo, 1), [{ ...gone, path: ["p1", "pullRequest"] }, gone])
    const settled = await ask(host)
    expect(settled).not.toHaveProperty("refreshError")
    expect(settled.tickets[0].prs.map((pr) => pr.number)).toEqual([1])
  })

  test("says Linear is still loading when GitHub can't be asked", async () => {
    const repo = newRepo()
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [prUrl(repo, 32)]
    fakeGh([{ args: ["api", "graphql"], code: 1, stderr: "HTTP 502" }])
    const host = await pluginFor(linear)
    await settledPrs(host)
    const refreshing = await ask(host, { force: true })
    expect(refreshing).toMatchObject({ status: "error", refreshing: true, at: expect.any(Number) })
    expect((await settledPrs(host)).refreshing).toBeUndefined()
  })

  test("hidden teams and a refresh error are passed through", async () => {
    const repo = newRepo()
    const linear = fakeLinear()
    linear.user = sprintLinear().user
    Object.assign(linear.cycles, sprintLinear().cycles)
    linear.issues["team-web"] = [{ issues: [issue("WEB-1", { teamId: "team-web" })] }]
    linear.attachments["WEB-1"] = [prUrl(repo, 41)]
    fakeGh([byRefRule([prNode(repo, 41)])])
    const host = await pluginFor(linear)
    const hidden = await settledPrs(host, { hiddenTeams: ["team-api"] })
    expect(hidden.cycles.map((cycle) => cycle.team)).toEqual(["WEB"])
    expect(hidden.tickets.map((ticket) => ticket.id)).toEqual(["WEB-1"])

    linear.issues["team-web"] = new Error("Rate limited")
    expect(await ask(host, { hiddenTeams: ["team-api"], force: true })).toMatchObject({ refreshing: true })
    const failed = await settledPrs(host, { hiddenTeams: ["team-api"] })
    expect(failed).toMatchObject({ status: "ok", refreshError: "Rate limited" })
    expect(failed.tickets.map((ticket) => ticket.id)).toEqual(["WEB-1"])
  })
})
