import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, find, host, loadGui, tasks, words } from "../support/native-host"

const listed = { repo: "example/demo", number: 17, title: "Retry uploads", state: "open", branch: "retry", updated: 1 }
const detail = { ...listed, id: "pr", state: "OPEN", localBranch: "retry", base: "main", headSha: "a".repeat(40) }
const session = { id: "session", serverId: "local", directory: "/work" }

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

function picker({
  routed = session,
  origin = listed.repo,
  search,
  lookup,
  checkout,
  groups = [{ path: "/first" }],
  others = [],
} = {}) {
  const { installReview } = loadGui("review-picker.js")
  const app = host({ routed })
  const calls = []
  /** @type {any} */
  const folder = { directory: "/work", branch: "main", head: "b".repeat(40), changes: 0 }
  const toasts = []
  const fixed = []
  app.ctx.services.Toast.Show = (toast) => toasts.push(toast)
  const data = {
    groups: () => ({ groups }),
    projects: () => [{ id: "project", directories: ["/work", ...others.map((state) => state.directory)] }],
    prefs: { options: () => ({ hidden: new Set(["/hidden"]) }) },
    refreshFolder: () => {},
    rpc: async (method, input) => {
      calls.push(method)
      if (method === "githubSearchReviewPrs") return search?.(input) ?? { status: "ok", items: [listed] }
      if (method === "githubPullRequest") return lookup?.() ?? { status: "ok", pr: detail }
      if (method === "githubFolderRepos")
        return { repos: Object.fromEntries(input.directories.map((path) => [path, origin])) }
      if (method === "gitState")
        return { states: [{ ...folder }, ...others].filter((state) => input.directories.includes(state.directory)) }
      if (method === "githubReviewCheckout") return checkout(folder)
      throw new Error(method)
    },
  }
  const editors = []
  let command
  app.ctx.AddCommand = (value) => (command = value)
  const create = app.ctx.CreateEditor
  app.ctx.CreateEditor = () => {
    editors.push(create())
    return editors.at(-1)
  }
  const open = installReview(app.ctx, data, {
    reserve: () => () => {},
    busy: () => false,
    failures: new Map(),
    fix: (run) => fixed.push(run),
    show: () => {},
  })
  const view = () => app.dialogs.get("review-pr").render()
  return { ...app, calls, folder, toasts, fixed, open, view, command: () => command, editor: editors[0] }
}

test("a review from a draft opens the PR in a session of its own", async () => {
  const { open, state, view, editor } = picker({ routed: null })
  state.dialog = "switcher"
  open("/work")
  await timers.settle()
  expect(state.dialog).toBe("review-pr")
  editor.KeyPressed.Fire("Enter")
  await timers.settle()
  find(view(), "loom-review-preview-/work").onPress()
  await timers.settle()
  expect(state.dialog).toBeUndefined()
  expect(state.tabs).toEqual([{ server: "local", sessionId: "created" }])
  expect(state.panels.map(([, options]) => [options.instance, options.sessionId])).toEqual([
    ["pr/example/demo/17", "created"],
    ["changes/example/demo/17", "created"],
  ])
})

test("without a session or a local checkout, the PR opens on GitHub", async () => {
  const draft = picker({ routed: null, origin: "example/other" })
  draft.open("/work", listed)
  await timers.settle()
  expect(words(draft.view())).not.toContain("Open in this session")
  find(draft.view(), "loom-review-preview").onPress()
  expect(draft.state.external).toEqual(["https://github.com/example/demo/pull/17"])
  expect(draft.state.panels).toEqual([])

  const routed = picker({ origin: "example/other" })
  routed.open("/work", listed)
  await timers.settle()
  expect(words(routed.view())).toContain("Open in this session")
  find(routed.view(), "loom-review-preview").onPress()
  expect(routed.state.external).toEqual([])
  expect(routed.state.panels).toHaveLength(2)
})

test("a remote session can't start a local review", () => {
  const { open, state } = picker({ routed: { ...session, serverId: "remote" } })
  open("/work")
  expect(state.dialog).toBeUndefined()
})

test("Enter during a search chooses from its results, unless the text changes first", async () => {
  const { open, calls, editor } = picker()
  open("/work")
  editor.SetText("17")
  editor.KeyPressed.Fire("Enter")
  editor.SetText("170")
  await timers.settle()
  expect(calls).not.toContain("githubPullRequest")
  editor.SetText("17")
  editor.KeyPressed.Fire("Enter")
  await timers.settle()
  expect(calls).toContain("githubPullRequest")
})

test("holding Shift+Enter during a search keeps its meaning, and a later Enter changes it", async () => {
  for (const [presses, panels] of [
    [[["Shift+Enter", 0]], 2],
    [
      [
        ["Shift+Enter", 0],
        ["Enter", 500],
        ["Enter", 90],
        ["Enter", 90],
      ],
      2,
    ],
    [
      [
        ["alt+Enter", 0],
        ["alt+Enter", 500],
        ["Enter", 90],
      ],
      2,
    ],
    [
      [
        ["Shift+Enter", 0],
        ["Enter", 900],
      ],
      0,
    ],
    [
      [
        ["Enter", 0],
        ["Shift+Enter", 90],
      ],
      2,
    ],
  ]) {
    const { open, ctx, state, editor } = picker()
    let now = 5000
    ctx.services.System.Now = () => now
    open("/work")
    for (const [key, after] of presses) {
      now += after
      editor.KeyPressed.Fire(key)
    }
    await timers.settle()
    expect(state.panels).toHaveLength(panels)
    expect(state.dialog).toBe(panels ? undefined : "review-pr")
  }
})

test("Enter waits for the first list but does nothing when it is empty", async () => {
  const { open, calls, editor, view } = picker({ search: () => ({ status: "ok", items: [] }) })
  open("/work")
  editor.KeyPressed.Fire("Enter")
  await timers.settle()
  expect(calls).toEqual(["githubSearchReviewPrs"])
  expect(words(view())).toContain("No matching pull requests.")
})

test("leaving a PR opened directly lists the repository's PRs", async () => {
  const { open, view } = picker()
  open("/work", listed)
  await timers.settle()
  expect(find(view(), "Retry uploads")).toBeUndefined()
  find(view(), "Back").onPress()
  await timers.settle()
  expect(find(view(), "Retry uploads")).toBeDefined()
})

test("a failed lookup of a PR opened directly keeps its error above the list", async () => {
  const { open, view } = picker({ lookup: () => ({ status: "error", message: "Lookup failed" }) })
  open("/work", listed)
  await timers.settle()
  expect(words(view())).toContain("Lookup failed")
  expect(find(view(), "Retry uploads")).toBeDefined()
})

test("a link works without its scheme, and a repository mismatch is explained", async () => {
  const { pasted } = loadGui("pr-dashboard-model.js")
  for (const link of [
    "github.com/example/demo/pull/17",
    "www.github.com/example/demo/pull/17/files",
    "http://github.com/example/demo/pull/17",
  ])
    expect(pasted(link)).toEqual({ repo: "example/demo", number: 17 })
  for (const other of ["ftp://github.com/a/b/pull/1", "evilgithub.com/a/b/pull/1", "github.com.example.com/a/b/pull/1"])
    expect(pasted(other)).toBeUndefined()

  const { open, view, editor } = picker({
    search: () => ({ status: "mismatch", message: "example/other", repo: "example/demo", items: [] }),
  })
  open("/work")
  editor.SetText("see github.com/example/other/pull/3")
  await timers.settle()
  expect(words(view())).toContain("That pull request is in example/other, but this folder is example/demo.")
})

test("the shortcut searches the draft's folder, or the first folder on the home screen", async () => {
  const { command, ctx, view, state } = picker({ routed: null })
  expect(command().enabled()).toBe(true)
  command().run()
  expect(words(view())).toContain("/first")

  state.dialog = undefined
  ctx.services.Tabs.List = () => [{ kind: "draft", active: true, server: "local", directory: "/work" }]
  command().run()
  expect(words(view())).toContain("/work")
})

test("the shortcut stays off in a remote session", () => {
  const { command } = picker({ routed: { ...session, serverId: "remote" } })
  expect(command().enabled()).toBe(false)
})

test("closing the dialog during a checkout finishes it quietly and offers the review", async () => {
  const reply = Promise.withResolvers()
  const { open, view, state, toasts, dismiss } = picker({ checkout: () => reply.promise })
  open("/work", listed)
  await timers.settle()
  find(view(), "loom-review-checkout-/work").onPress()
  await timers.settle()
  dismiss()

  open("/work")
  expect(state.dialog).toBe("review-pr")
  expect(words(view())).toContain("Verifying and checking out the pull request")
  dismiss()
  expect(state.tabs).toEqual([])
  reply.resolve({ ok: false, reason: "error", output: "gh failed" })
  await timers.settle()
  expect(toasts.at(-1)).toMatchObject({ variant: "error", description: "gh failed" })
})

test("a checkout finished after its dialog closed waits for Open review", async () => {
  const reply = Promise.withResolvers()
  const { open, view, state, toasts, folder, dismiss } = picker({ checkout: () => reply.promise })
  open("/work", listed)
  await timers.settle()
  find(view(), "loom-review-checkout-/work").onPress()
  await timers.settle()
  dismiss()
  Object.assign(folder, { branch: detail.localBranch, head: detail.headSha })
  reply.resolve({ ok: true, output: "" })
  await timers.settle()
  expect(state.tabs).toEqual([])
  const toast = toasts.at(-1)
  expect(toast).toMatchObject({ variant: "success", title: "Checked out #17 in work", persistent: true })
  expect(toast.actions.map((action) => action.label)).toEqual(["Open review"])
  toast.actions[0].run()
  await timers.settle()
  expect(state.tabs).toEqual([{ server: "local", sessionId: "created" }])
})

test("a failed checkout reads the folders again and keeps its error and a way to fix it", async () => {
  const { open, view, state, fixed } = picker({
    checkout: (folder) => {
      folder.changes = 2
      return { ok: false, reason: "error", output: "checkout stopped" }
    },
  })
  open("/work", listed)
  await timers.settle()
  find(view(), "loom-review-checkout-/work").onPress()
  await timers.settle()
  const shown = words(view())
  expect(shown).toContain("checkout stopped")
  expect(shown).toContain("main · 2 changed")
  expect(find(view(), "loom-review-stash-/work").disabled).toBe(false)
  find(view(), "loom-review-fix").onPress()
  await timers.settle()
  expect(state.dialog).toBeUndefined()
  expect(fixed.map((run) => run.report.pr.number)).toEqual([17])
})

test("a clean checkout behind the PR offers to update first, but not over local work", async () => {
  const choices = async (state) => {
    const { open, view, folder } = picker()
    Object.assign(folder, { branch: detail.localBranch, ahead: 0, behind: 2 }, state)
    open("/work", listed)
    await timers.settle()
    return words(view()).filter((text) => ["Update and review", "Use existing checkout"].includes(text))
  }
  expect(await choices({})).toEqual(["Update and review", "Use existing checkout"])
  for (const state of [{ changes: 1 }, { ahead: 1 }, { ahead: undefined }, { head: detail.headSha }])
    expect(await choices(state)).toEqual(["Use existing checkout"])
  expect(await choices({ ahead: undefined, tracking: "other/demo:retry" })).toContain("Update and review")
})

test("the home screen skips hidden folders, and with none left still reviews a pasted link", async () => {
  const listedNext = picker({ routed: null, groups: [{ path: "/hidden" }, { path: "/shown" }] })
  listedNext.command().run()
  expect(words(listedNext.view())).toContain("/shown")

  const { command, view, state, calls, editor } = picker({ routed: null, groups: [{ path: "/hidden" }] })
  command().run()
  await timers.settle()
  expect(state.dialog).toBe("review-pr")
  expect(words(view()).join(" ")).toContain("open a folder in OpenCode first")
  editor.SetText("https://github.com/example/demo/pull/17")
  editor.KeyPressed.Fire("Enter")
  await timers.settle()
  expect(calls).not.toContain("githubSearchReviewPrs")
  expect(find(view(), "loom-review-checkout-/work")).toBeDefined()
})

test("a hidden folder counts when the review starts there or it has the PR's branch", async () => {
  const hidden = { directory: "/hidden", branch: "main", head: "c".repeat(40), changes: 0 }
  const chosen = async (options, source) => {
    const { open, view } = picker(options)
    open(source, listed)
    await timers.settle()
    return ["/work", "/hidden"].filter((path) => find(view(), "loom-review-preview-" + path))
  }
  expect(await chosen({ others: [hidden] }, "/work")).toEqual(["/work"])
  expect(await chosen({ others: [hidden] }, "/hidden")).toEqual(["/work", "/hidden"])

  const { open, view } = picker({ others: [{ ...hidden, branch: detail.localBranch }] })
  open("/work", listed)
  await timers.settle()
  expect(words(view())).toContain("Use existing checkout")
  expect(find(view(), "loom-review-checkout-/work")).toBeUndefined()
})

test("an agent at work doesn't stop a review that leaves its folder alone", async () => {
  for (const [choice, branch] of [
    ["preview", "main"],
    ["reuse", detail.localBranch],
  ]) {
    const { open, view, state, folder } = picker({ routed: null })
    folder.branch = branch
    open("/work", listed)
    await timers.settle()
    Object.assign(folder, { changes: 3, head: "d".repeat(40) })
    find(view(), `loom-review-${choice}-/work`).onPress()
    await timers.settle()
    expect(state.tabs).toEqual([{ server: "local", sessionId: "created" }])
  }
  const { open, view, state, folder } = picker()
  folder.branch = detail.localBranch
  open("/work", listed)
  await timers.settle()
  folder.branch = "main"
  find(view(), "loom-review-reuse-/work").onPress()
  await timers.settle()
  expect(state.tabs).toEqual([])
  expect(words(view())).toContain("The review branch moved.")
})

test("typing on lets the search already running finish", async () => {
  const reply = Promise.withResolvers()
  const read = asDesktop(() => reply.promise)
  let active = 0
  const { open, view, editor } = picker({
    search: async () => {
      active++
      try {
        return await read()
      } finally {
        active--
      }
    },
  })
  open("/work")
  await timers.settle()
  expect(active).toBe(1)
  editor.SetText("retry")
  reply.resolve({ status: "ok", items: [listed] })
  await timers.settle()
  expect(active).toBe(0)
  expect(find(view(), "Retry uploads")).toBeDefined()
})

test("Review PR closes when the local server stops, not when another one does", async () => {
  const { open, state, ctx } = picker({ routed: null })
  const { Server, Servers } = ctx.services
  open("/work")
  Servers.Current = () => "remote"
  Server.Connected.Fire(false)
  expect(state.dialog).toBe("review-pr")
  Servers.Current = () => "local"
  Server.Connected.Fire(false)
  expect(state.dialog).toBe("review-pr")
  await timers.outlast()
  expect(state.dialog).toBeUndefined()
})
