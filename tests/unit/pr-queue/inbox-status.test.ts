import { expect, test } from "bun:test"
import type { PullRequests } from "../../../src/rpc/github-types"
import { inboxPrStatus } from "../../support/seams"

const lists = (changes: Partial<PullRequests>): PullRequests => ({
  status: "ok",
  repos: [],
  folders: {},
  prs: [],
  requested: [],
  ...changes,
})

test("the Inbox says what it can't show of the pull requests", () => {
  const read = { loading: false, settled: true }
  const status = (prs?: PullRequests, changes = {}) => inboxPrStatus({ prs, ...read, ...changes })
  expect(status(lists({}))).toBeUndefined()
  expect(status()).toBeUndefined()
  expect(status(undefined, { loading: true })?.key).toBe("prs.loading")
  expect(status(lists({ status: "logged-out" }))?.key).toBe("prs.loggedOut")
  expect(status(lists({ status: "missing" }))).toBeUndefined()
  expect(status(lists({ status: "error", message: "HTTP 502\ndetails" }))).toEqual({
    key: "prs.failed",
    message: "HTTP 502",
  })
  expect(status(lists({ status: "error" }), { loading: true })?.key).toBe("prs.loading")
  expect(status(lists({}), { refreshError: "HTTP 502" })).toEqual({ key: "prs.refreshFailed", message: "HTTP 502" })
  // A refresh over a list that loaded isn't announced.
  expect(status(lists({}), { loading: true })).toBeUndefined()
})

test("review requests that failed are named only once nothing is loading", () => {
  const prs = lists({ requested: undefined })
  expect(inboxPrStatus({ prs, loading: false, settled: false })).toBeUndefined()
  expect(inboxPrStatus({ prs, loading: false })).toBeUndefined()
  expect(inboxPrStatus({ prs, loading: false, settled: true })?.list).toBe("prs.step.requested")
})
