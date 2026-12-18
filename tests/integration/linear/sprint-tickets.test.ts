import { beforeEach, describe, expect, test } from "bun:test"
import { linearSprint, type LinearSprint, type LinearTicket } from "../../support/seams"
import {
  FUTURE,
  fakeLinear,
  issue,
  linearHost,
  prUrl,
  resetLinear,
  server,
  settled,
  sprintLinear,
  team,
  useClock,
  type FakeLinear,
} from "./helpers"

const clock = useClock()
beforeEach(async () => {
  clock.reset()
  await resetLinear()
})

const HOUR = 60 * 60_000

const tickets = (result: LinearSprint) => (result.status === "ok" ? result.tickets : [])
const ticketIds = (result: LinearSprint) => tickets(result).map((ticket) => `${ticket.team}:${ticket.id}`)

async function load(linear: FakeLinear, hidden: string[] = []) {
  const { ctx } = linearHost({ linear })
  const first = await linearSprint(ctx, false, hidden)
  return { ctx, first, final: await settled(ctx, hidden) }
}

describe("the sprint's tickets", () => {
  test("a sign-in during an old account's team lookup isolates the new refresh and its cache", async () => {
    const old = sprintLinear()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const tools = old.tools()
    old.tools = () =>
      tools.map((tool) =>
        tool.id.endsWith("_get_user")
          ? {
              ...tool,
              execute: async (...args: Parameters<typeof tool.execute>) => {
                started.resolve()
                await release.promise
                return tool.execute(...args)
              },
            }
          : tool,
      )
    const previous = linearSprint(linearHost({ linear: old }).ctx)
    await started.promise
    await resetLinear()
    const next = fakeLinear()
    next.user = { name: "Demo", teams: [team("NEW")] }
    const current = linearHost({ linear: next }).ctx
    const reading = linearSprint(current)
    release.resolve()
    await previous
    await reading
    expect(next.called("get_user")).toHaveLength(1)
    expect(ticketIds(await settled(current))).toEqual([])
    expect(next.called("list_cycles").map((call) => call.input.teamId)).toEqual(["team-new"])
  })

  test("answers with the current cycles first, then fills in tickets as their PR links arrive", async () => {
    const linear = sprintLinear()
    const before = Date.now()
    const { first, final } = await load(linear)
    const cycles = [
      { team: "WEB", name: "Cycle 7", endsAt: Date.parse(FUTURE) },
      { team: "API", name: "Hardening", endsAt: Date.parse(FUTURE) },
    ]
    expect(first).toEqual({ status: "ok", cycles, tickets: [], at: expect.any(Number), refreshing: true })
    const at = first.status === "ok" ? first.at : 0
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(Date.now())
    const ticket = (id: string, fields: Partial<LinearTicket>): LinearTicket => ({
      id,
      title: `Ticket ${id}`,
      url: `https://linear.app/acme/issue/${id}`,
      status: "In Progress",
      statusType: "started",
      team: "WEB",
      prs: [],
      ...fields,
    })
    expect(final).toEqual({
      status: "ok",
      cycles,
      tickets: [
        ticket("WEB-1", { assignee: "alice", prs: [{ repo: "acme/web", number: 7, url: prUrl("acme/web", 7) }] }),
        ticket("WEB-4", { prs: [{ repo: "acme/web", number: 8, url: prUrl("acme/web", 8) }] }),
        ticket("API-1", {
          assignee: "bob",
          team: "API",
          prs: [{ repo: "acme/api", number: 3, url: prUrl("acme/api", 3) }],
        }),
      ],
      at,
      refreshing: false,
    })
    expect(tickets(final)[1]).not.toHaveProperty("assignee")
  })

  test("asks Linear only for in-progress tickets of each current cycle, and looks up links only for those", async () => {
    const linear = sprintLinear()
    await load(linear)
    expect(linear.called("list_issues").map((call) => call.input)).toEqual(
      [
        ["team-web", "cycle-web"],
        ["team-api", "cycle-api"],
      ].map(([teamID, cycleID]) => ({
        team: teamID,
        cycle: cycleID,
        state: "started",
        limit: 250,
        fields: ["id", "title", "url", "status", "statusType", "assignee", "updatedAt", "teamId"],
      })),
    )
    expect(linear.called("get_issue").map((call) => call.input.id)).toEqual(["WEB-1", "WEB-2", "WEB-4", "API-1"])
  })

  test("each linked PR is listed once, by its plain URL, and other links are ignored", async () => {
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = [
      `${prUrl("acme/web", 7)}#discussion_r1`,
      prUrl("ACME/web", 7),
      "https://linear.app/acme/issue/WEB-9",
      `${prUrl("acme/api", 3)}/files`,
      "https://github.com/acme/web/issues/4",
      "",
    ]
    const { final } = await load(linear)
    expect(tickets(final).find((ticket) => ticket.id === "WEB-1")?.prs).toEqual([
      { repo: "acme/web", number: 7, url: prUrl("acme/web", 7) },
      { repo: "acme/api", number: 3, url: prUrl("acme/api", 3) },
    ])
  })

  test("teams without a current cycle are left out", async () => {
    const linear = sprintLinear()
    linear.cycles["team-api"] = []
    const { final } = await load(linear)
    expect(final.status === "ok" && final.cycles.map((cycle) => cycle.team)).toEqual(["WEB"])
    expect(ticketIds(final)).toEqual(["WEB:WEB-1", "WEB:WEB-4"])
    expect(linear.called("list_issues").map((call) => call.input.team)).toEqual(["team-web"])
  })

  test("a cycle's tickets are read a page at a time, at most four pages", async () => {
    const linear = sprintLinear()
    linear.issues["team-web"] = Array.from({ length: 6 }, (_, page) => ({
      issues: [issue(`WEB-${page + 10}`, { teamId: "team-web" })],
      hasNextPage: true,
      cursor: `page-${page + 1}`,
    }))
    for (let page = 0; page < 6; page++) linear.attachments[`WEB-${page + 10}`] = [prUrl("acme/web", page + 10)]
    const { final } = await load(linear)
    const pages = linear.called("list_issues").filter((call) => call.input.team === "team-web")
    expect(pages.map((call) => call.input.cursor)).toEqual([undefined, "page-1", "page-2", "page-3"])
    expect(ticketIds(final).filter((id) => id.startsWith("WEB"))).toEqual([
      "WEB:WEB-10",
      "WEB:WEB-11",
      "WEB:WEB-12",
      "WEB:WEB-13",
    ])
  })

  test("paging stops when Linear gives no cursor for the next page", async () => {
    const linear = sprintLinear()
    linear.issues["team-web"] = [{ issues: [issue("WEB-1", { teamId: "team-web" })], hasNextPage: true }]
    await load(linear)
    expect(linear.called("list_issues").filter((call) => call.input.team === "team-web")).toHaveLength(1)
  })

  test("a ticket whose links can't be read is left out until a later refresh reads them", async () => {
    const linear = sprintLinear()
    linear.attachments["WEB-1"] = new Error("Not found")
    const { ctx, final } = await load(linear)
    expect(ticketIds(final)).toEqual(["WEB:WEB-4", "API:API-1"])
    linear.attachments["WEB-1"] = [prUrl("acme/web", 7)]
    clock.advance(16_000)
    await linearSprint(ctx)
    expect(ticketIds(await settled(ctx))).toEqual(["WEB:WEB-1", "WEB:WEB-4", "API:API-1"])
  })

  test("at most four Linear calls run at once", async () => {
    const linear = sprintLinear()
    const many = Array.from({ length: 12 }, (_, i) => issue(`WEB-${i + 20}`, { teamId: "team-web" }))
    linear.issues["team-web"] = [{ issues: many }]
    for (const item of many) linear.attachments[item.id] = [prUrl("acme/web", 100)]
    linear.delayMs = 3
    const { final } = await load(linear)
    expect(tickets(final)).toHaveLength(13)
    expect(linear.maxInFlight).toBe(4)
  })

  test("reports unavailable without Linear tools, and needs-auth while the server waits for a sign-in", async () => {
    expect(await linearSprint(linearHost({ linear: null }).ctx)).toEqual({ status: "unavailable" })
    const waiting = linearHost({ linear: null, servers: [server({ status: { status: "needs_auth" } })] })
    expect(await linearSprint(waiting.ctx)).toEqual({ status: "needs-auth" })
  })
})

describe("teams", () => {
  test("hidden teams are skipped, and each choice of hidden teams has its own result", async () => {
    const linear = sprintLinear()
    const { ctx, final } = await load(linear, ["team-api"])
    expect(final.status === "ok" && final.cycles.map((cycle) => cycle.team)).toEqual(["WEB"])
    expect(ticketIds(final)).toEqual(["WEB:WEB-1", "WEB:WEB-4"])
    expect(linear.called("list_issues").map((call) => call.input.team)).toEqual(["team-web"])

    await linearSprint(ctx)
    expect(ticketIds(await settled(ctx))).toEqual(["WEB:WEB-1", "WEB:WEB-4", "API:API-1"])
    // The same teams in another order, or named twice, are the same choice.
    const calls = linear.calls.length
    expect(ticketIds(await linearSprint(ctx, false, ["team-api", "team-api"]))).toEqual(["WEB:WEB-1", "WEB:WEB-4"])
    expect(linear.calls.length).toBe(calls)
  })

  test("a ticket listed under several teams counts once, under its own team", async () => {
    const linear = fakeLinear()
    const platform = team("PLAT")
    const mobile = team("MOB")
    linear.user = { name: "Alice", teams: [platform, mobile] }
    linear.cycles[platform.id] = [{ id: "cycle-plat", number: 1, endsAt: FUTURE }]
    linear.cycles[mobile.id] = [{ id: "cycle-mob", number: 2, endsAt: FUTURE }]
    const own = issue("MOB-1", { teamId: mobile.id })
    linear.issues[platform.id] = [
      { issues: [issue("PLAT-1", { teamId: platform.id }), own, issue("EXT-1", { teamId: "team-outside" })] },
    ]
    linear.issues[mobile.id] = [{ issues: [own] }]
    for (const id of ["PLAT-1", "MOB-1", "EXT-1"]) linear.attachments[id] = [prUrl("acme/app", 1)]
    const { final } = await load(linear)
    // A ticket of a team the user isn't in goes under the team whose cycle listed it.
    expect(ticketIds(final)).toEqual(["PLAT:PLAT-1", "MOB:MOB-1", "PLAT:EXT-1"])
    expect(linear.called("get_issue").map((call) => call.input.id)).toEqual(["PLAT-1", "MOB-1", "EXT-1"])
  })

  test("a hidden team's tickets stay hidden when another team's cycle lists them", async () => {
    const linear = fakeLinear()
    const platform = team("PLAT")
    const mobile = team("MOB")
    linear.user = { name: "Alice", teams: [platform, mobile] }
    linear.cycles[platform.id] = [{ id: "cycle-plat", number: 1, endsAt: FUTURE }]
    linear.issues[platform.id] = [
      { issues: [issue("PLAT-1", { teamId: platform.id }), issue("MOB-1", { teamId: mobile.id })] },
    ]
    linear.attachments["PLAT-1"] = [prUrl("acme/app", 1)]
    linear.attachments["MOB-1"] = [prUrl("acme/app", 2)]
    const { final } = await load(linear, [mobile.id])
    expect(ticketIds(final)).toEqual(["PLAT:PLAT-1"])
  })

  test("a sub-team whose tickets the parent's cycle brings isn't queried on its own for six hours", async () => {
    const linear = fakeLinear()
    const parent = team("PLAT")
    const sub = team("CORE")
    linear.user = { name: "Alice", teams: [parent, sub] }
    linear.cycles[parent.id] = [{ id: "cycle-plat", number: 1, endsAt: FUTURE }]
    linear.cycles[sub.id] = [{ id: "cycle-core", number: 1, endsAt: FUTURE }]
    const subTicket = issue("CORE-1", { teamId: sub.id })
    linear.issues[parent.id] = [{ issues: [issue("PLAT-1", { teamId: parent.id }), subTicket] }]
    linear.issues[sub.id] = [{ issues: [subTicket] }]
    linear.attachments["PLAT-1"] = [prUrl("acme/app", 1)]
    linear.attachments["CORE-1"] = [prUrl("acme/app", 2)]
    const { ctx, final } = await load(linear)
    expect(ticketIds(final)).toEqual(["PLAT:PLAT-1", "CORE:CORE-1"])
    const queried = () => linear.called("list_issues").map((call) => call.input.team)
    expect(queried()).toEqual([parent.id, sub.id])

    await linearSprint(ctx, true)
    expect(ticketIds(await settled(ctx))).toEqual(["PLAT:PLAT-1", "CORE:CORE-1"])
    expect(queried()).toEqual([parent.id, sub.id, parent.id])

    // With the parent hidden, the sub-team is queried itself.
    await linearSprint(ctx, true, [parent.id])
    expect(ticketIds(await settled(ctx, [parent.id]))).toEqual(["CORE:CORE-1"])
    expect(queried().at(-1)).toBe(sub.id)

    clock.advance(6 * HOUR + 1_000)
    await linearSprint(ctx, true)
    await settled(ctx)
    expect(queried().slice(-2)).toEqual([parent.id, sub.id])
  })
})
