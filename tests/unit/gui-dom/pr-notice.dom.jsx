import { afterEach, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { createInbox } from "../../../src/gui/dialog/inbox"
import { createPrActions } from "../../../src/gui/prs/pr-actions"
import { createPrList } from "../../../src/gui/prs/pr-list"
import { createPrLoads } from "../../../src/gui/prs/pr-loads"
import { context, show, ui as controls } from "./support"

const NOTICE = "Some repositories couldn't be read: acme."
const ui = { ...controls, Loader: () => <i /> }
const pull = (number) => ({
  ...{ id: `PR_${number}`, repo: "o/r", number, title: `Change ${number}`, branch: "topic", url: "", updated: 0 },
  ...{ state: "open", draft: false, review: "", checks: "" },
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
let done = () => {}
afterEach(() => done())

test("refused repositories are said quietly in the PR list and the Inbox, and a refresh leaves that in place", async () => {
  const [prs, setPrs] = createSignal()
  const [query, setQuery] = createSignal("")
  const ctx = context({ ui, plural: (key) => key, sessions: { current: () => undefined }, add() {} })
  const answers = {}
  const ask = ({ only }) => new Promise((resolve) => (answers[only] = resolve))
  const rpc = {
    githubPullRequestList: ask,
    githubPullRequestStatuses: async () => ({ status: "ok", statuses: {} }),
  }
  const nothing = () => undefined
  const loads = createPrLoads()
  const { loadPrs } = createPrActions(() => ({
    ...{ ctx, loads, prs, setPrs, gitDirectories: () => [], gitRpc: () => rpc, scheduleBranchPrs: nothing },
    ...{ requests: { wrap: (target) => target }, setPrsLoadedAt: nothing, setPrsRefreshError: nothing },
  }))
  const stores = {
    folders: { value: { hidden: [] } },
    sprintPrs: { value: { shown: false } },
    snoozed: { ready: () => true, value: { list: [] }, set() {} },
  }
  const common = { ctx, ui, stores, gitDirectories: () => [], gitStates: () => ({}), labelNow: () => 0, prs }
  const PrList = createPrList({
    ...common,
    ...{ prQuery: query, setPrQuery: setQuery, prView: () => "mine", setPrFilter: nothing, loadPrs },
    ...{ prSegments: () => ["mine", "requested"], prsLoadedAt: () => 0, prsLoading: loads.prsLoading },
    ...{ prsRefreshError: nothing, sprintTickets: () => [], sprint: nothing, watchPrLists() {} },
    ...{ pastedLink: nothing, RefreshButton: () => null, PrUpdated: () => null, ReviewPrMark: () => null },
    ...{ PrMark: () => null, listedBranchPr: (pr) => ({ pr }), prSummary: () => "" },
  })
  const inbox = createInbox({
    ...common,
    ...{ activeQuery: query, setActiveQuery: setQuery, gitFailures: () => [], allActiveSessions: () => [] },
    ...{ branchPr: nothing, server: nothing, collisions: () => [], loads, listedBranchPr: (pr) => ({ pr }) },
    ...{ prReadiness: nothing, prFacts: () => [], openListed: nothing },
  })
  const reply = async (notice) => {
    const load = loadPrs()
    await settle()
    answers.mine({ status: "ok", repos: ["o/r"], folders: {}, prs: [pull(1)] })
    await settle()
    const between = prs().notice
    answers.requested({ status: "ok", repos: ["o/r"], folders: {}, prs: [], requested: [pull(2)], notice })
    await load
    return between
  }
  await reply(NOTICE)
  done = show(() => (
    <>
      <section>
        <PrList />
      </section>
      <section>
        <inbox.List loadPrs={loadPrs} prsComing={() => false} onTab={nothing} />
      </section>
    </>
  ))
  const said = () => [...document.querySelectorAll("section")].map((part) => part.textContent.split(NOTICE).length - 1)
  expect(said()).toEqual([1, 1])
  expect(document.body.textContent).toContain("Change 1")
  expect(document.querySelector('[role="alert"]')).toBeNull()
  const lines = [...document.querySelectorAll('[role="status"]')]
  expect(await reply(NOTICE)).toBe(NOTICE)
  expect([...document.querySelectorAll('[role="status"]')]).toEqual(lines)
  await reply(undefined)
  expect(said()).toEqual([0, 0])
})

test("Review requested that couldn't be read says so instead of that nothing is waiting", async () => {
  const [prs, setPrs] = createSignal()
  const [error, setError] = createSignal()
  const ctx = context({ ui, plural: (key) => key, sessions: { current: () => undefined }, add() {} })
  const nothing = () => undefined
  const loads = createPrLoads()
  let requested
  const rpc = {
    githubPullRequestList: ({ only }) =>
      only === "mine" ? Promise.resolve({ status: "ok", repos: ["o/r"], folders: {}, prs: [] }) : requested(),
    githubPullRequestStatuses: async () => ({ status: "ok", statuses: {} }),
  }
  const { loadPrs } = createPrActions(() => ({
    ...{ ctx, loads, prs, setPrs, gitDirectories: () => [], gitRpc: () => rpc, scheduleBranchPrs: nothing },
    ...{ requests: { wrap: (target) => target }, setPrsLoadedAt: nothing, setPrsRefreshError: setError },
  }))
  const PrList = createPrList({
    ...{ ctx, ui, stores: {}, prs, prQuery: () => "", setPrQuery: nothing, prView: () => "requested" },
    ...{ setPrFilter: nothing, loadPrs, prSegments: () => ["mine", "requested"], prsLoadedAt: () => 0 },
    ...{ prsLoading: loads.prsLoading, prsRefreshError: error, sprintTickets: () => [], sprint: nothing },
    ...{ watchPrLists() {}, pastedLink: nothing, labelNow: () => 0, RefreshButton: () => null },
    EmptyState: (props) => <p>{props.children}</p>,
  })
  done = show(() => <PrList />)
  const text = () => document.body.textContent
  let answer
  requested = () => new Promise((resolve) => (answer = resolve))
  const first = loadPrs()
  await settle()
  expect(text()).toContain("prs.loading")
  expect(text()).not.toContain("prs.noneRequested")
  answer({ status: "error", message: "HTTP 502\nmore" })
  await first
  expect(error()).toBe("prs.step.requested: HTTP 502")
  expect(document.querySelector('[role="alert"]')).not.toBeNull()
  expect(text()).toContain("prs.failed")
  expect(text()).not.toContain("prs.noneRequested")

  requested = () => Promise.reject(new Error("lost"))
  await loadPrs()
  expect(error()).toBe("prs.step.requested")

  requested = async () => ({ status: "ok", repos: ["o/r"], folders: {}, prs: [], requested: [] })
  await loadPrs()
  expect(error()).toBeUndefined()
  expect(text()).toContain("prs.noneRequested")
})
