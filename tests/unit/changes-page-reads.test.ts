import { afterEach, expect, test } from "bun:test"
import { pageReads } from "../../src/changes-panel/page-reads"

const original = Object.getOwnPropertyDescriptor(globalThis, "window")
afterEach(() => {
  if (original) Object.defineProperty(globalThis, "window", original)
  else Reflect.deleteProperty(globalThis, "window")
})

test("the page waits longer than a commit and its push may each take", async () => {
  const delays: number[] = []
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { setTimeout: (_run: () => void, delay: number) => delays.push(delay), clearTimeout() {} },
  })
  const session: Parameters<typeof pageReads>[0] = {
    sessionId: "one",
    directory: "/repo",
    tab: "changes",
    send: () => true,
  }
  const reads = pageReads(session)
  const commit = reads.request("gitCommit", {})
  const list = reads.request("gitChanges", {})
  reads.close()
  expect(await Promise.allSettled([commit, list])).toMatchObject([{ status: "rejected" }, { status: "rejected" }])
  expect(delays[0]).toBeGreaterThan(2 * 5 * 60_000)
  expect(delays[1]).toBe(30_000)
})
