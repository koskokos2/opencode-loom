import { beforeAll, expect, test } from "bun:test"
import { chmodSync, realpathSync, rmSync } from "node:fs"
import { basename, join } from "node:path"
import { createRepo, git, tempDir, type Repo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult, RepoHealth } from "../../support/seams"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const LIMITS = { branches: 10, stashes: 10 }
const health = async (directories: string[], options: { fresh?: boolean; branches?: number; stashes?: number } = {}) =>
  ((await host.rpc.gitHealth({ directories, ...LIMITS, ...options })) as { repos: RepoHealth[] }).repos
const commonDir = (repo: Repo) => repo.git("rev-parse", "--path-format=absolute", "--git-common-dir")

test("a healthy repository reports no issues and describes what was checked", async () => {
  const repo = createRepo()
  const [result] = await health([repo.dir], { fresh: true })
  expect(result).toMatchObject({ repo: commonDir(repo), directory: repo.dir, name: basename(repo.dir), issues: [] })
  const lines = result.details.split("\n")
  expect(lines.slice(0, 5)).toEqual([
    `Repository: ${repo.git("rev-parse", "--show-toplevel")}`,
    "Local branches: 1 (Loom suggests cleanup above 10)",
    "Stashes: 0 (Loom suggests cleanup above 10)",
    "Worktrees git can prune: 0",
    "Scheduled maintenance (git maintenance start): not registered",
  ])
  expect(result.details).toContain("\n$ git count-objects -v\ncount: ")
})

test("checks a repository at most once per period unless asked for a fresh check", async () => {
  const repo = createRepo()
  expect(await health([repo.dir])).toHaveLength(1)
  expect(await health([repo.dir])).toEqual([])
  expect(await health([repo.dir], { fresh: true })).toHaveLength(1)
})

test("skips relative folders and folders outside any repository", async () => {
  expect(await health(["relative/folder", tempDir("plain")], { fresh: true })).toEqual([])
})

test("reports more branches and stashes than the limits allow", async () => {
  const repo = createRepo({ files: { "a.txt": "a\n" } })
  repo.git("branch", "one")
  repo.git("branch", "two")
  for (const text of ["x", "y"]) {
    repo.write("a.txt", text)
    repo.git("stash", "push", "-q")
  }
  const [result] = await health([repo.dir], { fresh: true, branches: 2, stashes: 1 })
  expect(result.issues).toEqual([
    { kind: "branches", count: 3 },
    { kind: "stashes", count: 2 },
  ])
  expect(result.details).toContain("Local branches: 3 (Loom suggests cleanup above 2)")
  expect(result.details).toContain("Stashes: 2 (Loom suggests cleanup above 1)")
})

test("reports loose objects above gc.auto and pack files above gc.autoPackLimit", async () => {
  const repo = createRepo()
  // Recent git repacks on its own after a commit once there are a couple of packs.
  repo.git("config", "maintenance.auto", "false")
  repo.git("repack", "-q")
  repo.commit("Second", { "b.txt": "b\n" })
  repo.git("repack", "-q")
  repo.commit("Third", { "c.txt": "c\n" })
  repo.git("config", "gc.auto", "1")
  repo.git("config", "gc.autoPackLimit", "1")
  const [result] = await health([repo.dir], { fresh: true })
  const count = (kind: string) => result.issues.find((issue) => issue.kind === kind)?.count
  expect(result.issues.map((issue) => issue.kind)).toEqual(["looseObjects", "packs"])
  expect(count("looseObjects")).toBeGreaterThan(1)
  expect(count("packs")).toBe(2)
})

test("ignores gc settings that aren't positive and uses git's defaults", async () => {
  const repo = createRepo()
  repo.git("config", "gc.auto", "0")
  repo.git("config", "gc.autoPackLimit", "0")
  const [result] = await health([repo.dir], { fresh: true })
  expect(result.issues).toEqual([])
})

test("reports a failed background gc with its log", async () => {
  const repo = createRepo()
  repo.write(".git/gc.log", "warning: There are too many unreachable loose objects\n")
  const [result] = await health([repo.dir], { fresh: true })
  expect(result.issues).toEqual([{ kind: "gcFailed" }])
  expect(result.details).toContain(
    ".git/gc.log, left by a failed background gc:\nwarning: There are too many unreachable loose objects",
  )
})

test("a performance warning printed by a git run makes the repository due again and is reported", async () => {
  const repo = createRepo()
  repo.git("branch", "other")
  const hook = repo.path(".git/hooks/post-checkout")
  const warning = "warning: There are too many unreachable loose objects; run 'git prune' to remove them."
  repo.write(".git/hooks/post-checkout", `#!/bin/sh\necho "${warning}" >&2\necho "Auto packing the repository" >&2\n`)
  chmodSync(hook, 0o755)
  expect(await health([repo.dir], { fresh: true })).toHaveLength(1)
  const switched = (await host.rpc.gitSwitch({
    directory: repo.dir,
    runID: "switch",
    branch: "other",
    remote: false,
  })) as GitResult
  expect(switched.output).toContain(warning)
  // The warning is recorded just after the run answers.
  let result: RepoHealth[] = []
  for (let attempt = 0; attempt < 50 && result.length === 0; attempt++) {
    result = await health([repo.dir])
    if (result.length === 0) await Bun.sleep(20)
  }
  expect(result).toHaveLength(1)
  expect(result[0].issues).toEqual([{ kind: "warnings", count: 1 }])
  expect(result[0].details).toContain(`Performance warnings git printed during Loom's git runs:\n${warning}`)
  expect(await health([repo.dir])).toEqual([])
})

test("checks a repository once for all its worktrees, from the main checkout", async () => {
  // Folders are given by their real path: the main checkout is recognised by comparing it with git's resolved path.
  const main = realpathSync(createRepo().dir)
  const worktree = join(realpathSync(tempDir("wt")), "side")
  git(main, "worktree", "add", "-q", "-b", "side", worktree)
  const results = await health([worktree, main], { fresh: true })
  expect(results).toHaveLength(1)
  expect(results[0].directory).toBe(main)
  const [fromWorktree] = await health([worktree], { fresh: true })
  expect(fromWorktree).toMatchObject({ directory: worktree, name: basename(main) })
})

test("counts worktrees whose folders are gone", async () => {
  const repo = createRepo()
  const worktree = join(tempDir("wt"), "gone")
  repo.git("worktree", "add", "-q", "-b", "gone", worktree)
  rmSync(worktree, { recursive: true, force: true })
  const [result] = await health([repo.dir], { fresh: true })
  expect(result.details).toContain("Worktrees git can prune: 1")
})
