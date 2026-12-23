import { beforeAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { createRemotePair, createRepo, git, type Repo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"
import { statusLines } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const pull = (directory: string) => host.rpc.gitPull({ directory, runID: "run", stash: true }) as Promise<GitResult>
const switchTo = (directory: string, branch: string) =>
  host.rpc.gitSwitch({ directory, runID: "run", branch, remote: false, stash: true }) as Promise<GitResult>
const merge = (directory: string, stash: boolean, rebase = false) =>
  host.rpc.gitMergeBase({
    directory,
    runID: "run",
    branch: "main",
    base: "main",
    stash,
    ...(rebase ? { rebase } : {}),
  }) as Promise<GitResult>
const discard = (directory: string) => host.rpc.gitDiscardAll({ directory }) as Promise<GitResult>
const activity = (directory: string) =>
  host.rpc.gitActivity({ directory }) as Promise<{
    entries: { action: string; backup?: string; available?: boolean }[]
  }>
const restore = (directory: string, sha: string) =>
  host.rpc.gitRestoreBackup({ directory, sha, separate: false }) as Promise<GitResult>

/** A checkout one commit behind its fetched remote, with a second branch `other`. */
function behind() {
  const { upstream, local } = createRemotePair({ "README.md": "base\n" })
  upstream.commit("Remote change", { "remote.txt": "remote\n" })
  upstream.git("push", "-q")
  local.git("fetch", "-q")
  local.git("branch", "other")
  return { local, target: upstream.head() }
}

const nestWorktree = (repo: Repo) => repo.git("worktree", "add", "-q", "-b", "nested", repo.path(".worktrees/nested"))

describe("a folder whose files are all untracked", () => {
  const flows: [string, (directory: string) => Promise<GitResult>][] = [
    ["pull", pull],
    ["merge", (directory) => merge(directory, true)],
    ["rebase", (directory) => merge(directory, true, true)],
    ["switch", (directory) => switchTo(directory, "other")],
  ]
  for (const [name, flow] of flows)
    test(`stash, ${name} and reapply from it brings every edit back`, async () => {
      const { local } = behind()
      local.write("pkg/work.txt", "work\n").write("README.md", "edited\n")
      const result = await flow(local.path("pkg"))
      expect(result).toMatchObject({ ok: true, stashBackup: local.git("rev-parse", "stash@{0}") })
      expect(local.read("pkg/work.txt")).toBe("work\n")
      expect(statusLines(local.dir)).toEqual([" M README.md", "?? pkg/work.txt"])
    })

  test("a switch git refuses puts the edits back", async () => {
    const { local } = behind()
    local.write("pkg/work.txt", "work\n")
    expect((await switchTo(local.path("pkg"), "missing")).ok).toBe(false)
    expect(local.read("pkg/work.txt")).toBe("work\n")
  })

  test("switching from a folder the other branch doesn't have keeps the edits made in it", async () => {
    const repo = createRepo()
    repo.git("branch", "old")
    repo.commit("Package", { "pkg/a.txt": "a\n" })
    repo.write("pkg/new.txt", "new\n")
    expect((await switchTo(repo.path("pkg"), "old")).ok).toBe(true)
    expect(repo.read("pkg/new.txt")).toBe("new\n")
  })

  test("its discard can be found and restored", async () => {
    const repo = createRepo()
    repo.write("pkg/work.txt", "work\n").write("README.md", "elsewhere\n")
    const result = await discard(repo.path("pkg"))
    expect(result).toMatchObject({ ok: true, stashBackup: repo.git("rev-parse", "stash@{0}") })
    expect(statusLines(repo.dir)).toEqual([" M README.md"])
    expect(existsSync(repo.path("pkg"))).toBe(true)
    expect((await activity(repo.path("pkg"))).entries[0]).toMatchObject({
      action: "discard",
      backup: result.stashBackup,
      available: true,
    })
    repo.git("restore", "README.md")
    expect((await restore(repo.path("pkg"), result.stashBackup!)).ok).toBe(true)
    expect(repo.read("pkg/work.txt")).toBe("work\n")
  })
})

describe("a file from git add -N", () => {
  const intent = (repo: Repo) => repo.write("new.txt", "new\n").git("add", "-N", "new.txt")

  test("is stashed and comes back as it was", async () => {
    const { local } = behind()
    intent(local)
    local.write("README.md", "edited\n")
    expect((await pull(local.dir)).ok).toBe(true)
    expect(local.read("new.txt")).toBe("new\n")
    expect(statusLines(local.dir)).toEqual([" M README.md", " A new.txt"])
  })

  test("is discarded with its content in the backup, even when it's ignored", async () => {
    const repo = createRepo({ files: { ".gitignore": "*.log\n" } })
    intent(repo)
    repo.write("kept.log", "log\n").git("add", "-N", "-f", "kept.log")
    const result = await discard(repo.dir)
    expect(result.ok).toBe(true)
    expect(statusLines(repo.dir)).toEqual([])
    expect(existsSync(repo.path("kept.log"))).toBe(false)
    expect((await restore(repo.dir, result.stashBackup!)).ok).toBe(true)
    expect(repo.read("new.txt")).toBe("new\n")
    expect(repo.read("kept.log")).toBe("log\n")
  })

  test("outside the discarded folder is left alone, and out of the backup", async () => {
    const repo = createRepo({ files: { "pkg/a.txt": "a\n" } })
    intent(repo)
    repo.write("pkg/a.txt", "edited\n")
    const result = await discard(repo.path("pkg"))
    expect(result.ok).toBe(true)
    expect(statusLines(repo.dir)).toEqual([" A new.txt"])
    expect(repo.git("ls-tree", "-r", "--name-only", `${result.stashBackup}^2`)).toBe("pkg/a.txt")
  })

  test("keeps its state when git can't stash", async () => {
    const repo = createRepo()
    intent(repo)
    repo.write(".git/refs/stash.lock", "")
    expect((await discard(repo.dir)).ok).toBe(false)
    expect(statusLines(repo.dir)).toEqual([" A new.txt"])
    expect(repo.read("new.txt")).toBe("new\n")
  })
})

describe("a nested worktree that isn't ignored", () => {
  for (const rebase of [false, true])
    for (const stash of [false, true])
      test(`doesn't stop a ${rebase ? "rebase" : "merge"} or leave a stash (stash: ${stash})`, async () => {
        const { local, target } = behind()
        nestWorktree(local)
        expect((await merge(local.dir, stash, rebase)).ok).toBe(true)
        expect(local.head()).toBe(target)
        expect(local.git("stash", "list")).toBe("")
        expect(existsSync(local.path(".worktrees/nested/README.md"))).toBe(true)
      })

  test("doesn't stop other edits from being stashed and reapplied", async () => {
    const { local, target } = behind()
    nestWorktree(local)
    local.write("README.md", "edited\n").write(".worktrees/notes.txt", "notes\n")
    expect((await pull(local.dir)).ok).toBe(true)
    expect(local.head()).toBe(target)
    expect(statusLines(local.dir)).toEqual([" M README.md", "?? .worktrees/nested/", "?? .worktrees/notes.txt"])
  })

  test("without commits doesn't stop other edits from being stashed and reapplied", async () => {
    const { local, target } = behind()
    git(local.dir, "init", "-q", local.path("vendor/tool"))
    local.write("vendor/tool/file.txt", "inside\n").write("README.md", "edited\n")
    expect((await pull(local.dir)).ok).toBe(true)
    expect(local.head()).toBe(target)
    expect(local.read("README.md")).toBe("edited\n")
    expect(local.read("vendor/tool/file.txt")).toBe("inside\n")
  })

  test("doesn't stop a discard from being restored", async () => {
    const repo = createRepo()
    nestWorktree(repo)
    repo.write("README.md", "edited\n")
    const result = await discard(repo.dir)
    expect(result.remaining).toEqual([".worktrees/nested/"])
    expect((await restore(repo.dir, result.stashBackup!)).ok).toBe(true)
    expect(repo.read("README.md")).toBe("edited\n")
  })

  test("leaves nothing to discard when it's the only change", async () => {
    const repo = createRepo()
    nestWorktree(repo)
    expect((await discard(repo.dir)).stashBackup).toBeUndefined()
    expect(repo.git("stash", "list")).toBe("")
  })
})

test("edits inside a submodule still stop a stash, with everything back in place", async () => {
  const { local } = behind()
  const library = createRepo({ name: "library" })
  local.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", library.dir, "lib")
  local.git("commit", "-q", "-m", "Submodule")
  local.write("lib/README.md", "inside\n").write("README.md", "edited\n")
  const result = await switchTo(local.dir, "other")
  expect(result.ok).toBe(false)
  expect(result.output).toContain("git can't stash lib, so nothing else was done. Local changes are back in place.")
  expect(statusLines(local.dir)).toEqual([" M README.md", " M lib"])
})
