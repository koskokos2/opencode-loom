import { beforeEach, describe, expect, test } from "bun:test"
import { startPlugin } from "../../support/plugin-host"
import {
  linearAuth,
  linearSignIn,
  linearSignInCancel,
  linearSignInComplete,
  linearSignInStatus,
  linearSprint,
  linearTeams,
  type LinearSignIn,
} from "../../support/seams"
import {
  FUTURE,
  fakeIntegrations,
  linearHost,
  oauthIntegration,
  resetLinear,
  server,
  settled,
  sprintLinear,
  team,
} from "./helpers"

beforeEach(resetLinear)

let attempts = 0
/** A host whose Linear server offers OAuth, with a sign-in attempt id no other test uses. */
function signInHost() {
  const host = linearHost({ integrations: fakeIntegrations({ int_linear: oauthIntegration() }) })
  host.integrations.attempt = { ...host.integrations.attempt, attemptID: `att_signin${attempts++}` }
  return host
}

async function started(ctx: ReturnType<typeof signInHost>["ctx"]) {
  const result = await linearSignIn(ctx)
  if (result.status !== "ok") throw new Error("Sign-in did not start")
  return result
}

describe("starting a sign-in", () => {
  test("starts the server's OAuth sign-in and returns what the browser needs", async () => {
    const { ctx, integrations } = signInHost()
    integrations.attempt = {
      attemptID: "att_start",
      url: "https://linear.example/authorize?x=1",
      mode: "code",
      paste: true,
      time: { expires: 1_234 },
    }
    expect(await linearSignIn(ctx)).toEqual({
      status: "ok",
      attemptID: "att_start",
      url: "https://linear.example/authorize?x=1",
      mode: "code",
      paste: true,
      expires: 1_234,
    })
    expect(integrations.calls.filter((call) => call.method === "connect").map((call) => call.input)).toEqual([
      { integrationID: "int_linear", methodID: "oauth" },
    ])
  })

  test("paste defaults to false", async () => {
    const { ctx } = signInHost()
    expect(await started(ctx)).toMatchObject({ mode: "auto", paste: false })
  })

  test("is unavailable without a Linear server, an integration or an OAuth method", async () => {
    expect(await linearSignIn(linearHost({ linear: null, servers: [] }).ctx)).toEqual({ status: "unavailable" })
    expect(await linearSignIn(linearHost({ servers: [server({ integrationID: undefined })] }).ctx)).toEqual({
      status: "unavailable",
    })
    const keyOnly = fakeIntegrations({ int_linear: { methods: [{ type: "key", id: "key" }] } })
    expect(await linearSignIn(linearHost({ integrations: keyOnly }).ctx)).toEqual({ status: "unavailable" })
  })
})

describe("following a sign-in", () => {
  test("a status response arriving after cancellation cannot complete the old attempt", async () => {
    const { ctx, integrations } = signInHost()
    const { attemptID } = await started(ctx)
    const release = Promise.withResolvers<void>()
    integrations.api.oauth.status = async () => {
      await release.promise
      return { status: "complete" }
    }
    const result = linearSignInStatus(ctx, attemptID)
    await linearSignInCancel(ctx, attemptID)
    release.resolve()
    expect(await result).toEqual({ status: "expired" })
  })

  test("external sign-out blocks cached tools, teams and tickets; reconnect reuses the archived helper", async () => {
    const current = server()
    const linear = sprintLinear()
    const { ctx, sessions } = linearHost({ linear, servers: [current] })
    await linearSprint(ctx)
    expect(await settled(ctx)).toMatchObject({
      status: "ok",
      tickets: [{ id: "WEB-1" }, { id: "WEB-4" }, { id: "API-1" }],
    })
    const count = linear.calls.length
    current.status = { status: "needs_auth" }
    expect(await linearSprint(ctx)).toEqual({ status: "needs-auth" })
    expect(await linearAuth(ctx)).not.toHaveProperty("viewer")
    expect(await linearTeams(ctx)).toEqual({ status: "needs-auth" })
    current.status = { status: "disabled" }
    expect(await linearSprint(ctx, true)).toEqual({ status: "unavailable" })
    expect(linear.calls).toHaveLength(count)
    current.status = { status: "connected" }
    linear.user = { name: "Next", teams: [team("NEXT")] }
    expect(await linearSprint(ctx)).toMatchObject({ status: "ok", tickets: [], cycles: [] })
    expect(await linearAuth(ctx)).toMatchObject({ viewer: { name: "Next" } })
    expect(sessions.created).toHaveLength(1)
  })

  test("replacing the active credential outside Loom bypasses even a fresh result", async () => {
    const credential = { type: "credential", method: "oauth", id: "first", label: "Account" }
    const integrations = fakeIntegrations({ int_linear: oauthIntegration([credential]) })
    const linear = sprintLinear()
    const { ctx } = linearHost({ linear, integrations })
    await linearSprint(ctx)
    await settled(ctx)
    integrations.integrations.int_linear = oauthIntegration([{ ...credential, id: "next" }])
    linear.user = { name: "Next", teams: [] }
    expect(await linearSprint(ctx, false, [], true)).toMatchObject({ status: "ok", tickets: [], cycles: [] })
    expect(await linearAuth(ctx)).toMatchObject({ viewer: { name: "Next" } })
  })
  test("an unknown attempt has expired", async () => {
    const { ctx, integrations } = signInHost()
    expect(await linearSignInStatus(ctx, "att_unknown")).toEqual({ status: "expired" })
    expect(integrations.calls).toEqual([])
  })

  test("a pending attempt can be asked about again", async () => {
    const { ctx, integrations } = signInHost()
    const { attemptID } = await started(ctx)
    integrations.status = { status: "pending" }
    expect(await linearSignInStatus(ctx, attemptID)).toEqual({ status: "pending" })
    expect(await linearSignInStatus(ctx, attemptID)).toEqual({ status: "pending" })
    expect(integrations.calls.filter((call) => call.method === "status").map((call) => call.input)).toEqual([
      { integrationID: "int_linear", attemptID },
      { integrationID: "int_linear", attemptID },
    ])
  })

  test("a failed attempt passes on its message and is then forgotten", async () => {
    const { ctx, integrations } = signInHost()
    const { attemptID } = await started(ctx)
    integrations.status = { status: "failed", message: "Access denied" }
    expect(await linearSignInStatus(ctx, attemptID)).toEqual({ status: "failed", message: "Access denied" })
    expect(await linearSignInStatus(ctx, attemptID)).toEqual({ status: "expired" })
  })

  test("a completed sign-in drops what was cached for the previous account", async () => {
    const { ctx, integrations, linear } = signInHost()
    linear!.user = { name: "Alice", teams: [team("WEB")] }
    linear!.cycles["team-web"] = [{ id: "cycle-web", number: 3, endsAt: FUTURE }]
    expect(await linearTeams(ctx)).toMatchObject({ status: "ok", teams: [{ key: "WEB", cycle: "Cycle 3" }] })
    await linearSprint(ctx)
    expect(await settled(ctx)).toMatchObject({ status: "ok", cycles: [{ team: "WEB" }] })

    const { attemptID } = await started(ctx)
    integrations.status = { status: "complete" }
    expect(await linearSignInStatus(ctx, attemptID)).toEqual({ status: "complete" })
    expect(await linearSignInStatus(ctx, attemptID)).toEqual({ status: "expired" })

    linear!.user = { name: "Bob", teams: [team("API")] }
    expect(await linearTeams(ctx)).toMatchObject({ status: "ok", teams: [{ key: "API" }] })
    // The previous account's result isn't shown while the new one loads.
    const sprint = await linearSprint(ctx)
    expect(sprint.status === "ok" && sprint.cycles).toEqual([])
    expect(linear!.called("get_user")).toHaveLength(2)
  })
})

describe("finishing and cancelling a sign-in", () => {
  test("a code is handed to the attempt's integration", async () => {
    const { ctx, integrations } = signInHost()
    const { attemptID } = await started(ctx)
    await linearSignInComplete(ctx, attemptID, "code-123")
    expect(integrations.calls.filter((call) => call.method === "complete").map((call) => call.input)).toEqual([
      { integrationID: "int_linear", attemptID, code: "code-123" },
    ])
  })

  test("a code for an unknown attempt is refused", async () => {
    const { ctx } = signInHost()
    await expect(linearSignInComplete(ctx, "att_unknown", "code")).rejects.toThrow(
      "This sign-in has expired. Start it again.",
    )
  })

  test("cancelling tells the integration and forgets the attempt", async () => {
    const { ctx, integrations } = signInHost()
    const { attemptID } = await started(ctx)
    await linearSignInCancel(ctx, attemptID)
    expect(integrations.calls.filter((call) => call.method === "cancel").map((call) => call.input)).toEqual([
      { integrationID: "int_linear", attemptID },
    ])
    expect(await linearSignInStatus(ctx, attemptID)).toEqual({ status: "expired" })
  })

  test("cancelling ignores the integration's failure and unknown attempts", async () => {
    const { ctx, integrations } = signInHost()
    const { attemptID } = await started(ctx)
    integrations.cancelError = new Error("already gone")
    await linearSignInCancel(ctx, attemptID)
    await linearSignInCancel(ctx, "att_unknown")
    expect(integrations.calls.filter((call) => call.method === "cancel")).toHaveLength(1)
  })
})

describe("RPC methods", () => {
  async function pluginHost() {
    const integrations = fakeIntegrations({ int_linear: oauthIntegration() })
    integrations.attempt = { ...integrations.attempt, attemptID: `att_rpc${attempts++}` }
    const host = await startPlugin({ mcp: { list: async () => [server()] }, integration: integrations.api })
    return { ...host, integrations }
  }

  test("sign in, follow, finish with a trimmed code, and cancel", async () => {
    const { rpc, signal, integrations } = await pluginHost()
    const sign = (await rpc.linearSignIn({}, signal())) as LinearSignIn
    if (sign.status !== "ok") throw new Error("Sign-in did not start")
    expect(await rpc.linearSignInStatus({ attemptID: sign.attemptID }, signal())).toEqual({ status: "pending" })
    expect(await rpc.linearSignInComplete({ attemptID: sign.attemptID, code: "  code-1 \n" }, signal())).toEqual({
      ok: true,
      output: "",
    })
    expect(integrations.calls.find((call) => call.method === "complete")?.input.code).toBe("code-1")
    expect(await rpc.linearSignInCancel({ attemptID: sign.attemptID }, signal())).toEqual({})
    expect(await rpc.linearSignInStatus({ attemptID: sign.attemptID }, signal())).toEqual({ status: "expired" })
  })

  test("finishing reports why it failed instead of throwing", async () => {
    const { rpc, signal, integrations } = await pluginHost()
    expect(await rpc.linearSignInComplete({ attemptID: "att_unknown", code: "x" }, signal())).toEqual({
      ok: false,
      output: "This sign-in has expired. Start it again.",
    })
    const sign = (await rpc.linearSignIn({}, signal())) as LinearSignIn
    if (sign.status !== "ok") throw new Error("Sign-in did not start")
    integrations.completeError = new Error("Invalid code")
    expect(await rpc.linearSignInComplete({ attemptID: sign.attemptID, code: "x" }, signal())).toEqual({
      ok: false,
      output: "Invalid code",
    })
  })
})
