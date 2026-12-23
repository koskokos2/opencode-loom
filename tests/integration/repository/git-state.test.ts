import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { chmodSync } from "node:fs"
import { join } from "node:path"
import { createRepo, git, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { type Changes, GIT_STATE_BATCH_SIZE, GIT_STATUS_PRIORITY } from "../../support/seams"
import { context, githubBare, githubRemotePair, stateOf, type StateResult } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => {
  host.events.length = 0
})

describe("working copy and branch", () => {
  test("a clean repository without a remote reports its branch and commit only", async () => {
    const repo = createRepo()
    expect(await stateOf(host, repo.dir)).toEqual({
      directory: repo.dir,
      branch: "main",
      head: repo.head(),
      changes: 0,
      unstaged: 0,
      watched: false,
    })
  })

  test("counts changed files, and of those the ones with unstaged or untracked changes", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" } })
    repo.write("a.txt", "staged\n").git("add", "a.txt")
    repo.write("b.txt", "unstaged\n")
    repo.write("c.txt", "staged\n").git("add", "c.txt")
    repo.write("c.txt", "and unstaged\n")
    repo.write("new.txt", "untracked\n")
    expect(await stateOf(host, repo.dir)).toMatchObject({ changes: 4, unstaged: 3 })
  })

  test("a conflicted file counts as unstaged", async () => {
    const repo = createRepo({ files: { "a.txt": "base\n" } })
    repo.git("switch", "-q", "-c", "other")
    repo.commit("Other", { "a.txt": "other\n" })
    repo.git("switch", "-q", "main")
    repo.commit("Main", { "a.txt": "main\n" })
    expect(() => repo.git("merge", "-q", "other")).toThrow()
    expect(await stateOf(host, repo.dir)).toMatchObject({ changes: 1, unstaged: 1 })
  })

  test("a file deleted from the index but still there counts once", async () => {
    const repo = createRepo({ files: { "a b.txt": "a\n", "c.txt": "c\n" } })
    repo.git("rm", "-q", "--cached", "a b.txt", "c.txt")
    repo.remove("c.txt").write("new.txt", "new\n")
    expect(await stateOf(host, repo.dir)).toMatchObject({ changes: 3, unstaged: 2 })
  })

  test("matches Git changes for nested new files, ignored paths, renames and mixed staging", async () => {
    const repo = createRepo({ files: { ".gitignore": "build/\n", "1 old.txt": "keep\n", "both.txt": "before\n" } })
    repo.git("config", "status.showUntrackedFiles", "no")
    repo.git("mv", "1 old.txt", "renamed.txt")
    repo.write("both.txt", "index\n").git("add", "both.txt")
    repo.write("both.txt", "worktree\n")
    repo.write("new/sub/a.txt", "a\n").write("new/sub/b.txt", "b\n").write("new/build/ignored.txt", "ignored\n")
    repo.write("new/line\nbreak.txt", "c\n")
    const compare = async (total: number, unstaged: number) => {
      const sidebar = await stateOf(host, repo.dir)
      const panel = (await host.rpc.gitChanges({ directory: repo.dir }, context())) as Changes
      expect(panel.total).toBe(total)
      expect(panel.files.filter((file) => file.unstaged)).toHaveLength(unstaged)
      expect(sidebar).toMatchObject({ changes: total, unstaged })
    }
    await compare(5, 4)
    repo.write("new/sub/deeper/c.txt", "d\n")
    await compare(6, 5)
    repo.git("add", "new")
    await compare(6, 1)
  })

  test("a detached HEAD reports the commit but no branch or base", async () => {
    const { local } = githubRemotePair()
    local.git("switch", "-q", "--detach", "HEAD")
    const state = await stateOf(host, local.dir)
    expect(state.branch).toBeUndefined()
    expect(state.head).toBe(local.head())
    expect(state.base).toBeUndefined()
  })

  test("a repository with no commits yet reports its branch without a commit", async () => {
    const directory = tempDir("empty")
    git(directory, "init", "-q", "-b", "main")
    expect(await stateOf(host, directory)).toEqual({
      directory,
      branch: "main",
      changes: 0,
      unstaged: 0,
      watched: false,
    })
  })

  test("a linked worktree reports its own branch and changes", async () => {
    const repo = createRepo()
    const worktree = join(tempDir("worktrees"), "side")
    repo.git("worktree", "add", "-q", "-b", "side", worktree)
    repo.write("dirty.txt", "x")
    const result = (await host.rpc.gitState({ directories: [repo.dir, worktree] }, context())) as StateResult
    expect(result.states.map((state) => [state.branch, state.changes])).toEqual([
      ["main", 1],
      ["side", 0],
    ])
  })
})

describe("upstream and base", () => {
  test("ahead and behind count against the fetched upstream", async () => {
    const { upstream, local } = githubRemotePair()
    upstream.commit("Remote one")
    upstream.commit("Remote two")
    upstream.git("push", "-q")
    local.git("fetch", "-q")
    local.commit("Local")
    expect(await stateOf(host, local.dir)).toMatchObject({
      branch: "main",
      upstream: "origin/main",
      ahead: 1,
      behind: 2,
    })
  })

  test("a branch tracking the default branch shows no separate base", async () => {
    const { local } = githubRemotePair()
    const state = await stateOf(host, local.dir)
    expect(state.upstream).toBe("origin/main")
    expect(state.base).toBeUndefined()
    expect(state.baseBehind).toBeUndefined()
  })

  test("a feature branch counts the commits it lacks from the remote default branch", async () => {
    const { upstream, local } = githubRemotePair()
    local.git("switch", "-q", "-c", "feature")
    upstream.commit("One")
    upstream.commit("Two")
    upstream.git("push", "-q")
    local.git("fetch", "-q")
    expect(await stateOf(host, local.dir)).toMatchObject({ branch: "feature", base: "main", baseBehind: 2 })
    expect((await stateOf(host, local.dir)).baseBehind).toBe(2)
    local.git("merge", "-q", "origin/main")
    expect((await stateOf(host, local.dir)).baseBehind).toBe(0)
  })

  test("a base hint for the checked-out branch picks the base it names", async () => {
    const { upstream, local } = githubRemotePair()
    upstream.git("switch", "-q", "-c", "develop")
    upstream.commit("Develop work")
    upstream.git("push", "-q", "origin", "develop")
    local.git("fetch", "-q")
    local.git("switch", "-q", "-c", "feature")
    const hinted = await stateOf(host, local.dir, {
      bases: [{ directory: local.dir, branch: "feature", base: "develop" }],
    })
    expect(hinted).toMatchObject({ base: "develop", baseBehind: 1 })
    const otherBranch = await stateOf(host, local.dir, {
      bases: [{ directory: local.dir, branch: "other", base: "develop" }],
    })
    expect(otherBranch).toMatchObject({ base: "main", baseBehind: 0 })
    const missing = await stateOf(host, local.dir, {
      bases: [{ directory: local.dir, branch: "feature", base: "gone" }],
    })
    expect(missing.base).toBeUndefined()
  })

  test("falls back to origin/main, then origin/master, when origin/HEAD is not set", async () => {
    const repo = createRepo()
    repo.git("switch", "-q", "-c", "feature")
    const tip = repo.commit("Ahead of feature")
    repo.git("reset", "-q", "--hard", "HEAD~1")
    repo.git("update-ref", "refs/remotes/origin/master", tip)
    expect(await stateOf(host, repo.dir)).toMatchObject({ base: "master", baseBehind: 1 })
    repo.git("update-ref", "refs/remotes/origin/main", repo.head())
    expect(await stateOf(host, repo.dir)).toMatchObject({ base: "main", baseBehind: 0 })
  })

  test("an origin/HEAD that isn't a symbolic ref leaves the base unknown", async () => {
    const repo = createRepo()
    repo.git("switch", "-q", "-c", "feature")
    repo.git("update-ref", "refs/remotes/origin/main", repo.head())
    repo.git("update-ref", "refs/remotes/origin/HEAD", repo.head())
    const state = await stateOf(host, repo.dir)
    expect(state.base).toBeUndefined()
  })

  test("reports where a push would send the branch, unless it's plainly its upstream on origin", async () => {
    const { local } = githubRemotePair()
    const fork = githubBare("octo/web")
    local.git("remote", "add", "fork", fork)
    local.git("push", "-q", "fork", "main")
    expect(await stateOf(host, local.dir)).not.toHaveProperty("pushes")
    // Each case gets a branch of its own, as the answer is kept for a while.
    let count = 0
    const pushes = async (upstream: string, ...config: [string, string][]) => {
      const branch = `topic-${++count}`
      local.git("switch", "-q", "-c", branch, "--track", upstream)
      for (const [key, value] of config) local.git("config", key.replace("BRANCH", branch), value)
      const state = await stateOf(host, local.dir)
      for (const [key] of config) local.git("config", "--unset", key.replace("BRANCH", branch))
      return state.pushes?.replace(branch, "BRANCH")
    }
    expect(await pushes("origin/main")).toBe("")
    expect(await pushes("origin/main", ["push.default", "upstream"])).toBeUndefined()
    expect(await pushes("origin/main", ["push.default", "current"])).toBe("acme/web:BRANCH")
    expect(await pushes("origin/main", ["remote.pushDefault", "fork"])).toBe("octo/web:BRANCH")
    expect(await pushes("origin/main", ["branch.BRANCH.pushRemote", "https://github.com/else/web.git"])).toBe(
      "else/web:BRANCH",
    )
    local.git("switch", "-q", "-c", "named", "--no-track", "main")
    local.git("push", "-q", "-u", "fork", "named")
    expect((await stateOf(host, local.dir)).pushes).toBe("octo/web:named")
  })

  test("reads the repository behind an SSH host alias, but not another site's", async () => {
    const { local } = githubRemotePair()
    local.git("config", "push.default", "upstream")
    for (const [index, [url, expected]] of (
      [
        ["git@github-work:octo/web.git", "octo/web:main"],
        ["ssh://git@github.com-work/octo/web", "octo/web:main"],
        ["work:octo/web.git", "octo/web:main"],
        ["git@gitlab.com:octo/web.git", undefined],
        ["https://example.com/octo/web.git", undefined],
      ] as const
    ).entries()) {
      local.git("switch", "-q", "-c", `site-${index}`, "--track", "origin/main")
      local.git("remote", "set-url", "origin", url)
      expect((await stateOf(host, local.dir)).pushes).toBe(expected)
    }
  })

  test("a branch following a fork by URL reports the fork branch and counts against the PR's latest commit", async () => {
    const repo = createRepo()
    repo.git("switch", "-q", "-c", "octo/fix")
    repo.git("config", "branch.octo/fix.remote", "https://github.com/octo/web.git")
    repo.git("config", "branch.octo/fix.merge", "refs/heads/fix")
    const local = repo.commit("Local")
    repo.git("reset", "-q", "--hard", "HEAD~1")
    const prHead = repo.commit("Pushed by the fork")
    repo.git("reset", "-q", "--hard", local)
    const noHint = await stateOf(host, repo.dir)
    expect(noHint).toMatchObject({ branch: "octo/fix", tracking: "octo/web:fix" })
    expect(noHint.ahead).toBeUndefined()
    const bases = (head: string) => ({ bases: [{ directory: repo.dir, branch: "octo/fix", head }] })
    expect(await stateOf(host, repo.dir, bases(prHead))).toMatchObject({
      tracking: "octo/web:fix",
      ahead: 1,
      behind: 1,
    })
    expect(await stateOf(host, repo.dir, bases(prHead))).toMatchObject({ ahead: 1, behind: 1 })
    const notSha = await stateOf(host, repo.dir, bases("not-a-sha"))
    expect(notSha.tracking).toBe("octo/web:fix")
    expect(notSha.ahead).toBeUndefined()
    const unknown = await stateOf(host, repo.dir, bases("f".repeat(40)))
    expect(unknown.ahead).toBeUndefined()
  })
})

describe("batches", () => {
  test("drops relative folders, answers missing ones with a check only, and keeps the order asked", async () => {
    const first = createRepo()
    const second = createRepo()
    const missing = join(tempDir("gone"), "nothing")
    const result = (await host.rpc.gitState(
      {
        directories: [second.dir, "relative/folder", missing, first.dir, second.dir],
        priorities: { [first.dir]: GIT_STATUS_PRIORITY.current, [missing]: GIT_STATUS_PRIORITY.refresh },
      },
      context(),
    )) as StateResult
    expect(result.states.map((state) => state.directory)).toEqual([second.dir, first.dir])
    expect(result.checks.map((check) => check.directory)).toEqual([second.dir, missing, first.dir])
    expect(result.checks[1].watcher).toBeUndefined()
  })

  test(`checks at most ${GIT_STATE_BATCH_SIZE} folders per request`, async () => {
    const root = tempDir("many")
    const directories = Array.from({ length: GIT_STATE_BATCH_SIZE + 5 }, (_, i) => join(root, `missing-${i}`))
    const result = (await host.rpc.gitState({ directories }, context())) as StateResult
    expect(result.checks.map((check) => check.directory)).toEqual(directories.slice(0, GIT_STATE_BATCH_SIZE))
    expect(result.states).toEqual([])
  })

  test("reports each folder's check in a `gitStateChecked` event only when a request ID is given", async () => {
    const repo = createRepo()
    await host.rpc.gitState({ directories: [repo.dir] }, context())
    expect(host.events.filter((event) => event.event === "gitStateChecked")).toEqual([])
    const result = (await host.rpc.gitState({ directories: [repo.dir], requestID: "r1" }, context())) as StateResult
    expect(host.events).toEqual([
      {
        event: "gitStateChecked",
        data: { requestID: "r1", directory: repo.dir, state: result.states[0], check: result.checks[0] },
      },
    ])
  })

  test("an aborted request answers nothing and reports nothing", async () => {
    const repo = createRepo()
    const controller = new AbortController()
    controller.abort()
    const result = (await host.rpc.gitState(
      { directories: [repo.dir], requestID: "aborted" },
      { signal: controller.signal },
    )) as StateResult
    expect(result).toEqual({ states: [], checks: [] })
    expect(host.events).toEqual([])
  })

  test("concurrent identical requests share one check and both get its state", async () => {
    const repo = createRepo()
    const [a, b] = (await Promise.all([
      host.rpc.gitState({ directories: [repo.dir] }, context()),
      host.rpc.gitState({ directories: [repo.dir] }, context()),
    ])) as StateResult[]
    expect(a.states).toEqual(b.states)
    expect(a.states[0].head).toBe(repo.head())
  })
})

describe("watcher", () => {
  test("reports the watcher setting and its scope, read again only when asked", async () => {
    const repo = createRepo()
    repo.git("config", "core.fsmonitor", "false")
    const check = async (refreshWatcher: boolean) =>
      ((await host.rpc.gitState({ directories: [repo.dir], refreshWatcher, fresh: true }, context())) as StateResult)
        .checks[0].watcher
    expect(await check(false)).toMatchObject({ config: "off", scope: "local" })
    const hook = repo.path(".git/fsmonitor-hook")
    repo.write(".git/fsmonitor-hook", "#!/bin/sh\nexit 1\n")
    chmodSync(hook, 0o755)
    repo.git("config", "core.fsmonitor", hook)
    expect(await check(false)).toMatchObject({ config: "off" })
    const refreshed = await check(true)
    expect(refreshed).toMatchObject({ config: "hook", scope: "local" })
    const state = await stateOf(host, repo.dir)
    expect(state.watched).toBe(false)
  })

  test("a repository without the setting reports the watcher off", async () => {
    const repo = createRepo()
    const result = (await host.rpc.gitState({ directories: [repo.dir] }, context())) as StateResult
    expect(result.checks[0].watcher?.config).toBe("off")
    expect(result.checks[0].watcher?.scope).toBeUndefined()
    expect(result.checks[0].checkedAt).toBeGreaterThan(0)
    expect(result.checks[0].durationMs).toBeGreaterThanOrEqual(0)
  })
})
