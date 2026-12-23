import { beforeEach, expect, test } from "bun:test"
import { linearAuth, linearSprint, linearTeams } from "../../support/seams"
import {
  fakeIntegrations,
  linearHost,
  oauthIntegration,
  type McpServer,
  resetLinear,
  server,
  settled,
  sprintLinear,
  team,
  useClock,
} from "./helpers"

const clock = useClock()
beforeEach(async () => {
  clock.reset()
  await resetLinear()
})

const credential = { type: "credential", method: "oauth", id: "first", label: "Account" }
const signedIn = (id: string) => ({ int_linear: oauthIntegration([{ ...credential, id }]) })

/** A window whose Sprint has loaded, over a host whose reads of the connection can be made to fail. */
async function loaded({ name = "linear", prefix = "linear_" } = {}) {
  const linear = sprintLinear()
  linear.prefix = prefix
  const integrations = fakeIntegrations(signedIn("first"))
  const host = { servers: [server({ name })] as McpServer[], offline: false, toolsOffline: false }
  const { ctx } = linearHost({
    linear,
    integrations,
    servers: async () => {
      if (host.offline) throw new Error("offline")
      return { data: host.servers }
    },
  })
  const { list } = ctx.tool
  Object.assign(ctx.tool, {
    list: async () => {
      if (host.toolsOffline) throw new Error("offline")
      return list()
    },
  })
  await linearSprint(ctx)
  expect(await settled(ctx)).toMatchObject(tickets)
  linear.calls.length = 0
  return { ctx, linear, integrations, host }
}
const tickets = { status: "ok", tickets: [{ id: "WEB-1" }, { id: "WEB-4" }, { id: "API-1" }] }
const nextAccount = { name: "Next", teams: [team("NEXT")] }

test("failed reads of the connection keep the tickets and ask Linear nothing", async () => {
  const { ctx, linear, integrations, host } = await loaded()
  for (let i = 0; i < 20; i++) {
    integrations.integrations = i % 2 ? signedIn("first") : {}
    host.offline = i % 3 === 0
    expect(await linearSprint(ctx)).toMatchObject({ ...tickets, refreshing: false })
  }
  expect(linear.calls).toEqual([])

  // A later refresh lists the tickets again, but still knows the teams, cycles and links.
  integrations.integrations = {}
  host.offline = false
  clock.advance(60_000)
  expect(await linearSprint(ctx)).toMatchObject({ ...tickets, refreshing: true })
  expect(await settled(ctx)).toMatchObject(tickets)
  expect(new Set(linear.calls.map((call) => call.tool))).toEqual(new Set(["list_issues"]))
})

test("another account drops the tickets on the first read that shows it, also after failed ones", async () => {
  for (const fail of ["servers", "connection"]) {
    await resetLinear()
    const { ctx, linear, integrations, host } = await loaded()
    if (fail === "servers") host.offline = true
    else integrations.integrations = {}
    await linearSprint(ctx)
    linear.user = nextAccount
    host.offline = false
    integrations.integrations = signedIn("next")
    expect(await linearSprint(ctx, false, [], true)).toMatchObject({ status: "ok", tickets: [], cycles: [] })
    expect(await linearAuth(ctx)).toMatchObject({ viewer: { name: "Next" } })
  }
})

test("a sign-out, a removed connection and another server drop the tickets though the connection can't be read", async () => {
  const changes: [string, (test: Awaited<ReturnType<typeof loaded>>) => void, string][] = [
    ["sign-out", ({ host }) => (host.servers = [server({ status: { status: "needs_auth" } })]), "needs-auth"],
    ["removed server", ({ host }) => (host.servers = []), "unavailable"],
    ["other integration", ({ host }) => (host.servers = [server({ integrationID: "int_other" })]), "ok"],
  ]
  for (const [, change, status] of changes) {
    await resetLinear()
    const window = await loaded()
    window.linear.user = nextAccount
    window.integrations.integrations = {}
    change(window)
    const result = await linearSprint(window.ctx)
    expect(result.status).toBe(status as typeof result.status)
    if (result.status === "ok") expect(result.tickets).toEqual([])
    window.host.servers = [server()]
    window.integrations.integrations = signedIn("first")
    expect(await linearSprint(window.ctx)).toMatchObject({ status: "ok", tickets: [] })
  }

  await resetLinear()
  const { ctx, linear, integrations } = await loaded()
  linear.user = nextAccount
  integrations.integrations = { int_linear: oauthIntegration() }
  expect(await linearSprint(ctx)).toMatchObject({ status: "ok", tickets: [] })
})

test("with neither the servers nor the tools readable, it fails without forgetting the tickets", async () => {
  const { ctx, linear, host } = await loaded()
  host.offline = host.toolsOffline = true
  expect(await linearSprint(ctx)).toEqual({ status: "error", message: "Could not check the Linear connection." })
  expect(await linearTeams(ctx)).toMatchObject({ status: "error" })
  await linearAuth(ctx).then(
    () => expect.unreachable(),
    (error: unknown) => expect(String(error)).toContain("Could not check the Linear connection."),
  )
  host.offline = host.toolsOffline = false
  expect(await linearSprint(ctx)).toMatchObject(tickets)
  expect(linear.calls).toEqual([])
})

test("a server not named after Linear stays known while its tools can't be read", async () => {
  const { ctx, linear, host } = await loaded({ name: "tracker", prefix: "tracker_" })
  host.toolsOffline = true
  clock.advance(61_000)
  await linearSprint(ctx)
  host.toolsOffline = false
  expect(await linearSprint(ctx, false, [], true)).toMatchObject(tickets)
  expect(linear.calls).toEqual([])
})

test("a connection that can never be read still loads the Sprint, once", async () => {
  const linear = sprintLinear()
  const { ctx } = linearHost({ linear, integrations: fakeIntegrations({}) })
  await linearSprint(ctx)
  expect(await settled(ctx)).toMatchObject(tickets)
  const count = linear.calls.length
  for (let i = 0; i < 5; i++) expect(await linearSprint(ctx)).toMatchObject(tickets)
  expect(linear.calls).toHaveLength(count)
})
