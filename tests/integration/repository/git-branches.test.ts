import { beforeAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { createRepo, openRepo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitBranch } from "../../support/seams"
import { context, githubRemotePair } from "./helpers"

type Branches = { branches: GitBranch[]; current?: string; defaultBranch?: string; home?: string }

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const branchesOf = async (directory: string) => (await host.rpc.gitBranches({ directory }, context())) as Branches

test("lists local branches newest first, then remote branches, with the current and default branch", async () => {
  const { upstream, local } = githubRemotePair()
  upstream.git("switch", "-q", "-c", "topic")
  upstream.commit("Topic")
  upstream.git("push", "-q", "origin", "topic")
  local.git("fetch", "-q")
  local.git("switch", "-q", "-c", "older")
  local.git("switch", "-q", "-c", "newer")
  // Git orders these refs at second precision. Set the child process's date
  // explicitly so rapid commits cannot tie or affect other fixtures.
  const newer = Number(local.git("log", "-1", "--format=%ct")) + 60
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "Newest"], {
    cwd: local.dir,
    env: { ...process.env, GIT_COMMITTER_DATE: `@${newer} +0000` },
  })
  expect(local.git("log", "-1", "--format=%ct")).toBe(String(newer))
  const result = await branchesOf(local.dir)
  expect(result.current).toBe("newer")
  expect(result.defaultBranch).toBe("main")
  expect(result.home).toBeUndefined()
  const top = realpathSync(local.dir)
  expect(result.branches[0]).toEqual({ name: "newer", remote: false, worktree: top })
  expect(
    result.branches
      .filter((branch) => !branch.remote)
      .map((branch) => branch.name)
      .sort(),
  ).toEqual(["main", "newer", "older"])
  expect(
    result.branches
      .filter((branch) => branch.remote)
      .map((branch) => branch.name)
      .sort(),
  ).toEqual(["origin/main", "origin/topic"])
  expect(result.branches.find((branch) => branch.name === "older")).toEqual({ name: "older", remote: false })
})

test("a detached HEAD has no current branch", async () => {
  const repo = createRepo()
  repo.git("switch", "-q", "--detach")
  const result = await branchesOf(repo.dir)
  expect(result.current).toBeUndefined()
  expect(result.defaultBranch).toBeUndefined()
  expect(result.branches).toEqual([{ name: "main", remote: false }])
})

test("a folder outside any repository has no branches", async () => {
  expect(await branchesOf(tempDir("plain"))).toEqual({ branches: [] })
})

test("marks a branch checked out in another worktree", async () => {
  const repo = createRepo()
  const worktree = join(tempDir("wt"), "side")
  repo.git("worktree", "add", "-q", "-b", "side", worktree)
  const result = await branchesOf(repo.dir)
  expect(result.branches.find((branch) => branch.name === "side")?.worktree).toBe(realpathSync(worktree))
})

test("lists at most 2000 remote branches", async () => {
  const repo = createRepo()
  const head = repo.head()
  const refs = Array.from({ length: 2_005 }, (_, i) => `create refs/remotes/origin/b${i} ${head}`).join("\n") + "\n"
  Bun.spawnSync(["git", "-C", repo.dir, "update-ref", "--stdin"], { stdin: new TextEncoder().encode(refs) })
  const result = await branchesOf(repo.dir)
  expect(result.branches.filter((branch) => branch.remote)).toHaveLength(2_000)
})

test("a linked worktree's home is the branch named after its folder", async () => {
  const repo = createRepo()
  const name = basename(repo.dir)
  const worktree = join(dirname(repo.dir), `${name}-alpha`)
  repo.git("branch", "worktree/alpha")
  repo.git("worktree", "add", "-q", "-b", "work", worktree)
  const result = await branchesOf(worktree)
  expect(result.current).toBe("work")
  expect(result.home).toBe("worktree/alpha")
})

test("a linked worktree that never switched has its checked-out branch as home", async () => {
  const repo = createRepo()
  const worktree = join(tempDir("wt"), "plain")
  repo.git("worktree", "add", "-q", "-b", "task", worktree)
  expect((await branchesOf(worktree)).home).toBe("task")
})

test("a linked worktree that switched away has the first branch it left as home", async () => {
  const repo = createRepo()
  const worktree = openRepo(join(tempDir("wt"), "plain"))
  repo.git("worktree", "add", "-q", "-b", "task", worktree.dir)
  worktree.git("checkout", "-q", "-b", "next")
  worktree.git("checkout", "-q", "-b", "later")
  const result = await branchesOf(worktree.dir)
  expect(result.current).toBe("later")
  expect(result.home).toBe("task")
})

test("a linked worktree made detached whose branch was deleted has no home", async () => {
  const repo = createRepo()
  const worktree = openRepo(join(tempDir("wt"), "plain"))
  repo.git("worktree", "add", "-q", "--detach", worktree.dir)
  worktree.git("checkout", "-q", "-b", "temporary")
  worktree.git("checkout", "-q", "--detach")
  worktree.git("branch", "-q", "-D", "temporary")
  expect((await branchesOf(worktree.dir)).home).toBeUndefined()
})

test("branches that share their name with a tag keep it, and can be switched to and pushed", async () => {
  const { local } = githubRemotePair()
  local.git("branch", "v1")
  for (const tag of ["v1", "main", "origin/main"]) local.git("tag", tag)
  const result = await branchesOf(local.dir)
  expect(result.branches.map((branch) => branch.name).sort()).toEqual(["main", "origin/main", "v1"])
  expect(result).toMatchObject({ current: "main", defaultBranch: "main" })
  expect(await host.rpc.gitSwitch({ directory: local.dir, runID: "v1", branch: "v1", remote: false })).toMatchObject({
    ok: true,
  })
  expect(local.branch()).toBe("v1")
  // Its differently named upstream is what a plain push would refuse.
  local.git("push", "-q", "origin", "refs/heads/main:refs/heads/release")
  local.git("branch", "--set-upstream-to", "refs/remotes/origin/release")
  local.commit("From v1", { "v1.txt": "v1\n" })
  expect(await host.rpc.gitPush({ directory: local.dir, runID: "push" })).toMatchObject({ ok: true })
  local.git("fetch", "-q")
  expect(local.git("rev-parse", "refs/remotes/origin/release")).toBe(local.head())
})
