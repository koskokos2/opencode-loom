import { beforeEach, describe, expect, test } from "bun:test"
import { startPlugin } from "../../support/plugin-host"
import { linearAuth, linearAvailable, type LinearAuth } from "../../support/seams"
import {
  fakeIntegrations,
  fakeLinear,
  fakeSessions,
  linearHost,
  oauthIntegration,
  resetLinear,
  server,
  team,
  useClock,
} from "./helpers"

const clock = useClock()
beforeEach(clock.reset)
beforeEach(resetLinear)

describe("linearAvailable", () => {
  test("is true when the Linear tools are registered, even without a matching server", async () => {
    const { ctx } = linearHost({ servers: [] })
    expect(await linearAvailable(ctx)).toBe(true)
  })

  test("is true for a configured Linear server that has no tools until it's signed in", async () => {
    const { ctx } = linearHost({ linear: null, servers: [server({ status: { status: "needs_auth" } })] })
    expect(await linearAvailable(ctx)).toBe(true)
  })

  test("a disabled server is not the default even while its tools are still registered", async () => {
    const { ctx } = linearHost({ servers: [server({ status: { status: "disabled" } })] })
    expect(await linearAvailable(ctx)).toBe(false)
  })

  test("an expired lookup returning empty cannot evict a newer set of tools", async () => {
    const { ctx } = linearHost({ servers: [] })
    const release = Promise.withResolvers<void>()
    const original = ctx.tool.list
    let calls = 0
    const counted = {
      ...ctx,
      tool: {
        list: async () => {
          if (++calls === 1) {
            await release.promise
            return []
          }
          return original()
        },
      },
    } as typeof ctx
    try {
      const stale = linearAvailable(counted)
      clock.advance(61_000)
      expect(await linearAvailable(counted)).toBe(true)
      release.resolve()
      expect(await stale).toBe(false)
      expect(await linearAvailable(counted)).toBe(true)
      expect(calls).toBe(2)
    } finally {
      release.resolve()
    }
  })

  test("finds the server by its title when its name doesn't mention Linear", async () => {
    const { ctx } = linearHost({ linear: null, servers: [server({ name: "tracker", title: "Linear (work)" })] })
    expect(await linearAvailable(ctx)).toBe(true)
  })

  test("is false with no Linear tools and no Linear server", async () => {
    const { ctx } = linearHost({ linear: null, servers: [server({ name: "github", title: "GitHub" })] })
    expect(await linearAvailable(ctx)).toBe(false)
  })

  test("is false when a server offers only some of the tools it needs", async () => {
    const partial = fakeLinear("tracker_")
    const { ctx } = linearHost({
      linear: null,
      servers: [],
      extraTools: partial.tools().filter((tool) => !tool.id.endsWith("get_issue")),
    })
    expect(await linearAvailable(ctx)).toBe(false)
  })

  test("is false when the host can't list tools or servers", async () => {
    const { ctx } = linearHost({ linear: null, servers: async () => Promise.reject(new Error("offline")) })
    const broken = { ...ctx, tool: { list: async () => Promise.reject(new Error("offline")) } } as typeof ctx
    expect(await linearAvailable(broken)).toBe(false)
  })

  test("a server list that isn't a list counts as no servers", async () => {
    const { ctx } = linearHost({ linear: null, servers: async () => ({ data: { linear: {} } }) })
    expect(await linearAvailable(ctx)).toBe(false)
  })

  test("the RPC method wraps the answer", async () => {
    const linear = fakeLinear()
    const host = await startPlugin({ toolList: async () => linear.tools(), extra: { session: fakeSessions() } })
    expect(await host.rpc.linearAvailable({}, host.signal())).toEqual({ available: true })
    const empty = await startPlugin()
    expect(await empty.rpc.linearAvailable({}, empty.signal())).toEqual({ available: false })
  })
})

describe("linearAuth", () => {
  test("reports none without a Linear server", async () => {
    expect(await linearAuth(linearHost({ linear: null, servers: [] }).ctx)).toEqual({ status: "none" })
    // Tools alone, with no server behind them, are still no server.
    expect(await linearAuth(linearHost({ servers: [] }).ctx)).toEqual({ status: "none" })
  })

  test("a connected server with OAuth reports who is signed in to Linear", async () => {
    const integrations = fakeIntegrations({
      int_linear: oauthIntegration([
        { type: "credential", id: "cred_old", label: "old@example.com", method: "key" },
        { type: "credential", id: "cred_new", label: "alice@example.com", method: "oauth" },
      ]),
    })
    const { ctx, linear } = linearHost({ integrations, servers: [server({ title: "Linear" })] })
    expect(await linearAuth(ctx)).toEqual({
      status: "connected",
      server: "Linear",
      canSignIn: true,
      method: "oauth",
      account: "alice@example.com",
      viewer: { name: "Alice", email: "alice@example.com" },
    })
    expect(linear!.called("get_user").map((call) => call.input)).toEqual([{ query: "me" }])
  })

  test("the signed-in user is looked up once and then remembered", async () => {
    const { ctx, linear } = linearHost()
    await linearAuth(ctx)
    await linearAuth(ctx)
    expect(linear!.called("get_user")).toHaveLength(1)
  })

  test("a viewer without an email is reported by name only, and one without a name not at all", async () => {
    const linear = fakeLinear()
    linear.user = { name: "Bob", teams: [team("WEB")] }
    expect((await linearAuth(linearHost({ linear }).ctx)).viewer).toEqual({ name: "Bob" })
    await resetLinear()
    linear.user = { teams: [team("WEB")] }
    expect(await linearAuth(linearHost({ linear }).ctx)).not.toHaveProperty("viewer")
  })

  test("a failing user lookup leaves the viewer out but still reports the server", async () => {
    const linear = fakeLinear()
    linear.user = new Error("Linear is down")
    const auth = await linearAuth(linearHost({ linear }).ctx)
    expect(auth.status).toBe("connected")
    expect(auth).not.toHaveProperty("viewer")
  })

  test("each server status is passed through, and anything unknown reads as failed", async () => {
    const statuses: [string, LinearAuth["status"]][] = [
      ["connected", "connected"],
      ["pending", "pending"],
      ["disabled", "disabled"],
      ["needs_auth", "needs_auth"],
      ["failed", "failed"],
      ["needs_client_registration", "failed"],
    ]
    for (const [status, expected] of statuses) {
      const { ctx } = linearHost({ linear: null, servers: [server({ status: { status } })] })
      expect((await linearAuth(ctx)).status).toBe(expected)
    }
  })

  test("the server's error becomes the message", async () => {
    const { ctx } = linearHost({
      linear: null,
      servers: [server({ status: { status: "failed", error: "Connection refused" } })],
    })
    expect(await linearAuth(ctx)).toMatchObject({ status: "failed", message: "Connection refused", server: "linear" })
  })

  test("the sign-in method and account come from the newest connection", async () => {
    const cases: [Record<string, unknown>, Pick<LinearAuth, "method" | "account">][] = [
      [
        { type: "credential", id: "c", label: "Work key", method: "key" },
        { method: "key", account: "Work key" },
      ],
      [
        { type: "credential", id: "c", label: "SSO", method: "external" },
        { method: "external", account: "SSO" },
      ],
      [
        { type: "env", name: "LINEAR_API_KEY" },
        { method: "env", account: "LINEAR_API_KEY" },
      ],
    ]
    for (const [connection, expected] of cases) {
      const integrations = fakeIntegrations({ int_linear: oauthIntegration([connection]) })
      const { ctx } = linearHost({ linear: null, integrations, servers: [server({ status: { status: "connected" } })] })
      expect(await linearAuth(ctx)).toMatchObject(expected)
    }
  })

  test("a server without OAuth, or without an integration, can't be signed in to from Loom", async () => {
    const keyOnly = fakeIntegrations({ int_linear: { methods: [{ type: "key" }, { type: "oauth" }] } })
    expect(await linearAuth(linearHost({ linear: null, integrations: keyOnly }).ctx)).toEqual({
      status: "connected",
      server: "linear",
      canSignIn: false,
    })
    const { ctx, integrations } = linearHost({ linear: null, servers: [server({ integrationID: undefined })] })
    expect(await linearAuth(ctx)).toEqual({ status: "connected", server: "linear", canSignIn: false })
    expect(integrations.calls).toEqual([])
  })

  test("an integration that can't be read is treated as having no sign-in", async () => {
    const { ctx } = linearHost({ linear: null, integrations: fakeIntegrations({}) })
    expect(await linearAuth(ctx)).toEqual({ status: "connected", server: "linear", canSignIn: false })
  })

  test("with tools registered, the server is the one whose namespace they use", async () => {
    const linear = fakeLinear("Work_Linear_")
    const integrations = fakeIntegrations({
      int_other: oauthIntegration(),
      int_work: { methods: [], connections: [{ type: "env", name: "WORK_TOKEN" }] },
    })
    const servers = [
      server({ name: "linear", integrationID: "int_other", status: { status: "disabled" } }),
      server({ name: "Work Linear", integrationID: "int_work" }),
    ]
    expect(await linearAuth(linearHost({ linear, integrations, servers }).ctx)).toMatchObject({
      status: "connected",
      server: "Work Linear",
      method: "env",
      account: "WORK_TOKEN",
    })
  })

  test("the RPC method reports the same", async () => {
    const host = await startPlugin({
      mcp: { list: async () => [server({ status: { status: "needs_auth" } })] },
      integration: fakeIntegrations({ int_linear: oauthIntegration() }).api,
    })
    expect((await host.rpc.linearAuth({}, host.signal())) as LinearAuth).toEqual({
      status: "needs_auth",
      server: "linear",
      canSignIn: true,
    })
  })
})
