import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import type { LinearSprint } from "../../support/seams"
import { prUrl } from "./helpers"

type Run = { first: LinearSprint; final: LinearSprint; saved: Record<string, unknown> | null }

async function restart(stored: unknown, waitForSave = false): Promise<Run> {
  const child = Bun.spawn(
    [
      "bun",
      join(import.meta.dir, "restart-host.ts"),
      stored === "unreadable" ? stored : JSON.stringify(stored),
      ...(waitForSave ? ["save"] : []),
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(stderr)
  return JSON.parse(stdout) as Run
}

const storedResult = {
  status: "ok",
  cycles: [{ team: "WEB", name: "Cycle 6", endsAt: 1_000 }],
  tickets: [
    {
      id: "WEB-0",
      title: "Remembered ticket",
      url: "https://linear.app/acme/issue/WEB-0",
      status: "In Progress",
      statusType: "started",
      team: "WEB",
      prs: [{ repo: "acme/web", number: 1, url: prUrl("acme/web", 1) }],
    },
  ],
  at: 1_000,
}

const ids = (result: LinearSprint) => (result.status === "ok" ? result.tickets.map((ticket) => ticket.id) : [])

describe("after a restart", () => {
  test("the last result shows at once while a refresh runs, and the new state is saved", async () => {
    const { first, final, saved } = await restart(
      { v: 1, cycles: {}, links: {}, lastResult: { key: "", value: storedResult } },
      true,
    )
    expect(first).toEqual({ ...storedResult, refreshing: true, progress: { step: "tickets" } } as LinearSprint)
    expect(ids(final)).toEqual(["WEB-1", "WEB-4", "API-1"])
    expect(saved).toMatchObject({
      v: 1,
      session: { id: "ses_helper0", tools: "linear_get_user,linear_list_cycles,linear_list_issues,linear_get_issue" },
      teams: { list: [{ key: "WEB" }, { key: "API" }], viewer: { name: "Alice" } },
      cycles: { "team-web": { cycle: { id: "cycle-web", name: "Cycle 7" } } },
      links: { "WEB-1": { team: "team-web", prs: [{ repo: "acme/web", number: 7 }] }, "WEB-2": { prs: [] } },
      subteams: { "team-web": { ids: [] }, "team-api": { ids: [] } },
      lastResult: { key: "", value: { status: "ok", tickets: final.status === "ok" ? final.tickets : [] } },
    })
    expect(saved).not.toHaveProperty("lastResult.value.refreshing")
  }, 15_000)

  test("state saved by another version is ignored", async () => {
    const { first } = await restart({ v: 0, cycles: {}, links: {}, lastResult: { key: "", value: storedResult } })
    expect(first).toMatchObject({ status: "ok", tickets: [], refreshing: true })
  }, 15_000)

  test("a result saved for other hidden teams isn't shown", async () => {
    const { first } = await restart({
      v: 1,
      cycles: {},
      links: {},
      lastResult: { key: "team-api", value: storedResult },
    })
    expect(ids(first)).toEqual([])
  }, 15_000)

  test("storage that can't be read starts empty", async () => {
    const { first, final } = await restart("unreadable")
    expect(first).toMatchObject({ status: "ok", tickets: [], refreshing: true })
    expect(ids(final)).toEqual(["WEB-1", "WEB-4", "API-1"])
  }, 15_000)
})
