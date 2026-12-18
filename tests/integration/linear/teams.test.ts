import { beforeEach, describe, expect, test } from "bun:test"
import { startPlugin } from "../../support/plugin-host"
import { linearTeams, type LinearTeamInfo } from "../../support/seams"
import {
  FUTURE,
  fakeLinear,
  fakeSessions,
  linearHost,
  resetLinear,
  server,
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

function twoTeams() {
  const linear = fakeLinear()
  linear.user = { name: "Alice", teams: [team("WEB"), team("API")] }
  linear.cycles["team-web"] = [{ id: "cycle-web", title: "Sprint 7", number: 7, endsAt: FUTURE }]
  linear.cycles["team-api"] = [{ id: "cycle-api", number: 12, endsAt: FUTURE }]
  return linear
}

const teamsOf = async (linear: FakeLinear, fresh = false) => linearTeams(linearHost({ linear }).ctx, fresh)

describe("linearTeams", () => {
  test("lists the user's teams with the name of each one's current cycle", async () => {
    const linear = twoTeams()
    expect(await teamsOf(linear)).toEqual({
      status: "ok",
      teams: [
        { id: "team-web", key: "WEB", name: "Team WEB", cycle: "Sprint 7" },
        { id: "team-api", key: "API", name: "Team API", cycle: "Cycle 12" },
      ],
    })
    expect(linear.called("list_cycles").map((call) => call.input)).toEqual([
      { teamId: "team-web", type: "current" },
      { teamId: "team-api", type: "current" },
    ])
  })

  test("a team without a current cycle, or whose cycle can't be read, has none", async () => {
    const linear = twoTeams()
    linear.cycles["team-web"] = []
    linear.cycles["team-api"] = new Error("Forbidden")
    const result = await teamsOf(linear)
    expect(result.status === "ok" && result.teams).toEqual([
      { id: "team-web", key: "WEB", name: "Team WEB" },
      { id: "team-api", key: "API", name: "Team API" },
    ])
  })

  test("a cycle with neither title nor number has an empty name", async () => {
    const linear = twoTeams()
    linear.cycles["team-web"] = [{ id: "cycle-web", endsAt: FUTURE }]
    const result = await teamsOf(linear)
    expect(result.status === "ok" && result.teams[0].cycle).toBe("")
  })

  test("reuses the team list and cycles it read recently", async () => {
    const linear = twoTeams()
    await teamsOf(linear)
    clock.advance(HOUR - 60_000)
    await teamsOf(linear)
    expect(linear.called("get_user")).toHaveLength(1)
    expect(linear.called("list_cycles")).toHaveLength(2)
  })

  test("looks for a new cycle after an hour, and sooner for a team that had none", async () => {
    const linear = twoTeams()
    linear.cycles["team-api"] = []
    await teamsOf(linear)
    linear.cycles["team-api"] = [{ id: "cycle-api-2", number: 13, endsAt: FUTURE }]
    clock.advance(30 * 60_000 + 1_000)
    const later = await teamsOf(linear)
    expect(later.status === "ok" && later.teams.map((item) => item.cycle)).toEqual(["Sprint 7", "Cycle 13"])
    expect(linear.called("list_cycles").map((call) => call.input.teamId)).toEqual(["team-web", "team-api", "team-api"])
    clock.advance(HOUR)
    await teamsOf(linear)
    expect(linear.called("list_cycles")).toHaveLength(5)
  })

  test("a cycle that has ended is looked up again", async () => {
    const linear = twoTeams()
    linear.cycles["team-web"] = [{ id: "cycle-web", number: 7, endsAt: new Date(Date.now() + 60_000).toISOString() }]
    await teamsOf(linear)
    clock.advance(2 * 60_000)
    await teamsOf(linear)
    expect(linear.called("list_cycles").map((call) => call.input.teamId)).toEqual(["team-web", "team-api", "team-web"])
  })

  test("reads the team list again after six hours, or at once when asked for a fresh one", async () => {
    const linear = twoTeams()
    await teamsOf(linear)
    linear.user = { name: "Alice", teams: [team("WEB")] }
    const fresh = await teamsOf(linear, true)
    expect(fresh.status === "ok" && fresh.teams.map((item) => item.key)).toEqual(["WEB"])
    linear.user = { name: "Alice", teams: [team("OPS")] }
    clock.advance(6 * HOUR + 1_000)
    const aged = await teamsOf(linear)
    expect(aged.status === "ok" && aged.teams.map((item) => item.key)).toEqual(["OPS"])
    expect(linear.called("get_user")).toHaveLength(3)
  })

  test("asking from several places at once reads the team list once", async () => {
    const linear = twoTeams()
    linear.delayMs = 5
    const results = await Promise.all([teamsOf(linear), teamsOf(linear), teamsOf(linear)])
    expect(results.every((result) => result.status === "ok" && result.teams.length === 2)).toBe(true)
    expect(linear.called("get_user")).toHaveLength(1)
  })

  test("reports unavailable without Linear tools, and needs-auth while the server waits for a sign-in", async () => {
    expect(await linearTeams(linearHost({ linear: null }).ctx)).toEqual({ status: "unavailable" })
    expect(await linearTeams(linearHost({ linear: null, servers: [] }).ctx)).toEqual({ status: "unavailable" })
    const waiting = linearHost({ linear: null, servers: [server({ status: { status: "needs_auth" } })] })
    expect(await linearTeams(waiting.ctx)).toEqual({ status: "needs-auth" })
  })

  test("reports the error when the team list can't be read", async () => {
    const linear = twoTeams()
    linear.user = new Error("Rate limited")
    expect(await teamsOf(linear)).toEqual({ status: "error", message: "Rate limited" })
  })

  test("a tool that throws something other than an Error is reported as text", async () => {
    const { ctx } = linearHost({ linear: null })
    const thrower = {
      id: "linear_get_user",
      execute: async () => {
        throw "plain failure"
      },
    }
    const others = fakeLinear()
      .tools()
      .filter((tool) => tool.id !== "linear_get_user")
    const broken = { ...ctx, tool: { list: async () => [thrower, ...others] } } as unknown as typeof ctx
    expect(await linearTeams(broken)).toEqual({ status: "error", message: "plain failure" })
  })

  test("the RPC method passes fresh on", async () => {
    const linear = twoTeams()
    const host = await startPlugin({ toolList: async () => linear.tools(), extra: { session: fakeSessions() } })
    const first = (await host.rpc.linearTeams({}, host.signal())) as { status: string; teams: LinearTeamInfo[] }
    expect(first.teams.map((item) => item.key)).toEqual(["WEB", "API"])
    await host.rpc.linearTeams({}, host.signal())
    await host.rpc.linearTeams({ fresh: true }, host.signal())
    expect(linear.called("get_user")).toHaveLength(2)
  })
})

describe("reading Linear's tools", () => {
  test("tool results are read from text output, content parts or structured output", async () => {
    for (const format of ["output", "content", "object"] as const) {
      await resetLinear()
      const linear = twoTeams()
      linear.format = format
      const result = await teamsOf(linear)
      expect(result.status === "ok" && result.teams.map((item) => item.cycle)).toEqual(["Sprint 7", "Cycle 12"])
    }
  })

  test("output that isn't JSON, or no output at all, reads as nothing", async () => {
    for (const format of ["garbage", "empty"] as const) {
      await resetLinear()
      const linear = twoTeams()
      linear.format = format
      expect(await teamsOf(linear)).toEqual({ status: "ok", teams: [] })
    }
  })

  test("prefers the namespace named after Linear when several offer the same tools", async () => {
    const other = fakeLinear("tracker_")
    other.user = { name: "Other", teams: [team("OTHER")] }
    const linear = twoTeams()
    linear.prefix = "my_linear_"
    const { ctx } = linearHost({ linear, extraTools: other.tools() })
    const result = await linearTeams(ctx)
    expect(result.status === "ok" && result.teams.map((item) => item.key)).toEqual(["WEB", "API"])
    expect(other.calls).toEqual([])
  })

  test("uses any namespace offering all the tools when none is named after Linear", async () => {
    const linear = twoTeams()
    linear.prefix = "tracker_"
    const result = await teamsOf(linear)
    expect(result.status === "ok" && result.teams).toHaveLength(2)
  })

  test("the tool list is looked up again after a failure", async () => {
    const linear = twoTeams()
    let lists = 0
    const { ctx } = linearHost({ linear })
    const counted = { ...ctx, tool: { list: async () => (lists++, linear.tools()) } } as unknown as typeof ctx
    await linearTeams(counted)
    await linearTeams(counted, true)
    expect(lists).toBe(1)
    linear.user = new Error("Rate limited")
    await linearTeams(counted, true)
    linear.user = { name: "Alice", teams: [team("WEB")] }
    await linearTeams(counted, true)
    expect(lists).toBe(2)
  })
})

describe("the helper session", () => {
  test("denied tool execution stops without expanding permissions or making another helper", async () => {
    const linear = twoTeams()
    const { ctx, sessions } = linearHost({ linear })
    const viewer = linear.user
    linear.user = new Error("Permission denied")
    expect(await linearTeams(ctx)).toEqual({ status: "error", message: "Permission denied" })
    expect(linear.calls).toHaveLength(1)
    linear.user = viewer
    expect(await linearTeams(ctx)).toMatchObject({ status: "ok" })
    expect(sessions.created).toHaveLength(1)
    expect(sessions.updates).toEqual([{ sessionID: "ses_helper0", archived: true }])
  })
  test("is created archived, allowed only the four read tools, and used for every call", async () => {
    const linear = twoTeams()
    const { ctx, sessions } = linearHost({ linear })
    await linearTeams(ctx)
    const permissions = ["get_user", "list_cycles", "list_issues", "get_issue"].map((name) => ({
      action: `linear_${name}`,
      resource: "*",
      effect: "allow",
    }))
    expect(sessions.created).toEqual([{ title: "Loom · Linear sprint", permissions }])
    expect(sessions.updates).toEqual([{ sessionID: "ses_helper0", archived: true }])
    expect(linear.calls.map((call) => call.context.sessionID)).toEqual(["ses_helper0", "ses_helper0", "ses_helper0"])
    expect(linear.calls[0].context).toMatchObject({ messageID: "msg_loomlinear", id: "call_loomlinear0" })
    expect(linear.calls[1].context.id).toBe("call_loomlinear1")
  })

  test("calls that arrive together share one", async () => {
    const linear = twoTeams()
    const { ctx, sessions } = linearHost({ linear })
    const create = sessions.create
    sessions.create = async (input) => {
      await Bun.sleep(20)
      return create(input)
    }
    const results = await Promise.all([linearTeams(ctx, true), linearTeams(ctx, true), linearTeams(ctx, true)])
    expect(results.map((result) => result.status)).toEqual(["ok", "ok", "ok"])
    expect(sessions.created).toHaveLength(1)
    expect(new Set(linear.calls.map((call) => call.context.sessionID))).toEqual(new Set(["ses_helper0"]))
  })

  test("is reused while it exists", async () => {
    const linear = twoTeams()
    const { ctx, sessions } = linearHost({ linear })
    await linearTeams(ctx)
    await linearTeams(linearHost({ linear, sessions }).ctx, true)
    expect(sessions.created).toHaveLength(1)
  })

  test("gets new rules when the tools' names change", async () => {
    const linear = twoTeams()
    const { ctx, sessions } = linearHost({ linear })
    await linearTeams(ctx)
    linear.prefix = "Linear_Work_"
    await linearTeams(linearHost({ linear, sessions, servers: [server({ name: "Linear Work" })] }).ctx, true)
    expect(sessions.created).toHaveLength(1)
    expect(sessions.updates.at(-1)).toEqual({
      sessionID: "ses_helper0",
      permissions: ["get_user", "list_cycles", "list_issues", "get_issue"].map((name) => ({
        action: `Linear_Work_${name}`,
        resource: "*",
        effect: "allow",
      })),
    })
    expect(linear.calls.at(-1)?.context.sessionID).toBe("ses_helper0")
  })

  test("is created again when it was removed, once a call has failed", async () => {
    const linear = twoTeams()
    const { ctx, sessions } = linearHost({ linear })
    await linearTeams(ctx)
    sessions.existing.clear()
    linear.user = new Error("Session not found")
    expect(await linearTeams(ctx, true)).toMatchObject({ status: "error" })
    linear.user = { name: "Alice", teams: [team("WEB")] }
    expect(await linearTeams(ctx, true)).toMatchObject({ status: "ok" })
    expect(sessions.created).toHaveLength(2)
    expect(linear.calls.at(-1)?.context.sessionID).toBe("ses_helper1")
  })

  test("still works when it can't be archived", async () => {
    const linear = twoTeams()
    const { ctx, sessions } = linearHost({ linear })
    sessions.update = async () => Promise.reject(new Error("read-only"))
    expect(await linearTeams(ctx)).toMatchObject({ status: "ok" })
  })
})
