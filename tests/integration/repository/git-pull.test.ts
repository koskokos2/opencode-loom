import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { createRepo, git, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"
import { changedDirectories, githubRemotePair, outputText } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => {
  host.events.length = 0
})

const pull = (directory: string, stash?: boolean, runID = "pull") =>
  host.rpc.gitPull({ directory, runID, ...(stash === undefined ? {} : { stash }) }) as Promise<GitResult>

/** A checkout whose remote has one new commit, changing `README.md` to `remote`. */
function behindRemote() {
  const pair = githubRemotePair("acme/web", { "README.md": "base\n", "other.txt": "other\n" })
  pair.upstream.commit("Remote change", { "README.md": "remote\n" })
  pair.upstream.git("push", "-q")
  return { ...pair, target: pair.upstream.head() }
}

describe("without stashing", () => {
  test("fast-forwards to the remote, streaming git's output and reporting the folder changed", async () => {
    const { local, target } = behindRemote()
    const result = await pull(local.dir, undefined, "run-1")
    expect(result.ok).toBe(true)
    expect(local.head()).toBe(target)
    expect(result.output).toContain("Fast-forward")
    expect(outputText(host.events, "run-1")).toBe(result.output)
    expect(changedDirectories(host.events)).toEqual([local.dir])
  })

  test("fails without an upstream and reports git's reason", async () => {
    const repo = createRepo()
    const result = await pull(repo.dir)
    expect(result.ok).toBe(false)
    expect(result.output).toMatch(/no tracking information|no remote/i)
  })

  test("refuses a relative folder", async () => {
    expect(await pull("relative/folder")).toEqual({ ok: false, output: "Not an absolute path." })
  })

  test("refuses to start while another git action runs in the folder", async () => {
    const { local } = behindRemote()
    const first = pull(local.dir)
    const second = await pull(local.dir)
    expect(second).toEqual({ ok: false, output: "Another git action is still running here." })
    expect((await first).ok).toBe(true)
  })

  test("a merge conflict stops the pull with the merge in progress", async () => {
    const { local } = behindRemote()
    local.git("config", "pull.rebase", "false")
    local.commit("Local change", { "README.md": "local\n" })
    const result = await pull(local.dir)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("CONFLICT")
    expect(existsSync(local.path(".git/MERGE_HEAD"))).toBe(true)
  })
})

describe("stashing local changes", () => {
  test("with a clean working copy, pulls without a stash", async () => {
    const { local, target } = behindRemote()
    const result = await pull(local.dir, true)
    expect(result.ok).toBe(true)
    expect(result.stashBackup).toBeUndefined()
    expect(local.head()).toBe(target)
    expect(local.git("stash", "list")).toBe("")
  })

  test("stashes, pulls and reapplies local changes, keeping the stash as a backup", async () => {
    const { local, target } = behindRemote()
    local.write("other.txt", "edited\n")
    local.write("new.txt", "untracked\n")
    const result = await pull(local.dir, true, "run-2")
    expect(result.ok).toBe(true)
    expect(local.head()).toBe(target)
    expect(local.read("other.txt")).toBe("edited\n")
    expect(local.read("new.txt")).toBe("untracked\n")
    expect(result.stashBackup).toMatch(/^[0-9a-f]{40}$/)
    expect(result.output).toContain(`Reapplied local changes. Backup kept in stash ${result.stashBackup} (Loom pull (`)
    expect(local.git("stash", "list", "--format=%H")).toBe(result.stashBackup!)
    expect(outputText(host.events, "run-2")).toContain("Fast-forward")
    expect(changedDirectories(host.events)).toEqual([local.dir])
  })

  test("local changes that conflict with the pulled commits stay in the stash", async () => {
    const { local, target } = behindRemote()
    local.write("README.md", "local edit\n")
    const result = await pull(local.dir, true)
    expect(result).toMatchObject({ ok: false, mergeStep: "reapply" })
    expect(result.output).toContain("error: Pulled, but couldn't reapply local changes. Stash")
    expect(local.head()).toBe(target)
    expect(local.git("show", `${result.stashBackup}:README.md`)).toBe("local edit")
  })

  test("a pull that stopped before changing the branch puts the local changes back", async () => {
    const { local } = behindRemote()
    local.git("remote", "set-url", "origin", tempDir("missing") + "/nowhere.git")
    const before = local.head()
    local.write("other.txt", "edited\n")
    const result = await pull(local.dir, true)
    expect(result.ok).toBe(false)
    expect(result.stashBackup).toBeUndefined()
    expect(local.head()).toBe(before)
    expect(local.read("other.txt")).toBe("edited\n")
  })

  test("a pull stopped by a merge conflict leaves the local changes in the named stash", async () => {
    const { local } = behindRemote()
    local.git("config", "pull.rebase", "false")
    local.commit("Local change", { "README.md": "local\n" })
    local.write("other.txt", "edited\n")
    const result = await pull(local.dir, true)
    expect(result).toMatchObject({ ok: false, mergeStep: "merge" })
    expect(result.output).toContain(`Local edits remain in stash ${result.stashBackup} (Loom pull (`)
    expect(local.git("show", `${result.stashBackup}:other.txt`)).toBe("edited")
  })

  test("refuses to stash while a merge is in progress", async () => {
    const { local } = behindRemote()
    local.git("config", "pull.rebase", "false")
    local.commit("Local change", { "README.md": "local\n" })
    expect((await pull(local.dir)).ok).toBe(false)
    expect(await pull(local.dir, true)).toEqual({ ok: false, output: "error: Finish or abort the merge first." })
  })

  test("when git can't stash a nested repository, doesn't pull and puts the other changes back", async () => {
    const { local } = behindRemote()
    const before = local.head()
    local.git("init", "-q", "nested")
    local.write("nested/file.txt", "x")
    local.write("other.txt", "edited\n").write("added.txt", "new\n")
    const result = await pull(local.dir, true)
    expect(result.ok).toBe(false)
    expect(result.output).toEndWith(
      "error: git can't stash nested/, so nothing else was done. Local changes are back in place.",
    )
    expect(result.stashBackup).toBeUndefined()
    expect(local.head()).toBe(before)
    expect(local.read("other.txt")).toBe("edited\n")
    expect(local.read("added.txt")).toBe("new\n")
    expect(local.read("nested/file.txt")).toBe("x")
  })

  test("refuses a folder outside any repository, and a relative one", async () => {
    expect(await pull(tempDir("plain"), true)).toEqual({
      ok: false,
      output: "error: Couldn't identify the repository.",
    })
    expect(await pull("relative/folder", true)).toEqual({ ok: false, output: "Not an absolute path." })
  })
})

test("a successful pull counts as the repository's background fetch for the period", async () => {
  const { upstream, local } = behindRemote()
  expect((await pull(local.dir)).ok).toBe(true)
  upstream.commit("Later")
  upstream.git("push", "-q")
  await host.rpc.gitFetch({ directories: [local.dir], periodMs: 60_000 })
  await Bun.sleep(500)
  expect(host.events.filter((event) => event.event === "fetched")).toEqual([])
  expect(git(local.dir, "rev-parse", "origin/main")).not.toBe(upstream.head())
})
