import { beforeEach, describe, expect, test } from "bun:test"
import { linearSprint, type LinearSprint } from "../../support/seams"
import { issue, linearHost, prUrl, resetLinear, settled, sprintLinear, useClock, type FakeLinear } from "./helpers"

const clock = useClock()
beforeEach(async () => {
  clock.reset()
  await resetLinear()
})

const MINUTE = 60_000

const ticketIds = (result: LinearSprint) => (result.status === "ok" ? result.tickets.map((ticket) => ticket.id) : [])

async function loaded(linear: FakeLinear = sprintLinear()) {
  const { ctx } = linearHost({ linear })
  await linearSprint(ctx)
  const result = await settled(ctx)
  if (result.status !== "ok") throw new Error(`The sprint didn't load: ${result.status}`)
  const count = (tool: string) => linear.called(tool).length
  const lookedUp = () => linear.called("get_issue").map((call) => call.input.id)
  return { ctx, linear, result, count, lookedUp }
}

describe("when the sprint list refreshes", () => {
  test("a result under fifteen seconds old is returned as it is", async () => {
    const { ctx, result, count } = await loaded()
    clock.advance(14_000)
    const again = await linearSprint(ctx)
    expect(again).toEqual({ ...result, refreshing: false })
    expect(count("list_issues")).toBe(2)
  })

  test("an older result is returned at once, marked refreshing, while a refresh runs behind it", async () => {
    const { ctx, linear, result, count } = await loaded()
    linear.attachments["WEB-2"] = [prUrl("acme/web", 9)]
    linear.issues["team-web"] = [{ issues: [issue("WEB-2", { teamId: "team-web", updatedAt: "2026-02-01" })] }]
    clock.advance(16_000)
    expect(await linearSprint(ctx)).toEqual({ ...result, refreshing: true, progress: { step: "tickets" } })
    const fresh = await settled(ctx)
    expect(count("list_issues")).toBe(4)
    expect(ticketIds(fresh)).toEqual(["WEB-2", "API-1"])
    expect(fresh.status === "ok" && fresh.at).toBeGreaterThan(result.at)
  })

  test("asking again while a refresh runs doesn't start another", async () => {
    const linear = sprintLinear()
    linear.delayMs = 20
    const { ctx } = linearHost({ linear })
    const [first, second] = await Promise.all([linearSprint(ctx), linearSprint(ctx)])
    expect(second).toEqual(first)
    const during = await linearSprint(ctx)
    expect(during).toMatchObject({ status: "ok", refreshing: true })
    await settled(ctx)
    expect(linear.called("list_issues")).toHaveLength(2)
    expect(linear.called("get_user")).toHaveLength(1)
  })

  test("polling returns the latest result without starting a refresh", async () => {
    const { ctx, result, count } = await loaded()
    clock.advance(10 * MINUTE)
    expect(await linearSprint(ctx, false, [], true)).toEqual({ ...result, refreshing: false })
    expect(count("list_issues")).toBe(2)
  })

  test("polling with nothing to show yet starts the first refresh", async () => {
    const linear = sprintLinear()
    const { ctx } = linearHost({ linear })
    expect(await linearSprint(ctx, false, [], true)).toMatchObject({ status: "ok", refreshing: true })
    await settled(ctx)
  })

  test("a running refresh reports how far it has got, and the settled result doesn't", async () => {
    const { ctx, linear } = await loaded()
    linear.delayMs = 5
    expect(await linearSprint(ctx, true)).toMatchObject({ refreshing: true, progress: { step: "tickets" } })
    const seen: unknown[] = []
    for (;;) {
      const result = await linearSprint(ctx, false, [], true)
      if (result.status !== "ok" || !result.refreshing) {
        expect(result).not.toHaveProperty("progress")
        break
      }
      seen.push(result.progress)
      await Bun.sleep(1)
    }
    expect(seen).toContainEqual({ step: "links", done: 0, total: 1 })
  })

  test("force refreshes a fresh result", async () => {
    const { ctx, count } = await loaded()
    expect(await linearSprint(ctx, true)).toMatchObject({ refreshing: true })
    await settled(ctx)
    expect(count("list_issues")).toBe(4)
  })
})

describe("which links are looked up again", () => {
  test("a ticket with PRs keeps its links for thirty minutes", async () => {
    const { ctx, lookedUp } = await loaded()
    const withPrs = () => lookedUp().filter((id) => id !== "WEB-2")
    clock.advance(29 * MINUTE)
    await linearSprint(ctx)
    await settled(ctx)
    expect(withPrs()).toEqual(["WEB-1", "WEB-4", "API-1"])
    clock.advance(2 * MINUTE)
    await linearSprint(ctx)
    await settled(ctx)
    expect(
      withPrs()
        .slice(3)
        .map(String)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(["API-1", "WEB-1", "WEB-4"])
  })

  test("a ticket whose links can't be read again keeps them, and the next refresh retries", async () => {
    const { ctx, linear, lookedUp } = await loaded()
    clock.advance(31 * MINUTE)
    linear.attachments["WEB-1"] = new Error("Timed out")
    await linearSprint(ctx)
    expect(ticketIds(await settled(ctx))).toContain("WEB-1")
    linear.attachments["WEB-1"] = [prUrl("acme/web", 70)]
    const before = lookedUp().length
    clock.advance(16_000)
    await linearSprint(ctx)
    const fresh = await settled(ctx)
    expect(lookedUp().slice(before)).toEqual(["WEB-1"])
    expect(fresh.status === "ok" && fresh.tickets.find(({ id }) => id === "WEB-1")?.prs[0].number).toBe(70)
  })

  test("a ticket without PRs is looked up again when it changes, on force, or after ten minutes", async () => {
    const { ctx, linear, lookedUp } = await loaded()
    const lookups = () => lookedUp().filter((id) => id === "WEB-2").length
    clock.advance(16_000)
    await linearSprint(ctx)
    await settled(ctx)
    expect(lookups()).toBe(1)

    const pages = linear.issues["team-web"] as { issues: { id: string; updatedAt: string }[] }[]
    pages[0].issues[1].updatedAt = "2026-03-01T00:00:00.000Z"
    clock.advance(16_000)
    await linearSprint(ctx)
    await settled(ctx)
    expect(lookups()).toBe(2)

    await linearSprint(ctx, true)
    await settled(ctx)
    expect(lookups()).toBe(3)

    clock.advance(10 * MINUTE + 1_000)
    await linearSprint(ctx)
    await settled(ctx)
    expect(lookups()).toBe(4)
  })

  test("a ticket that left the cycle is dropped", async () => {
    const { ctx, linear } = await loaded()
    const pages = linear.issues["team-web"] as { issues: { id: string }[] }[]
    pages[0].issues = pages[0].issues.filter((item) => item.id !== "WEB-1")
    await linearSprint(ctx, true)
    expect(ticketIds(await settled(ctx))).toEqual(["WEB-4", "API-1"])
  })
})

describe("when a refresh fails", () => {
  test("with nothing to show, the error is the answer, and the next ask tries again", async () => {
    const linear = sprintLinear()
    linear.issues["team-api"] = new Error("Linear is unavailable")
    const { ctx } = linearHost({ linear })
    expect(await linearSprint(ctx)).toEqual({ status: "error", message: "Linear is unavailable" })
    linear.issues["team-api"] = [{ issues: [] }]
    expect(await linearSprint(ctx)).toMatchObject({ status: "ok", refreshing: true })
    expect(ticketIds(await settled(ctx))).toEqual(["WEB-1", "WEB-4"])
  })

  test("the previous result stays, carrying the error until a refresh succeeds", async () => {
    const { ctx, linear, result } = await loaded()
    const pages = linear.issues["team-web"]
    linear.issues["team-web"] = new Error("Rate limited")
    clock.advance(16_000)
    expect(await linearSprint(ctx)).toEqual({ ...result, refreshing: true, progress: { step: "tickets" } })
    expect(await settled(ctx)).toEqual({ ...result, refreshing: false, refreshError: "Rate limited" })

    linear.issues["team-web"] = pages
    await linearSprint(ctx, true)
    const recovered = await settled(ctx)
    expect(recovered).not.toHaveProperty("refreshError")
    expect(ticketIds(recovered)).toEqual(["WEB-1", "WEB-4", "API-1"])
  })

  test("a server that lost its tools answers unavailable until they're back", async () => {
    const linear = sprintLinear()
    const { ctx } = linearHost({ linear: null })
    expect(await linearSprint(ctx)).toEqual({ status: "unavailable" })
    expect(await linearSprint(ctx, false, [], true)).toEqual({ status: "unavailable" })
    const { ctx: back } = linearHost({ linear })
    expect(await linearSprint(back)).toMatchObject({ status: "ok" })
    await settled(back)
  })
})
