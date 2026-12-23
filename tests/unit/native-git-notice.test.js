import { expect, mock, test } from "bun:test"
import { progressNotice, resultNotice } from "../../gui/git-notice"

// Desktop provides this module at runtime.
mock.module("@opencode/ui", () => ({}))
const { installGit } = await import("../../gui/git-actions")

// Stands in for the host services these actions register with but don't use here.
const inert = new Proxy(() => {}, {
  get: (_, name) => (name === "then" || typeof name === "symbol" ? undefined : inert),
  apply: () => inert,
})
const withInert = (known) => new Proxy(known, { get: (target, name) => target[name] ?? inert })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function host(replies) {
  const state = { directory: "/repo", branch: "main", head: "1", upstream: "origin/main", changes: 0 }
  const toasts = []
  const opened = []
  const services = withInert({
    Dialog: {
      IsOpen: () => false,
      AnyOpen: () => false,
      Open: (id) => opened.push(id),
      Close() {},
      ConfirmAsync: async () => true,
    },
    System: { RandomId: () => "run", Now: () => 1 },
    Toast: {
      Show(spec) {
        const toast = { ...spec, open: true }
        toasts.push(toast)
        return { Dismiss: () => (toast.open = false) }
      },
      Error: (title) => toasts.push({ title, open: true }),
    },
    Store: { Value: (_, value) => ({ Get: () => value, Set() {}, Version: () => 0, Changed: inert }) },
  })
  const ctx = withInert({ services })
  const data = {
    rpc: async (method) => (method === "gitState" ? { states: [state] } : replies.shift()),
    git: new Map([["/repo", state]]),
    prs: new Map(),
    groups: () => [],
    projects: () => [],
    index: { list: () => [] },
    agents: { running: new Map() },
    invalidate() {},
    refreshFolder() {},
  }
  return { git: Object.assign(installGit(ctx, data), { state }), toasts, opened }
}

test("a routine pull reports progress and success in notices without opening the output", async () => {
  let finish
  const { git, toasts, opened } = host([new Promise((resolve) => (finish = resolve))])
  const pull = git.request("pull", "/repo")
  await settle()
  expect(toasts).toMatchObject([{ variant: "loading", title: "Pull main", open: true }])
  finish({ ok: true, output: "Already up to date." })
  await pull
  expect(toasts).toMatchObject([{ open: false }, { variant: "success", title: "Pull main completed", open: true }])
  expect(opened).toEqual([])
  toasts[1].actions[0].run()
  expect(opened).toEqual(["git-output"])
})

test("retrying a blocked pull replaces its failure notice", async () => {
  const { git, toasts, opened } = host([
    { ok: false, output: "error: Your local changes would be overwritten by merge:\n\tfile.txt" },
    { ok: true, output: "Updated", stashBackup: "abc" },
  ])
  await git.request("pull", "/repo")
  expect(toasts[1]).toMatchObject({ variant: "error", persistent: true, open: true })
  expect(toasts[1].actions.map((a) => a.label)).toEqual(["Stash, pull and reapply", "Show output"])
  toasts[1].actions[0].run()
  await settle()
  expect(toasts.filter((t) => t.open)).toMatchObject([{ variant: "success", actions: [{ label: "View backup" }] }])
  expect(opened).toEqual([])
})

test("a discard that found nothing in the folder says so", async () => {
  const { git, toasts } = host([
    { ok: true, output: "No local changes to save" },
    { ok: true, output: "Saved working directory and index state On main: x", stashBackup: "abc" },
  ])
  git.state.changes = 1
  await git.request("discard", "/repo")
  expect(toasts.at(-1).title).toBe("No changes to discard in repo")
  await git.request("discard", "/repo")
  expect(toasts.at(-1)).toMatchObject({ variant: "success", title: "Discard changes completed" })
})

test("a discard that stashed everything it could succeeds and names what stayed", async () => {
  const { git, toasts } = host([
    { ok: true, output: "Saved working directory and index state", stashBackup: "abc", remaining: [".claude/"] },
    { ok: true, output: "No local changes to save", remaining: [".claude/"] },
  ])
  git.state.changes = 2
  await git.request("discard", "/repo")
  expect(toasts.at(-1)).toMatchObject({ variant: "success", description: "Left in place: .claude/" })
  expect(toasts.at(-1).actions.map((a) => a.label)).toEqual(["View backup"])
  expect(git.failures.size).toBe(0)
  await git.request("discard", "/repo")
  expect(toasts.at(-1)).toMatchObject({ variant: "error", description: "repo · Left in place: .claude/" })
  expect(git.failures.size).toBe(1)
})

test("a switch whose hook failed keeps its notice open with the output", () => {
  const output =
    "Switched to branch 'topic'\nmissing tool\nwarning: Switched to topic, but its post-checkout hook failed."
  const run = { title: "Switch to topic", plan: { directory: "/repo", action: "switch" }, output }
  const actions = { show() {}, fix() {}, backup() {} }
  const labels = (done) => {
    const notice = resultNotice({ ...run, done }, actions)
    expect(notice).toMatchObject({
      variant: "success",
      persistent: true,
      description: "Switched to topic, but its post-checkout hook failed.",
    })
    return notice.actions.map((a) => a.label)
  }
  expect(labels({ ok: true })).toEqual(["Show output"])
  expect(labels({ ok: true, stashBackup: "abc" })).toEqual(["View backup", "Show output"])
})

test("notices offer a fix for failures but never a retry when the result is unknown", () => {
  const actions = { show() {}, fix() {}, backup() {} }
  const run = { title: "Push main", plan: { directory: "/repo" }, output: "fatal: remote offline", done: { ok: false } }
  expect(progressNotice(run, actions)).toMatchObject({ variant: "loading", persistent: true })
  const failed = resultNotice(run, actions)
  expect(failed.description).toBe("repo · Remote offline")
  expect(failed.actions.map((a) => a.label)).toEqual(["Fix in new session", "Show output"])
  const unknown = resultNotice({ ...run, unconfirmed: true }, actions)
  expect(unknown).toMatchObject({ title: "Push main · Result unknown", persistent: true })
  expect(unknown.actions.map((a) => a.label)).toEqual(["Show output"])
})
