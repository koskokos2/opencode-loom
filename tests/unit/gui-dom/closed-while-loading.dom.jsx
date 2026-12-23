import { expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createPrActions } from "../../../src/gui/prs/pr-actions"
import { createPrLoads } from "../../../src/gui/prs/pr-loads"
import { createSprintPolling } from "../../../src/gui/prs/sprint-polling"

const row = (number) => ({ id: `PR_${number}`, repo: "acme/web", number, title: "Old", review: "", checks: "" })
const read = (number, state) => ({ ...row(number), repo: "Acme/web", title: "Read", review: "APPROVED", state })
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

/** The three lists, whose requests wait until `answer` names their method; every list then brings PRs 1 and 2. */
function lists({ split = true } = {}) {
  return createRoot((dispose) => {
    const [prs, setPrs] = createSignal()
    const [sprint, setSprint] = createSignal()
    const held = []
    const asked = []
    const wait = (method, reply) => {
      asked.push(method)
      return new Promise((resolve) => held.push({ method, done: () => resolve(reply) }))
    }
    const all = { status: "ok", repos: [], folders: {} }
    const rpc = {
      githubPullRequestList: ({ only }) => {
        if (!split) return Promise.reject(new Error("Unknown method"))
        const rows = [row(1), row(2)]
        return wait(only, { ...all, prs: only === "mine" ? rows : [], requested: only === "mine" ? undefined : rows })
      },
      githubPullRequests: () => wait("full", { ...all, prs: [row(1), row(2)], requested: [row(1), row(2)] }),
      githubPullRequestStatuses: ({ ids }) =>
        wait("statuses", {
          status: "ok",
          statuses: Object.fromEntries(ids.map((id) => [id, { review: "REVIEW_REQUIRED", checks: "PENDING" }])),
        }),
      linearSprintPrs: () => wait("sprint", { ...all, cycles: [], tickets: [{ id: "T", prs: [row(1), row(2)] }] }),
    }
    const nothing = () => undefined
    const deps = {
      ctx: { t: (key) => key },
      gitDirectories: () => [],
      gitRpc: () => rpc,
      hiddenTeamsKey: () => "",
      loads: createPrLoads(),
      prs,
      requests: { wrap: (target) => target },
      scheduleBranchPrs: nothing,
      setLinearReady: nothing,
      setPrs,
      setPrsLoadedAt: nothing,
      setPrsRefreshError: nothing,
      setSprint,
      setSprintLoadedAt: nothing,
      setSprintRefreshError: nothing,
      setSprintTriedAt: nothing,
      sprint,
      stores: { sprintTeams: { value: { hidden: [] } } },
    }
    const { loadPrs, setListedPrStatus } = createPrActions(() => deps)
    const { loadSprint } = createSprintPolling(() => deps)
    const answer = async (...methods) => {
      for (const item of held.splice(0))
        if (!methods.length || methods.includes(item.method)) item.done()
        else held.push(item)
      await settle()
    }
    return {
      answer,
      dispose,
      panel: (number, state) => setListedPrStatus(read(number, state), 0),
      load: async () => {
        void loadPrs()
        void loadSprint(true)
        await settle()
      },
      loads: () => ["mine", "sprint"].map((method) => asked.filter((name) => name === method).length),
      finish: async () => {
        for (let i = 0; i < 5; i++) await answer()
      },
      shown: () => [prs()?.prs, prs()?.requested, sprint()?.tickets[0].prs],
      numbers: () => [prs()?.prs, prs()?.requested, sprint()?.tickets[0].prs].map((l) => l?.map((pr) => pr.number)),
    }
  })
}
const every = (value) => [value, value, value]

for (const state of ["MERGED", "CLOSED"])
  test(`a PR that is ${state.toLowerCase()} while the lists load stays out of them`, async () => {
    const view = lists()
    // Also on a first load, when there are no rows yet to take it out of.
    await view.load()
    view.panel(1, state)
    await view.answer("mine", "requested", "sprint")
    expect(view.numbers()).toEqual(every([2]))
    await view.finish()
    expect(view.numbers()).toEqual(every([2]))

    await view.load()
    await view.answer("mine")
    view.panel(2, state)
    await view.finish()
    // PR 1 was closed before this load started, so its answer decides.
    expect(view.numbers()).toEqual(every([1]))
    view.dispose()
  })

test("a server that only has the full list can't bring a merged PR back either", async () => {
  const view = lists({ split: false })
  await view.load()
  view.panel(1, "MERGED")
  await view.finish()
  expect(view.numbers()).toEqual(every([2]))
  view.dispose()
})

test("a PR closed and reopened while the lists load stays, as the panel last read it", async () => {
  const view = lists()
  await view.load()
  view.panel(1, "CLOSED")
  view.panel(1, "OPEN")
  await view.answer("mine", "requested", "sprint")
  expect(view.numbers()).toEqual(every([1, 2]))
  for (const rows of view.shown()) expect(rows[0]).toMatchObject({ title: "Read", review: "APPROVED" })
  await view.finish()
  expect(view.numbers()).toEqual(every([1, 2]))
  view.dispose()
})

test("a PR reopened after the load is back with the next one", async () => {
  const view = lists()
  await view.load()
  await view.finish()
  view.panel(1, "CLOSED")
  expect(view.numbers()).toEqual(every([2]))
  await view.load()
  await view.finish()
  expect(view.numbers()).toEqual(every([1, 2]))
  view.dispose()
})

test("a PR reopened after its closing took it out of a load comes back without a refresh", async () => {
  const view = lists()
  await view.load()
  view.panel(1, "CLOSED")
  await view.answer("mine", "requested", "sprint")
  expect(view.numbers()).toEqual(every([2]))
  view.panel(1, "OPEN")
  await view.finish()
  expect(view.numbers()).toEqual(every([1, 2]))
  expect(view.loads()).toEqual([2, 2])

  // Closed before the load, which may have been answered before the PR was reopened.
  view.panel(1, "CLOSED")
  await view.load()
  view.panel(1, "OPEN")
  await view.finish()
  expect(view.loads()).toEqual([4, 4])
  view.dispose()
})
