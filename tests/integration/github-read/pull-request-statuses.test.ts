import { afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery, resetGh } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { pullRequestsByRef, pullRequestStatuses, type PullRequestStatuses } from "../../support/seams"
import { argValue, listNode, LOGGED_OUT, Q, uniqueRepo } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => resetGh())

const idsOf = (args: string[]) => args.filter((arg) => arg.startsWith("ids[]=")).map((arg) => arg.slice(6))
const statusNode = (id: string, review: string | null, checks: string | null, mergeStateStatus?: string) => ({
  id,
  reviewDecision: review,
  ...(mergeStateStatus ? { mergeStateStatus } : {}),
  commits: { nodes: checks ? [{ commit: { statusCheckRollup: { state: checks } } }] : [] },
})

describe("pullRequestStatuses", () => {
  test("reads review decisions and checks by id, leaving out ids GitHub couldn't resolve", async () => {
    fakeGh([
      {
        args: [Q.statuses],
        json: { data: { nodes: [statusNode("PR_a", "APPROVED", "SUCCESS"), statusNode("PR_b", null, null), null] } },
      },
    ])

    const result = await pullRequestStatuses(["PR_a", "PR_b", "PR_gone", "PR_a"])

    expect(result).toEqual({
      status: "ok",
      statuses: { PR_a: { review: "APPROVED", checks: "SUCCESS" }, PR_b: { review: "", checks: "" } },
    })
    const [call] = ghCalls()
    expect(idsOf(call.args)).toEqual(["PR_a", "PR_b", "PR_gone"])
    expect(call.args[call.args.indexOf("ids[]=PR_a") - 1]).toBe("-f")
    expect(graphqlQuery(call)).not.toContain("mergeStateStatus")
  })

  test("keeps the statuses GitHub sent when it refuses one of the pull requests", async () => {
    fakeGh([
      {
        args: [Q.statuses],
        json: {
          data: { nodes: [statusNode("PR_a", "APPROVED", "SUCCESS"), null] },
          errors: [{ type: "FORBIDDEN", path: ["nodes", 1] }],
        },
        code: 1,
      },
    ])
    expect(await pullRequestStatuses(["PR_a", "PR_b"])).toEqual({
      status: "ok",
      statuses: { PR_a: { review: "APPROVED", checks: "SUCCESS" } },
    })
  })

  test("adds the merge state when asked", async () => {
    fakeGh([
      {
        args: [Q.statuses],
        json: {
          data: {
            nodes: [statusNode("PR_a", "REVIEW_REQUIRED", "PENDING", "BLOCKED"), statusNode("PR_b", null, null)],
          },
        },
      },
    ])

    const result = await pullRequestStatuses(["PR_a", "PR_b"], true)

    expect(result.statuses).toEqual({
      PR_a: { review: "REVIEW_REQUIRED", checks: "PENDING", mergeState: "BLOCKED" },
      PR_b: { review: "", checks: "", mergeState: "" },
    })
    expect(graphqlQuery(ghCalls()[0])).toContain("mergeStateStatus")
  })

  test("asks in batches of five, for at most 100 ids", async () => {
    fakeGh([{ args: [Q.statuses], json: { data: { nodes: [] } } }])
    const ids = Array.from({ length: 105 }, (_, i) => `PR_${i}`)

    await pullRequestStatuses(ids)

    const batches = ghCalls().map((call) => idsOf(call.args))
    expect(batches).toHaveLength(20)
    expect(batches.every((batch) => batch.length === 5)).toBe(true)
    expect(batches.flat().sort()).toEqual(ids.slice(0, 100).sort())
  })

  test("returns what loaded when only some batches fail", async () => {
    fakeGh([
      { args: [Q.statuses, "ids[]=PR_6"], stderr: "HTTP 502", code: 1 },
      { args: [Q.statuses, "ids[]=PR_1"], json: { data: { nodes: [statusNode("PR_1", "APPROVED", "SUCCESS")] } } },
    ])
    const result = await pullRequestStatuses(["PR_1", "PR_2", "PR_3", "PR_4", "PR_5", "PR_6"])
    expect(result).toEqual({ status: "ok", statuses: { PR_1: { review: "APPROVED", checks: "SUCCESS" } } })
  })

  test("reports a failure when nothing loaded", async () => {
    fakeGh([{ args: [Q.statuses], stderr: LOGGED_OUT, stdout: "", code: 4 }])
    expect(await pullRequestStatuses(["PR_1"])).toEqual({ status: "error", message: LOGGED_OUT, statuses: {} })
  })

  test("asks nothing for no ids", async () => {
    expect(await pullRequestStatuses([])).toEqual({ status: "ok", statuses: {} })
    expect(ghCalls()).toEqual([])
  })

  test("githubPullRequestStatuses passes the ids and the merge flag through", async () => {
    fakeGh([{ args: [Q.statuses], json: { data: { nodes: [statusNode("PR_x", null, "FAILURE", "DIRTY")] } } }])
    const result = (await host.rpc.githubPullRequestStatuses(
      { ids: ["PR_x"], merge: true },
      host.signal(),
    )) as PullRequestStatuses
    expect(result.statuses).toEqual({ PR_x: { review: "", checks: "FAILURE", mergeState: "DIRTY" } })
  })
})

const refNode = (repo: string, number: number, state: string, overrides: Record<string, unknown> = {}) => {
  const { reviewDecision: _review, commits: _commits, ...node } = listNode(repo, number, overrides)
  return { ...node, state }
}

describe("pullRequestsByRef", () => {
  test("looks PRs up by repo and number in one aliased query", async () => {
    const web = uniqueRepo("web")
    const api = uniqueRepo("api")
    fakeGh([
      {
        args: [Q.byRef],
        json: {
          data: {
            p0: { pullRequest: refNode(web, 1, "OPEN") },
            p1: {
              pullRequest: refNode(api, 2, "MERGED", {
                reviewThreads: { nodes: [{ isResolved: false, comments: { totalCount: 1 } }] },
              }),
            },
            p2: { pullRequest: refNode(web, 3, "CLOSED") },
            p3: null,
          },
        },
      },
    ])

    const result = await pullRequestsByRef([
      { repo: web, number: 1 },
      { repo: api, number: 2 },
      { repo: web, number: 3 },
      { repo: web, number: 404 },
    ])

    expect(result.status).toBe("ok")
    expect(result.prs.map((pr) => [pr.repo, pr.number, pr.state])).toEqual([
      [web, 1, "open"],
      [api, 2, "merged"],
      [web, 3, "closed"],
    ])
    expect(result.prs[1]).toMatchObject({ review: "", checks: "", unresolved: 1, id: "PR_2", author: "alice" })
    expect(ghCalls()).toHaveLength(1)
    const args = ghCalls()[0].args
    const [owner, name] = web.split("/")
    expect([argValue(args, "o0"), argValue(args, "r0"), argValue(args, "n0")]).toEqual([owner, name, "1"])
    expect(args[args.indexOf("n0=1") - 1]).toBe("-F")
    expect(argValue(args, "n3")).toBe("404")
    expect(argValue(args, "n4")).toBeUndefined()
  })

  test("asks once for refs that differ only in case, as the last one spells it", async () => {
    const repo = uniqueRepo()
    fakeGh([{ args: [Q.byRef], json: { data: { p0: { pullRequest: refNode(repo, 1, "OPEN") } } } }])
    const result = await pullRequestsByRef([
      { repo, number: 1 },
      { repo: repo.toUpperCase(), number: 1 },
    ])
    expect(result.prs).toHaveLength(1)
    const args = ghCalls()[0].args
    expect([argValue(args, "o0"), argValue(args, "r0"), argValue(args, "n1")]).toEqual([
      ...repo.toUpperCase().split("/"),
      undefined,
    ])
  })

  test("looks merged PRs up only once", async () => {
    const repo = uniqueRepo()
    fakeGh([
      {
        args: [Q.byRef],
        json: {
          data: { p0: { pullRequest: refNode(repo, 1, "MERGED") }, p1: { pullRequest: refNode(repo, 2, "OPEN") } },
        },
      },
    ])
    await pullRequestsByRef([
      { repo, number: 1 },
      { repo, number: 2 },
    ])

    fakeGh([
      { args: [Q.byRef], json: { data: { p0: { pullRequest: refNode(repo, 2, "OPEN", { title: "Renamed" }) } } } },
    ])
    const again = await pullRequestsByRef([
      { repo, number: 1 },
      { repo, number: 2 },
    ])

    expect(again.prs.map((pr) => [pr.number, pr.state, pr.title])).toEqual([
      [1, "merged", "Change 1"],
      [2, "open", "Renamed"],
    ])
    expect(ghCalls()).toHaveLength(1)
    expect(argValue(ghCalls()[0].args, "n0")).toBe("2")
  })

  test("repeat requests look a closed PR up again after five minutes, others at once, so a reopened one comes back", async () => {
    const repo = uniqueRepo()
    const read = async (state: "OPEN" | "CLOSED", reuse = true) => {
      fakeGh([{ args: [Q.byRef], json: { data: { p0: { pullRequest: refNode(repo, 6, state) } } } }])
      const { prs } = await pullRequestsByRef([{ repo, number: 6 }], reuse)
      return [prs[0].state, ghCalls().length]
    }
    const start = Date.now()
    try {
      setSystemTime(start)
      expect(await read("CLOSED")).toEqual(["closed", 1])
      setSystemTime(start + 4 * 60_000)
      expect(await read("OPEN")).toEqual(["closed", 0])
      expect(await read("OPEN", false)).toEqual(["open", 1])
      expect(await read("CLOSED", false)).toEqual(["closed", 1])
      setSystemTime(start + 9 * 60_000)
      expect(await read("OPEN")).toEqual(["open", 1])
    } finally {
      setSystemTime()
    }
  })

  test("reuses open PRs from the last minute only when asked", async () => {
    const repo = uniqueRepo()
    fakeGh([{ args: [Q.byRef], json: { data: { p0: { pullRequest: refNode(repo, 5, "OPEN") } } } }])
    await pullRequestsByRef([{ repo, number: 5 }])

    fakeGh([])
    const reused = await pullRequestsByRef([{ repo, number: 5 }], true)
    expect(reused).toEqual({ status: "ok", prs: [expect.objectContaining({ number: 5, state: "open" })] })
    expect(ghCalls()).toEqual([])

    const realNow = Date.now
    const later = realNow() + 61_000
    Date.now = () => later
    try {
      fakeGh([{ args: [Q.byRef], json: { data: { p0: { pullRequest: refNode(repo, 5, "OPEN") } } } }])
      await pullRequestsByRef([{ repo, number: 5 }], true)
      expect(ghCalls()).toHaveLength(1)
    } finally {
      Date.now = realNow
    }

    fakeGh([{ args: [Q.byRef], json: { data: { p0: { pullRequest: refNode(repo, 5, "OPEN") } } } }])
    await pullRequestsByRef([{ repo, number: 5 }])
    expect(ghCalls()).toHaveLength(1)
  })

  test("asks in batches of 25", async () => {
    const repo = uniqueRepo()
    fakeGh([{ args: [Q.byRef], json: { data: {} } }])
    await pullRequestsByRef(Array.from({ length: 26 }, (_, i) => ({ repo, number: i + 1 })))
    const calls = ghCalls()
    expect(calls).toHaveLength(2)
    expect(calls.map((call) => call.args.filter((arg) => /^n\d+=/.test(arg)).length).sort((a, b) => a - b)).toEqual([
      1, 25,
    ])
  })

  test("keeps the PRs that resolved beside errors for the ones that didn't", async () => {
    const repo = uniqueRepo()
    fakeGh([
      {
        args: [Q.byRef],
        stdout: JSON.stringify({
          data: { p0: { pullRequest: refNode(repo, 1, "OPEN") }, p1: null },
          errors: [{ type: "NOT_FOUND", path: ["p1"] }],
        }),
        stderr: "gh: Could not resolve to a Repository",
        code: 1,
      },
    ])
    const result = await pullRequestsByRef([
      { repo, number: 1 },
      { repo: uniqueRepo("gone"), number: 2 },
    ])
    expect(result).toEqual({ status: "ok", prs: [expect.objectContaining({ number: 1 })] })
  })

  test("reports a logged-out gh when nothing loaded", async () => {
    fakeGh([{ args: [Q.byRef], stderr: LOGGED_OUT, code: 4 }])
    expect(await pullRequestsByRef([{ repo: uniqueRepo(), number: 1 }])).toEqual({
      status: "logged-out",
      message: "Sign in to the GitHub CLI with gh auth login to list pull requests.",
      prs: [],
    })
  })

  test("reports other failures when nothing loaded", async () => {
    fakeGh([{ args: [Q.byRef], stdout: "not json", code: 0 }])
    expect(await pullRequestsByRef([{ repo: uniqueRepo(), number: 1 }])).toEqual({
      status: "error",
      message: "Unexpected response from GitHub CLI",
      prs: [],
    })
  })

  test("asks nothing for no refs", async () => {
    expect(await pullRequestsByRef([])).toEqual({ status: "ok", prs: [] })
    expect(ghCalls()).toEqual([])
  })
})
