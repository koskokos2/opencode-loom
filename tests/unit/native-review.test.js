import { expect, test } from "bun:test"
import { runReport } from "../../gui/git-report"
import { folders, reviewCheckout } from "../../gui/review-checkout"

const pr = {
  repo: "example/demo",
  number: 17,
  id: "id",
  state: "OPEN",
  localBranch: "contributor/topic",
  base: "main",
  headSha: "a".repeat(40),
}
const folder = { directory: "/work", branch: "main", head: "b".repeat(40), changes: 0 }
const review = { pr, folders: [folder], source: folder.directory }

function fixture() {
  const calls = []
  const reserved = new Set()
  /** @type {any} */
  const env = { pr, state: folder, active: true, busy: false, origin: pr.repo, sessions: [] }
  const record = (name, value) => calls.push([name, value])
  const services = {
    Store: { Value: (_, initial) => ({ Version: () => 0, Get: () => initial, Set: () => {} }) },
    System: { RandomId: () => "operation", Now: () => 1000 },
    Toast: { Show: (msg) => record("toast", msg) },
    Server: {
      RequestAsync: async (_, path, body) => {
        record(path, body)
        if (path === "/api/worktree") return { ok: true, json: { directory: "/new" } }
        return { ok: true, json: { data: { id: "review" } } }
      },
    },
    Tabs: { Open: (target) => record("tab", target) },
    Layout: { OpenPanel: (id, target) => record(id, target) },
    Sessions: { Routed: () => ({ id: "session", serverId: "local", directory: folder.directory }) },
  }
  const git = {
    reserve: (path) => {
      if (reserved.has(path)) throw new Error("busy")
      reserved.add(path)
      return () => reserved.delete(path)
    },
    busy: () => env.busy,
    failures: new Map(),
    fix: () => {},
    show: (run) => record("show", run),
  }
  const data = {
    projects: () => [{ id: "project", directories: ["/work"] }],
    index: { list: () => env.sessions },
    refreshFolder: () => {},
    refresh: () => {},
    rpc: async (method, input) => {
      record(method, input)
      if (method === "githubPullRequest") return { status: "ok", pr: env.pr }
      if (method === "githubFolderRepos") return { repos: { "/work": env.origin, "/new": env.origin } }
      if (method === "gitState") return { states: [env.state, env.created].filter(Boolean) }
      if (method === "gitDiscardAll") {
        if (env.discard) return env.discard()
        env.state = { ...env.state, changes: 0 }
        return { ok: true, stashBackup: "backup" }
      }
      if (method === "githubReviewCheckout") {
        expect(reserved.has(input.directory)).toBe(true)
        if (env.checkout) return env.checkout()
        env.state = { ...folder, directory: input.directory, head: pr.headSha, branch: pr.localBranch, ...env.after }
        return { ok: true, output: "" }
      }
      throw new Error(method)
    },
  }
  const { execute } = reviewCheckout({ services }, data, git)
  return {
    env,
    reserved,
    calls,
    failures: git.failures,
    go: (choice, initial = folder) => execute({ ...review, folders: [initial] }, choice, initial, () => env.active),
  }
}
test("review stops before any writes after branch, commit, origin, PR head, agent or dirty state changes", async () => {
  for (const change of [
    { state: { ...folder, branch: "other" } },
    { state: { ...folder, head: "c" } },
    { origin: "another/demo" },
    { state: undefined },
    { pr: { ...pr, headSha: "d" } },
    { pr: { ...pr, localBranch: "main" } },
    { pr: { ...pr, state: "CLOSED" } },
    { busy: true },
    { state: { ...folder, changes: 1 } },
  ]) {
    const { env, go, calls } = fixture()
    Object.assign(env, change)
    await expect(go("checkout")).rejects.toThrow()
    expect(calls.every(([method]) => ["githubPullRequest", "gitState", "githubFolderRepos"].includes(method))).toBe(
      true,
    )
  }
})
test("review cannot take the session after cancellation, even during a remote lookup", async () => {
  const { env, go, calls } = fixture()
  const pending = go("new")
  env.active = false
  await pending
  expect(calls.some(([method]) => method === "/api/worktree" || method === "tab")).toBe(false)
})
test("unexpected checkout results keep the worktree, release both reservations and never route", async () => {
  for (const after of [{ head: "c".repeat(40) }, { branch: "another" }]) {
    const { env, calls, go, reserved } = fixture()
    env.after = after
    await expect(go("new")).rejects.toThrow("differs from the reviewed revision")
    expect(reserved.size).toBe(0)
    expect(calls.filter(([method]) => method === "/api/worktree")).toHaveLength(1)
    expect(calls.some(([method]) => method === "tab" || method === "pr")).toBe(false)
  }
})
test("review uses one checkout, the verified local fork branch and the new session", async () => {
  const { go, calls, reserved } = fixture()
  const first = go("new")
  await expect(go("new")).rejects.toThrow("busy")
  await first
  expect(reserved.size).toBe(0)
  expect(calls.filter(([name]) => name === "githubReviewCheckout")).toEqual([
    ["githubReviewCheckout", { directory: "/new", runID: "operation", repo: pr.repo, number: 17 }],
  ])
  expect(calls.slice(-2)).toEqual([
    ["pr", { instance: "pr/example/demo/17", sessionId: "review" }],
    ["pr", { instance: "changes/example/demo/17", sessionId: "review", mode: "append", background: true }],
  ])
})
test("a confirmed backup precedes checkout and the backup stays available", async () => {
  const { env, go, calls } = fixture()
  env.state = { ...folder, changes: 3 }
  await go("stash", env.state)
  const methods = calls.map(([name]) => name)
  expect(methods.indexOf("gitDiscardAll")).toBeGreaterThan(0)
  expect(methods.indexOf("githubReviewCheckout")).toBeGreaterThan(methods.indexOf("gitDiscardAll"))
  expect(calls.at(-1)[1].description).toBe("backup")
})

test("a backup whose reply is lost says where the changes may be, and stops before the checkout", async () => {
  const { env, go, calls, failures, reserved } = fixture()
  env.state = { ...folder, changes: 3 }
  env.discard = () => Promise.reject(new Error("Loom server could not complete gitDiscardAll"))
  await expect(go("stash", env.state)).rejects.toThrow("Check Git activity for a backup before retrying.")
  expect([...failures.values()]).toMatchObject([{ unconfirmed: true, output: expect.stringContaining("stash") }])
  expect(calls.some(([method]) => method === "githubReviewCheckout")).toBe(false)
  expect(reserved.size).toBe(0)
})
test("a backup that leaves only nested repositories goes on to the checkout", async () => {
  const { env, go, calls } = fixture()
  const checkouts = () => calls.filter(([method]) => method === "githubReviewCheckout").length
  env.state = { ...folder, changes: 2 }
  env.discard = () => ({
    ok: true,
    stashBackup: "backup",
    output: "Saved working directory and index state",
    remaining: ["tool/"],
  })
  expect(await go("stash", env.state)).toBe(true)
  expect(checkouts()).toBe(1)

  env.state = { ...folder, changes: 1 }
  env.discard = () => ({ ok: true, output: "No local changes to save", remaining: ["tool/"] })
  expect(await go("stash", env.state)).toBe(true)
  expect(checkouts()).toBe(2)
})
test("a backup that leaves other changes stops before the checkout and names a few", async () => {
  const { env, go, calls } = fixture()
  env.state = { ...folder, changes: 6 }
  env.discard = () => ({
    ok: true,
    stashBackup: "backup",
    output: "Saved working directory and index state",
    remaining: ["m0", "m1", "m2", "m3", "tool/"],
  })
  await expect(go("stash", env.state)).rejects.toThrow("Git can't back up m0, m1, m2 and 1 more.")
  expect(calls.some(([method]) => method === "githubReviewCheckout")).toBe(false)
})
test("a new worktree doesn't wait for an agent to stop editing the folder it's made from", async () => {
  const { env, go, calls } = fixture()
  env.state = { ...folder, changes: 5, head: "c".repeat(40) }
  env.checkout = () => {
    env.created = { directory: "/new", branch: pr.localBranch, head: pr.headSha, changes: 0 }
    return { ok: true, output: "" }
  }
  expect(await go("new")).toBe(true)
  expect(calls.filter(([method]) => method === "/api/worktree")).toHaveLength(1)
})
test("a checkout whose hook failed is a success that says so and shows the output", async () => {
  const { env, go, calls, failures } = fixture()
  const warning = "Switched to contributor/topic, but its post-checkout hook failed."
  env.checkout = () => {
    env.state = { ...folder, head: pr.headSha, branch: pr.localBranch }
    return { ok: true, output: `missing tool\nwarning: ${warning}` }
  }
  expect(await go("checkout")).toBe(true)
  expect(failures.size).toBe(0)
  const [, toast] = calls.find(([name]) => name === "toast")
  expect(toast).toMatchObject({ variant: "success", title: "Checked out #17 in work", description: warning })
  expect(toast.actions.map((action) => action.label)).toEqual(["Show output"])
  toast.actions[0].run()
  expect(calls.at(-1)[1]).toMatchObject({ done: { ok: true }, output: expect.stringContaining("missing tool") })

  // The dialog was closed meanwhile, so the picker announces the review, with the warning.
  env.state = folder
  const checkout = env.checkout
  env.checkout = () => {
    env.active = false
    return checkout()
  }
  expect((await go("checkout")).notice.warning).toBe(warning)
})

test("a checkout that fails in a new worktree names it, and trying again uses it unless it changed", async () => {
  const { env, go, calls } = fixture()
  const created = () => calls.filter(([method]) => method === "/api/worktree").length
  env.created = { directory: "/new", head: folder.head, changes: 0 }
  env.checkout = () => ({ ok: false, reason: "error", output: "could not resolve host" })
  await expect(go("new")).rejects.toThrow(/\/new[^]*could not resolve host/)
  await expect(go("new")).rejects.toThrow("/new")
  expect(created()).toBe(1)

  env.sessions = [{ id: "other", directory: "/new" }]
  await expect(go("new")).rejects.toThrow("/new")
  expect(created()).toBe(2)
  env.sessions = []
  env.created = { ...env.created, changes: 1 }
  await expect(go("new")).rejects.toThrow("/new")
  expect(created()).toBe(3)

  env.created = { ...env.created, changes: 0 }
  env.checkout = () => {
    env.created = { ...env.created, branch: pr.localBranch, head: pr.headSha }
    return { ok: true, output: "" }
  }
  await go("new")
  expect(created()).toBe(3)
  expect(calls.some(([method]) => method === "tab")).toBe(true)
})
test("a review closed after its worktree was created still checks the pull request out, without routing", async () => {
  const { env, go, calls } = fixture()
  env.checkout = () => {
    env.created = { directory: "/new", branch: pr.localBranch, head: pr.headSha, changes: 0 }
    return { ok: true, output: "" }
  }
  const pending = go("new")
  while (!calls.some(([method]) => method === "/api/worktree")) await Promise.resolve()
  env.active = false
  const finished = await pending
  expect(finished.path).toBe("/new")
  expect(calls.some(([method]) => method === "tab" || method === "pr")).toBe(false)
  await finished.open()
  expect(calls.some(([method]) => method === "tab")).toBe(true)
})
test("updating a checkout that is behind brings in the PR and stays in its session", async () => {
  const { env, go, calls } = fixture()
  env.state = { ...folder, branch: pr.localBranch }
  expect(await go("update", env.state)).toBe(true)
  expect(calls.filter(([method]) => method === "githubReviewCheckout")).toHaveLength(1)
  expect(calls.some(([method]) => method === "tab")).toBe(false)
  expect(calls.some(([method, target]) => method === "pr" && target.sessionId === "session")).toBe(true)
})
test("a failed checkout is kept as a Git failure an agent can fix, until the PR is checked out", async () => {
  const { env, go, failures } = fixture()
  env.checkout = () => ({ ok: false, reason: "worktree", worktree: "/elsewhere", output: "" })
  await expect(go("checkout")).rejects.toThrow("Branch already open in /elsewhere")
  const [run] = failures.values()
  const report = runReport(run)
  expect(report).toMatchObject({
    directory: "/work",
    source: "Loom's Review PR",
    command: `gh pr checkout 17 --repo ${pr.repo} --branch ${pr.localBranch}`,
    pr: { repo: pr.repo, number: 17 },
  })
  expect(report.details).toContainEqual({ label: "Why Loom stopped", text: "Branch already open in /elsewhere" })
  expect(run.done).toMatchObject({ ok: false })

  env.checkout = () => Promise.reject(new Error("offline"))
  await expect(go("checkout")).rejects.toThrow("Lost contact")
  expect([...failures.values()].at(-1).unconfirmed).toBe(true)

  env.checkout = undefined
  await go("checkout")
  expect(failures.size).toBe(0)
})

test("a renamed repository's folders are found for a PR opened by its old or its current name", async () => {
  const data = {
    rpc: async (method, { directories }) =>
      method === "githubFolderRepos"
        ? { repos: { "/work": "example/demo", "/fork": "someone/demo" } }
        : { states: directories.map((directory) => ({ directory })) },
  }
  const url = "https://github.com/example/demo/pull/17"
  for (const repo of ["example/demo", "example/before"])
    expect(await folders(data, ["/work", "/fork"], { ...pr, repo, url })).toEqual([{ directory: "/work" }])
})

test("a fork's clone is found by any remote for the PR's repository", async () => {
  const data = {
    rpc: async (method, { directories }) =>
      method === "githubFolderRepos"
        ? {
            repos: { "/fork": "someone/demo", "/other": "someone/other" },
            remotes: {
              "/fork": ["someone/demo", "example/demo"],
              "/other": ["someone/other"],
              "/bare": ["example/demo"],
            },
          }
        : { states: directories.map((directory) => ({ directory })) },
  }
  const shown = { ...pr, url: "https://github.com/example/demo/pull/17" }
  expect(await folders(data, ["/fork", "/other", "/bare"], shown)).toEqual([
    { directory: "/fork" },
    { directory: "/bare" },
  ])
})
