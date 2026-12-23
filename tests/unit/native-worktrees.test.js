import { afterEach, beforeEach, expect, test } from "bun:test"
import { worktrees } from "../../gui/worktrees"
import { runReport } from "../../gui/git-report"
import { tasks } from "../support/tasks"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

const directory = "/work/app-topic"
const canonical = "/work/app"

function host(answers, { bare = false, tabs = [], empty = true, request } = {}) {
  const toasts = []
  const progress = []
  const requests = []
  const fixed = []
  const opened = []
  const closed = []
  const git = { failures: new Map(), show() {}, fix: (run) => fixed.push([runReport(run), run.fixIn]) }
  const ctx = {
    Disposing: { Connect() {} },
    services: {
      Server: {
        IsLive: () => true,
        EncodeUri: encodeURIComponent,
        RequestAsync: async (method, path, body) => {
          const reply = request?.(method, path)
          if (reply) return reply
          if (method === "GET") return { ok: true, json: { data: [] } }
          requests.push(body.force)
          return answers.shift()
        },
      },
      Dialog: { IsOpen: () => false, AnyOpen: () => false, ConfirmAsync: async () => true },
      Toast: {
        Show: (toast) => {
          const shown = { ...toast, open: true }
          if (toast.variant === "loading") progress.push(shown)
          else toasts.push(toast)
          return { Dismiss: () => (shown.open = false) }
        },
        Error: (title) => toasts.push({ title }),
      },
      Tabs: { List: () => tabs, Open: (tab) => opened.push(tab), Close: (id) => closed.push(id) },
      Composer: { IsEmpty: () => empty },
      Sessions: { Routed: () => undefined },
      System: { Now: () => 1, RandomId: () => "run" },
    },
  }
  const states = (bare ? [directory] : [directory, canonical]).map((path) => ({
    directory: path,
    branch: "topic",
    head: "1",
    changes: 0,
  }))
  const data = {
    projects: () => [{ id: "p", canonical, directories: [canonical, directory] }],
    rpc: async () => ({ states }),
    index: { list: () => [] },
    agents: { running: new Map() },
    archiving: new Set(),
    refresh() {},
  }
  return { trees: worktrees(ctx, data, () => false, git), data, git, progress, toasts, requests, fixed, opened, closed }
}

test("a worktree that can't be removed says why, stays in the Inbox and can be fixed from the main folder", async () => {
  const message = "fatal: cannot remove a locked working tree, lock reason: on a USB drive"
  const { trees, git, toasts, requests, fixed } = host([
    { ok: false, json: { data: { message: "contains modified files", forceRequired: true } } },
    { ok: false, json: { data: { message } } },
    { ok: true, json: {} },
  ])
  await trees.run("worktree-remove", directory)
  expect(requests).toEqual([false, true])
  expect(toasts).toMatchObject([{ variant: "error", title: "Couldn't delete app-topic", description: message }])
  expect([...git.failures.values()]).toMatchObject([
    { title: "Delete worktree", output: message, plan: { directory, action: "remove" } },
  ])
  toasts[0].actions[0].run()
  const [report, folder] = fixed[0]
  expect(folder).toBe(canonical)
  expect(report).toMatchObject({ directory, output: message, source: "Loom's Delete worktree" })
  expect(report.action).toContain("discarding its uncommitted changes as I confirmed")
  await trees.run("worktree-remove", directory)
  expect(git.failures.size).toBe(0)
})

test("a refusal without a reason still offers a fix", async () => {
  const { trees, toasts } = host([{ ok: false, json: undefined }])
  await trees.run("worktree-remove", directory)
  expect(toasts[0].description).toBe("OpenCode could not remove the worktree.")
  expect(toasts[0].actions[0].label).toBe("Fix in new session")
})

test("a worktree of a bare repository can be deleted", async () => {
  const { trees, toasts, requests } = host([{ ok: true, json: {} }], { bare: true })
  await trees.run("worktree-remove", directory)
  expect(requests).toEqual([false])
  expect(toasts).toMatchObject([{ title: "Worktree deleted" }])
})

test("deleting a worktree leaves its open draft, and closes the draft only when it's empty", async () => {
  const draft = { id: "draft", kind: "draft", server: "local", directory: directory + "/src", active: true }
  const main = [{ server: "local", directory: canonical }]
  for (const [tab, empty, opens, closes] of [
    [draft, true, main, ["draft"]],
    [draft, false, main, []],
    [{ ...draft, active: false }, true, [], []],
    [{ ...draft, server: "remote" }, true, [], []],
    [{ ...draft, directory: canonical }, true, [], []],
  ]) {
    const { trees, opened, closed } = host([{ ok: true, json: {} }], { tabs: [tab], empty })
    await trees.run("worktree-remove", directory)
    expect(opened).toEqual(opens)
    expect(closed).toEqual(closes)
  }
})

test("a session whose archiving fails with its worktree gone isn't left marked as archiving", async () => {
  const row = { id: "s", projectID: "p", title: "One", location: { directory }, time: { created: 1, updated: 1 } }
  const request = (method, path) => {
    if (method === "PATCH") throw new Error("Connection lost")
    if (method === "GET") return { ok: true, json: { data: path.startsWith("/api/session?") ? [row] : row } }
  }
  const { trees, data, toasts } = host([{ ok: true, json: {} }], { request })
  await trees.run("worktree-remove", directory)
  expect(toasts).toEqual([{ title: "Worktree removed. Could not archive 1 sessions." }])
  expect(data.archiving.size).toBe(0)
})

test("deleting a worktree reports its progress until it's gone, and quick work reports nothing", async () => {
  const reply = Promise.withResolvers()
  const slow = host([reply.promise])
  const removing = slow.trees.run("worktree-remove", directory)
  await new Promise((resolve) => setImmediate(resolve))
  timers.step()
  expect(slow.progress).toMatchObject([{ title: "Deleting worktree", description: directory, open: true }])
  reply.resolve({ ok: true, json: {} })
  await removing
  expect(slow.progress[0].open).toBe(false)

  const quick = host([{ ok: true, json: {} }])
  await quick.trees.run("worktree-remove", directory)
  timers.step()
  expect(quick.progress).toEqual([])
})
