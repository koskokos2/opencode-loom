import { afterEach, beforeEach, expect, test } from "bun:test"
import { find, host, loadGui, signal, tasks, words } from "../support/native-host"

const listed = {
  id: "pr",
  repo: "example/demo",
  number: 17,
  title: "Retry uploads",
  url: "https://github.com/example/demo/pull/17",
  state: "open",
  branch: "retry",
  base: "main",
  updated: 500,
  review: "",
  checks: "",
}
const branchPr = { ...listed, headSha: "a".repeat(40), checks: "FAILURE", updated: undefined }
const statuses = { pr: { review: "REVIEW_REQUIRED", checks: "SUCCESS" } }

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

/** A window's Inbox over the real PR lists. `local` is the PR as the sidebar knows it. */
function inboxWindow({ stores = {}, local, github = {} } = {}) {
  const { createInbox } = loadGui("inbox.js")
  const { createPrData } = require("../../gui/pr-data.js")
  const app = host({ stores })
  app.ctx.FocusChanged = signal()
  let generation = 0
  const folder = { path: "/work", name: "work", items: [] }
  const reply = { updated: 500, statuses, ...github }
  const data = {
    groups: () => ({ groups: [folder], pinned: [] }),
    index: { list: () => [] },
    prefs: { options: () => ({ hidden: new Set() }) },
    unread: () => new Set(),
    git: new Map(),
    prs: new Map(local ? [["/work", local]] : []),
    agents: { conflicts: () => [], children: new Map() },
    generation: () => generation,
    onBranchPrs: () => {},
    refreshBranches: () => {},
    rpc: async (method, { only }) => {
      if (method === "githubPullRequestStatuses") {
        await reply.wait
        return { status: "ok", statuses: reply.statuses }
      }
      if (reply.down?.includes(only)) return { status: "error", message: "GitHub is down" }
      const rows = [{ ...listed, updated: reply.updated }]
      return {
        status: "ok",
        prs: only === "mine" && local ? rows : [],
        requested: only !== "mine" && !local ? rows : [],
      }
    },
  }
  const records = createPrData(app.ctx, data, () => false)
  const reader = { comments: { label: () => "" } }
  const inbox = createInbox(app.ctx, data, { git: { failures: new Map() } }, { records, reader }, () => {})
  app.state.dialog = "switcher"
  return {
    ...app,
    inbox,
    data,
    reply,
    snoozed: app.ctx.services.Store.Value("snoozed", { list: [] }),
    asleep: () => !words(inbox.render()).some((text) => text.includes("Retry uploads")),
    open: async () => {
      inbox.count()
      await timers.settle()
      inbox.start()
      await timers.settle()
    },
    refresh: async () => {
      await records.readLists(true)
      inbox.count()
      await timers.settle()
    },
    /** The sidebar's own read of the PR, which leaves the lists as they were. */
    branchRead: async (pr) => {
      data.prs.set("/work", pr)
      generation++
      inbox.count()
      await timers.settle()
    },
    snooze: async (choice = "update") => {
      app.state.choice = choice
      find(inbox.render(), "loom-later-pr:example/demo#17").onPress()
      await timers.settle()
    },
  }
}
async function snoozed(local) {
  const first = inboxWindow({ local })
  await first.open()
  await first.snooze()
  expect(first.asleep()).toBe(true)
  return { stores: { snoozed: structuredClone(first.snoozed.Get()) }, local }
}

test("a snoozed PR stays asleep while a restarted window loads its lists", async () => {
  for (const local of [branchPr, undefined]) {
    const saved = await snoozed(local)
    const reply = Promise.withResolvers()
    const next = inboxWindow({ ...saved, github: { wait: reply.promise } })
    await next.open()
    expect(next.asleep()).toBe(true)
    reply.resolve()
    await timers.settle()
    expect(next.asleep()).toBe(true)
    expect(next.snoozed.Get()).toEqual(saved.stores.snoozed)
  }
})

test("a snoozed PR stays asleep through a reconnect and a failed list", async () => {
  const window = inboxWindow(await snoozed(branchPr))
  await window.open()
  const { Connected } = window.ctx.services.Server
  Connected.Fire(false)
  expect(window.asleep()).toBe(true)
  window.reply.down = ["requested"]
  Connected.Fire(true)
  await window.open()
  expect(window.asleep()).toBe(true)
  window.reply.down = ["mine", "requested"]
  await window.refresh()
  expect(window.asleep()).toBe(true)
})

test("an update made while the window was closed still wakes the PR", async () => {
  const mine = await snoozed(branchPr)
  const commented = inboxWindow({ ...mine, github: { updated: 501 } })
  await commented.open()
  expect(commented.asleep()).toBe(false)
  await timers.settle()
  expect(commented.snoozed.Get().list).toEqual([])

  // The sidebar's own copy is enough, before any list loads.
  const pushed = inboxWindow({ ...mine, local: { ...branchPr, headSha: "b".repeat(40) } })
  expect(pushed.asleep()).toBe(false)

  const failed = inboxWindow({
    ...(await snoozed(undefined)),
    github: { statuses: { pr: { ...statuses.pr, checks: "FAILURE" } } },
  })
  await failed.open()
  expect(failed.asleep()).toBe(false)
})

test("a PR snoozed before its checks load takes them in, and wakes when they change", async () => {
  const reply = Promise.withResolvers()
  const window = inboxWindow({ github: { wait: reply.promise } })
  await window.open()
  await window.snooze()
  reply.resolve()
  await timers.settle()
  expect(window.asleep()).toBe(true)
  await timers.settle()
  window.reply.statuses = { pr: { ...statuses.pr, checks: "FAILURE" } }
  await window.refresh()
  expect(window.asleep()).toBe(false)
})

test("the first comment on a snoozed PR wakes it before the lists are read again", async () => {
  const window = inboxWindow(await snoozed(branchPr))
  await window.open()
  expect(window.asleep()).toBe(true)
  await window.branchRead({ ...branchPr, othersCommentedAt: 900 })
  expect(window.asleep()).toBe(false)
  expect(window.snoozed.Get().list).toEqual([])
})

test("a window whose lists are older leaves another window's snooze alone", async () => {
  for (const local of [branchPr, undefined]) {
    const fresh = inboxWindow({ local, github: { updated: 700 } })
    await fresh.open()
    await fresh.snooze()
    const behind = inboxWindow({ local })
    await behind.open()
    expect(behind.asleep()).toBe(false)
    const { list } = structuredClone(fresh.snoozed.Get())
    behind.snoozed.Set({ list })
    expect(behind.asleep()).toBe(true)
    await timers.settle()
    expect(behind.snoozed.Get().list).toEqual(list)
    behind.reply.updated = 800
    await behind.refresh()
    expect(behind.asleep()).toBe(false)
  }
})

test("a commit that starts no checks ends Until checks finish, once they have had time to start", async () => {
  const running = { ...branchPr, checks: "PENDING" }
  const pushed = { ...branchPr, checks: undefined, headSha: "b".repeat(40), mergeState: "CLEAN", review: "APPROVED" }
  const start = async () => {
    const window = inboxWindow({ local: running })
    await window.open()
    await window.snooze("checks")
    expect(window.asleep()).toBe(true)
    await window.branchRead(pushed)
    expect(window.asleep()).toBe(true)
    return window
  }
  const idle = await start()
  idle.ctx.services.System.Now = () => 1000 + 2 * 60_000
  expect(idle.asleep()).toBe(false)
  await timers.settle()
  expect(idle.snoozed.Get().list).toEqual([])

  const started = await start()
  await started.branchRead({ ...pushed, checks: "PENDING" })
  started.ctx.services.System.Now = () => 1000 + 2 * 60_000
  expect(started.asleep()).toBe(true)
  await started.branchRead({ ...pushed, checks: "SUCCESS" })
  expect(started.asleep()).toBe(false)
})

/** Picks from a row's menu after `change` happened behind it. */
async function pick(window, choice, change, key = "loom-later-pr:example/demo#17") {
  const { services } = window.ctx
  const said = []
  services.Toast.Show = ({ title }) => said.push(title)
  services.System.CopyText = (text) => said.push(text)
  const menu = Promise.withResolvers()
  services.Menu.OpenAsync = () => menu.promise
  const node = find(window.inbox.render(), key)
  if (node.onContextMenu) node.onContextMenu({ x: 1, y: 1 })
  else node.onPress()
  await change()
  menu.resolve(choice)
  await timers.settle()
  return said
}

test("a choice counts when checks and reviews arrive while the menu is open", async () => {
  for (const choice of ["tomorrow", "update"]) {
    const reply = Promise.withResolvers()
    const window = inboxWindow({ github: { wait: reply.promise } })
    await window.open()
    const said = await pick(window, choice, async () => {
      reply.resolve()
      await timers.settle()
    })
    expect([window.asleep(), said]).toEqual([true, []])
  }
})

test("a PR that changed while the menu was open is snoozed until tomorrow, but not until an update it already had", async () => {
  const push = (window) => () => window.branchRead({ ...branchPr, headSha: "b".repeat(40) })
  const window = inboxWindow({ local: branchPr })
  await window.open()
  const said = await pick(window, "update", push(window))
  expect(said).toEqual(["This item changed in the meantime, so it wasn't snoozed."])
  expect([window.asleep(), window.snoozed.Get().list]).toEqual([false, []])
  expect(await pick(window, "copy", push(window), "loom-choice-pr:example/demo#17")).toEqual([branchPr.url])

  const tomorrow = inboxWindow({ local: branchPr })
  await tomorrow.open()
  expect(await pick(tomorrow, "tomorrow", push(tomorrow))).toEqual([])
  expect(tomorrow.asleep()).toBe(true)
})

test("a folder pushed again still opens its changes, and one with nothing left to push says so", async () => {
  const window = inboxWindow()
  const opened = []
  window.data.changes = { restore: (path) => opened.push(path) }
  const commits = (ahead) => async () => {
    window.data.git.set("/work", { directory: "/work", branch: "main", head: "a", ahead })
    await window.branchRead(undefined)
  }
  await commits(1)()
  expect(await pick(window, "open", commits(2), "loom-choice-git:/work")).toEqual([])
  expect(opened).toEqual(["/work"])
  expect(await pick(window, "open", commits(0), "loom-choice-git:/work")).toEqual([
    "This item is no longer in the Inbox.",
  ])
  expect(opened).toEqual(["/work"])
})
