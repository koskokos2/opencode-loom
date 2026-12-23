import { afterEach, beforeEach, expect, test } from "bun:test"
import { find, host, loadGui, signal, tasks, words } from "../support/native-host"

const pr = {
  id: "pr1",
  repo: "example/demo",
  number: 1,
  title: "Change 1",
  url: "https://github.com/example/demo/pull/1",
  state: "open",
  branch: "topic",
  updated: 500,
  headSha: "a",
}
const ok = { status: "ok", cycles: [], folders: {}, tickets: [{ id: "DEMO-1", title: "Cache", url: "", prs: [pr] }] }
const failure = (status, message) => ({ status, message, cycles: [], folders: {}, tickets: [] })
const SIGN_IN = "Sign in to the GitHub CLI with gh auth login to list pull requests."

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

/** The PRs tab on its Sprint list, with the server's replies in `env.reply`. */
async function sprintTab(reply) {
  const { createPrData } = loadGui("pr-data.js")
  const { createPrPicker } = require("../../gui/picker-prs.js")
  const { ctx, state } = host({ routed: { id: "here", serverId: "local", directory: "/work" } })
  const env = { reply, now: 100_000 }
  const reads = []
  ctx.FocusChanged = signal()
  ctx.services.System.Now = () => env.now
  const rpc = async (method, input) => {
    if (method === "linearSprintPrs") {
      reads.push(input)
      return env.reply
    }
    if (method === "githubPullRequestStatuses") return { status: "ok", statuses: {} }
    return { status: "ok", prs: [], requested: [], folders: {}, repos: [] }
  }
  rpc.lastPrRead = () => 0
  const data = {
    rpc,
    groups: () => ({ groups: [] }),
    generation: () => 0,
    prefs: { options: () => ({ hidden: new Set() }) },
    prs: new Map(),
    refreshBranches() {},
  }
  let watching = () => false
  const records = createPrData(ctx, data, () => watching())
  const picker = createPrPicker(
    ctx,
    data,
    records,
    { comments: { label: () => "" } },
    () => {},
    () => {},
  )
  watching = picker.watching
  state.dialog = "switcher"
  picker.show(true)
  find(picker.render(), "loom-popup-source-sprint").onPress()
  await timers.settle()
  return {
    records,
    reads,
    text: () => words(picker.render()).join("\n"),
    async answer(next) {
      env.reply = next
      env.now += 61_000
      void records.readSprint()
      await timers.settle()
    },
  }
}

test("a loaded Sprint list stays and says why GitHub can't be read, until it can", async () => {
  const view = await sprintTab(ok)
  expect(view.text()).toContain("Change 1")
  for (const [status, message] of [
    ["error", "HTTP 502"],
    ["logged-out", SIGN_IN],
    ["missing", "Install the GitHub CLI to list pull requests."],
  ]) {
    await view.answer(failure(status, message))
    expect(view.text()).toContain("Change 1")
    expect(view.text()).toContain(message)
    expect(view.text().includes("Copy “gh auth login”")).toBe(status === "logged-out")
  }
  await view.answer({ ...ok, refreshError: "HTTP 502" })
  expect(view.text()).toContain("HTTP 502")
  await view.answer(ok)
  expect(view.text()).toContain("Change 1")
  expect(view.text()).not.toContain("HTTP 502")
  expect(view.text()).not.toContain("gh auth login")
})

test("Linear's own sign-in still takes the list's place", async () => {
  const view = await sprintTab(ok)
  await view.answer(failure("needs-auth"))
  expect(view.text()).not.toContain("Change 1")
  expect(view.text()).toContain("Sign in to Linear")
})

test("a first Sprint load says that gh is signed out", async () => {
  const view = await sprintTab(failure("logged-out", SIGN_IN))
  expect(view.text()).toContain(SIGN_IN)
  expect(view.text()).toContain("Copy “gh auth login”")
  expect(view.text()).not.toContain("No open pull requests")
})

test("a Sprint that loaded only in part is reused like any other, until someone asks for a refresh", async () => {
  const { records, reads } = await sprintTab({ ...ok, refreshError: "HTTP 502" })
  const before = reads.length
  await records.readSprint()
  expect(reads).toHaveLength(before)
  expect(records.snapshot().sprintError).toBe("HTTP 502")
  await records.readSprint(true)
  expect(reads.slice(before)).toMatchObject([{ force: true }])
})
