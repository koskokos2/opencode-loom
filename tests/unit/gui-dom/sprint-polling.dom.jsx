import { afterEach, expect, jest, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createPrLoads } from "../../../src/gui/prs/pr-loads"
import { createSprintPolling } from "../../../src/gui/prs/sprint-polling"

afterEach(() => void jest.useRealTimers())

/** A Sprint list on screen whose server is still refreshing, with replies that wait until they're released. */
function refreshing(replies) {
  jest.useFakeTimers()
  const [sprint, setSprint] = createSignal()
  const [shown, setShown] = createSignal(true)
  const [refreshError, setRefreshError] = createSignal()
  const calls = []
  const held = []
  let running = 0
  let most = 0
  const rpc = {
    linearSprintPrs: async ({ poll }) => {
      calls.push(poll)
      most = Math.max(most, ++running)
      const id = `PR_${calls.length}`
      const prs = [{ id, repo: "a/b", number: calls.length, review: "", checks: "" }]
      return { status: "ok", cycles: [], folders: {}, tickets: [{ id: "T", prs }], ...replies() }
    },
    githubPullRequestStatuses: () => new Promise((resolve) => held.push(() => resolve({ status: "ok", statuses: {} }))),
  }
  const nothing = () => undefined
  const loads = createPrLoads()
  const deps = {
    checkLinear: nothing,
    gitDirectories: () => [],
    gitRpc: () => rpc,
    hiddenTeamsKey: () => "",
    loadPrs: async () => {},
    loads,
    prs: nothing,
    prsLoadedAt: () => Date.now(),
    requests: { wrap: (target) => target },
    setLinearReady: nothing,
    setSprint,
    setSprintLoadedAt: nothing,
    setSprintRefreshError: setRefreshError,
    setSprintTriedAt: nothing,
    sprint,
    sprintTriedAt: () => Date.now(),
    stores: { sprintTeams: { value: { hidden: [] } } },
  }
  const { loadSprint, watchPrLists } = createSprintPolling(() => deps)
  const dispose = createRoot((done) => (watchPrLists(shown), done))
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  return {
    calls,
    dispose,
    loadSprint,
    setShown,
    most: () => most,
    refreshError,
    sprint,
    pass: async (ms) => {
      jest.advanceTimersByTime(ms)
      await settle()
    },
    answer: async () => {
      running--
      held.shift()?.()
      await settle()
    },
  }
}

test("the Sprint list follows a refresh to its end when statuses take longer than the wait between polls", async () => {
  let left = 3
  const view = refreshing(() => (--left > 0 ? { refreshing: true } : {}))
  void view.loadSprint(true)
  await view.pass(5_000)
  expect(view.calls).toEqual([false])
  await view.answer()
  await view.pass(1_500)
  expect(view.calls).toEqual([false, true])
  await view.pass(60_000)
  expect(view.calls).toHaveLength(2)
  await view.answer()
  await view.pass(1_500)
  await view.answer()
  expect(view.sprint()?.refreshing).toBeUndefined()
  await view.pass(60_000)
  expect(view.calls).toEqual([false, true, true])
  expect(view.most()).toBe(1)
  view.dispose()
})

test("the Sprint list stops following a refresh nobody watches, and goes on when shown again", async () => {
  const view = refreshing(() => ({ refreshing: true }))
  void view.loadSprint(true)
  await view.pass(5_000)
  view.setShown(false)
  await view.answer()
  await view.pass(60_000)
  expect(view.calls).toHaveLength(1)
  view.setShown(true)
  await view.pass(1_500)
  expect(view.calls).toHaveLength(2)
  view.dispose()
  await view.answer()
  await view.pass(60_000)
  expect(view.calls).toHaveLength(2)
})

test("a failed answer is followed too while Linear is still loading", async () => {
  let failing = true
  const view = refreshing(() => (failing ? { status: "error", message: "HTTP 502", refreshing: true } : {}))
  await view.loadSprint(true)
  failing = false
  await view.pass(1_500)
  expect(view.sprint()?.status).toBe("ok")
  view.dispose()
})

test("a loaded Sprint list stays and says why GitHub can't be read, also when gh is signed out", async () => {
  let reply = {}
  const view = refreshing(() => reply)
  void view.loadSprint(true)
  await view.pass(0)
  await view.answer()
  const listed = view.sprint().tickets
  expect(listed).toHaveLength(1)
  for (const status of ["error", "logged-out", "missing"]) {
    reply = { status, message: `${status}: details`, tickets: [] }
    await view.loadSprint(true)
    expect(view.sprint()).toMatchObject({ status: "ok", tickets: listed })
    expect(view.refreshError()).toBe(`${status}: details`)
  }
  reply = { status: "needs-auth", tickets: [] }
  await view.loadSprint(true)
  expect(view.sprint()?.status).toBe("needs-auth")
  expect(view.refreshError()).toBeUndefined()
  view.dispose()
})

test("a first Sprint load that fails has no list to keep", async () => {
  const view = refreshing(() => ({ status: "logged-out", message: "Sign in", tickets: [] }))
  await view.loadSprint(true)
  expect(view.sprint()?.status).toBe("logged-out")
  expect(view.refreshError()).toBeUndefined()
  view.dispose()
})
