import { afterEach, expect, jest, test } from "bun:test"
import { mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { fakeGh, ghCalls, resetGh, type GhRule } from "../../support/fake-gh"
import { tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { openPrs, sessionTree } from "./helpers"

// After a `gh pr create` that printed no link, the plugin asks `gh` for the branch's PR 10s, 30s, 1m, 2m, 5m and 10m
// later. Fake timers stand in for those waits; `gh` itself still runs, so the test waits for it between steps by
// letting the event loop turn, since sleeping needs real timers.
const SCHEDULE_MS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000]

afterEach(() => {
  jest.useRealTimers()
  resetGh()
})

const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
async function until(check: () => boolean, ms = 5_000) {
  const started = performance.now()
  while (!check()) {
    if (performance.now() - started > ms) throw new Error("Timed out")
    await turn()
  }
}
const settle = async () => {
  for (let i = 0; i < 50; i++) await turn()
}

const prView = (createdAt: string, state = "OPEN"): GhRule => ({
  args: ["pr", "view", "--json", "url,createdAt,state"],
  json: { url: "https://github.com/acme/web/pull/21", createdAt, state },
})
const now = () => new Date(Date.now()).toISOString()

let calls = 0
/** Ends a `gh pr create` that printed no link, as `--web` or a background run does, and waits for the first check. */
async function createWithoutLink(host: PluginHost, input: Record<string, unknown> = {}) {
  const id = `call_${++calls}`
  host.runHook("execute.before", { id })
  host.runHook("execute.after", {
    id,
    sessionID: "ses_a",
    tool: "shell",
    input: { command: "gh pr create --web", ...input },
    status: "completed",
    result: { output: "Opening https://github.com/acme/web/compare/main...feature in your browser.\n" },
  })
  await until(() => jest.getTimerCount() === 1)
}

/** Lets the next scheduled check run and waits until its `gh` call has finished. */
async function nextCheck(delay: number) {
  const before = ghCalls().length
  jest.advanceTimersByTime(delay - 1)
  expect(jest.getTimerCount()).toBe(1)
  jest.advanceTimersByTime(1)
  // While `gh` runs, its own timeout timers are pending too.
  await until(() => ghCalls().length === before + 1 && jest.getTimerCount() < 2)
}

function project() {
  const directory = realpathSync(tempDir("project"))
  mkdirSync(join(directory, "web"))
  return directory
}

test("offers the branch's new pull request once gh finds it, asking where the command ran", async () => {
  const directory = project()
  const host = await startPlugin({ session: sessionTree({ ses_a: null }, directory) })
  jest.useFakeTimers()
  fakeGh([prView(now())])
  await createWithoutLink(host)
  await nextCheck(SCHEDULE_MS[0])
  await until(() => openPrs(host.events).length === 1)
  expect(openPrs(host.events)).toMatchObject([{ sessionID: "ses_a", repo: "acme/web", number: 21, auto: true }])
  expect(realpathSync(ghCalls()[0].cwd)).toBe(directory)
  expect(jest.getTimerCount()).toBe(0)
})

test("a relative working folder is resolved against the session's folder", async () => {
  const directory = project()
  const host = await startPlugin({ session: sessionTree({ ses_a: null }, directory) })
  jest.useFakeTimers()
  fakeGh([prView(now())])
  await createWithoutLink(host, { workdir: "web" })
  await nextCheck(SCHEDULE_MS[0])
  expect(realpathSync(ghCalls()[0].cwd)).toBe(join(directory, "web"))
})

test("an absolute working folder is used even when the session can't be found", async () => {
  const directory = project()
  const host = await startPlugin()
  jest.useFakeTimers()
  fakeGh([prView(now())])
  await createWithoutLink(host, { workdir: join(directory, "web") })
  await nextCheck(SCHEDULE_MS[0])
  await until(() => openPrs(host.events).length === 1)
  expect(realpathSync(ghCalls()[0].cwd)).toBe(join(directory, "web"))
})

test("without a session or an absolute working folder there's nowhere to ask", async () => {
  const host = await startPlugin()
  jest.useFakeTimers()
  host.runHook("execute.after", {
    id: "call_orphan",
    sessionID: "ses_a",
    tool: "shell",
    input: { command: "gh pr create --web", workdir: "web" },
    status: "completed",
    result: { output: "" },
  })
  await settle()
  expect(jest.getTimerCount()).toBe(0)
})

test("asks on a schedule that backs off, then gives up, while the branch's PR predates the command", async () => {
  const directory = project()
  const host = await startPlugin({ session: sessionTree({ ses_a: null }, directory) })
  jest.useFakeTimers()
  fakeGh([prView(new Date(Date.now() - 10 * 60_000).toISOString())])
  await createWithoutLink(host)
  for (const delay of SCHEDULE_MS) await nextCheck(delay)
  expect(ghCalls()).toHaveLength(SCHEDULE_MS.length)
  expect(jest.getTimerCount()).toBe(0)
  await settle()
  expect(openPrs(host.events)).toEqual([])
})

test.each([
  ["before the first check", 0],
  ["between checks", 2],
])("disposing the plugin %s stops the watch", async (_, checksBefore) => {
  const directory = project()
  const host = await startPlugin({ session: sessionTree({ ses_a: null }, directory) })
  jest.useFakeTimers()
  fakeGh([prView(new Date(Date.now() - 10 * 60_000).toISOString())])
  await createWithoutLink(host)
  for (const delay of SCHEDULE_MS.slice(0, checksBefore)) await nextCheck(delay)
  expect(jest.getTimerCount()).toBe(1)
  await host.dispose()
  expect(jest.getTimerCount()).toBe(0)
  jest.advanceTimersByTime(SCHEDULE_MS.reduce((sum, delay) => sum + delay, 0))
  await settle()
  expect(ghCalls()).toHaveLength(checksBefore)
  expect(openPrs(host.events)).toEqual([])
})

test("a PR created just before the command started still counts as new", async () => {
  const directory = project()
  const host = await startPlugin({ session: sessionTree({ ses_a: null }, directory) })
  jest.useFakeTimers()
  fakeGh([prView(new Date(Date.now() - 30_000).toISOString())])
  await createWithoutLink(host)
  await nextCheck(SCHEDULE_MS[0])
  await until(() => openPrs(host.events).length === 1)
})

test("keeps asking while gh fails or finds a closed PR, and offers the PR once it's open", async () => {
  const directory = project()
  const host = await startPlugin({ session: sessionTree({ ses_a: null }, directory) })
  jest.useFakeTimers()
  fakeGh([{ args: ["pr", "view"], stderr: 'no pull requests found for branch "feature"', code: 1 }])
  await createWithoutLink(host)
  await nextCheck(SCHEDULE_MS[0])
  expect(jest.getTimerCount()).toBe(1)
  fakeGh([prView(now(), "MERGED")])
  await nextCheck(SCHEDULE_MS[1])
  expect(jest.getTimerCount()).toBe(1)
  fakeGh([{ args: ["pr", "view"], stdout: "not json" }])
  await nextCheck(SCHEDULE_MS[2])
  expect(jest.getTimerCount()).toBe(1)
  expect(openPrs(host.events)).toEqual([])
  fakeGh([prView(now())])
  await nextCheck(SCHEDULE_MS[3])
  await until(() => openPrs(host.events).length === 1)
  expect(jest.getTimerCount()).toBe(0)
})
