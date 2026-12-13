import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { createRepo, tempDir } from "../../support/git-fixture"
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

type Options = { branch?: string; base?: string; stash?: boolean; rebase?: boolean }
const update = (directory: string, { branch = "feature", base = "main", stash = false, rebase }: Options = {}) =>
  host.rpc.gitMergeBase({
    directory,
    runID: "update",
    branch,
    base,
    stash,
    ...(rebase === undefined ? {} : { rebase }),
  }) as Promise<GitResult>

/** `feature` with one commit of its own, checked out, and an `origin/main` one commit ahead of where it started. */
function diverged(featureFiles: Record<string, string> = { "feature.txt": "feature\n" }) {
  const repo = createRepo({ files: { "README.md": "base\n", "other.txt": "other\n" } })
  repo.git("switch", "-q", "-c", "feature")
  const featureTip = repo.commit("Feature", featureFiles)
  repo.git("switch", "-q", "main")
  const target = repo.commit("Main", { "README.md": "main\n" })
  repo.git("update-ref", "refs/remotes/origin/main", target)
  repo.git("switch", "-q", "feature")
  return { repo, target, featureTip }
}

describe("rebase", () => {
  test("replays the branch's commits onto the remote base", async () => {
    const { repo, target } = diverged()
    const result = await update(repo.dir, { rebase: true })
    expect(result.ok).toBe(true)
    expect(repo.git("rev-parse", "HEAD~1")).toBe(target)
    expect(repo.git("rev-list", "--merges", "--count", "HEAD")).toBe("0")
    expect(repo.branch()).toBe("feature")
    expect(result.output).toBe(`${outputText(host.events, "update")}\n`)
    expect(changedDirectories(host.events)).toEqual([repo.dir])
  })

  test("leaves other branches stacked on this one where they were", async () => {
    const { repo, featureTip } = diverged()
    repo.git("branch", "stacked", "feature")
    expect((await update(repo.dir, { rebase: true })).ok).toBe(true)
    expect(repo.git("rev-parse", "stacked")).toBe(featureTip)
  })

  test("stashes local changes, rebases and reapplies them", async () => {
    const { repo, target } = diverged()
    repo.write("other.txt", "edited\n")
    const result = await update(repo.dir, { rebase: true, stash: true })
    expect(result.ok).toBe(true)
    expect(repo.git("rev-parse", "HEAD~1")).toBe(target)
    expect(repo.read("other.txt")).toBe("edited\n")
    expect(result.output).toContain(`Backup kept in stash ${result.stashBackup} (Loom rebase feature onto main (`)
  })

  test("a conflicting rebase stops with the rebase in progress and the edits in the stash", async () => {
    const { repo } = diverged({ "README.md": "feature\n" })
    repo.write("other.txt", "edited\n")
    const result = await update(repo.dir, { rebase: true, stash: true })
    expect(result).toMatchObject({ ok: false, mergeStep: "merge" })
    expect(result.output).toContain(
      `Local edits remain in stash ${result.stashBackup} (Loom rebase feature onto main (`,
    )
    expect(existsSync(repo.path(".git/rebase-merge"))).toBe(true)
  })

  test("local edits that conflict with the rebased result stay in the stash", async () => {
    const { repo } = diverged()
    repo.write("README.md", "edited\n")
    const result = await update(repo.dir, { rebase: true, stash: true })
    expect(result).toMatchObject({ ok: false, mergeStep: "reapply" })
    expect(result.output).toContain("error: Rebased onto main, but couldn't reapply local edits. Stash")
    expect(repo.git("show", `${result.stashBackup}:README.md`)).toBe("edited")
  })

  test("asks to stash when local changes appeared", async () => {
    const { repo } = diverged()
    repo.write("other.txt", "edited\n")
    expect(await update(repo.dir, { rebase: true })).toEqual({
      ok: false,
      output: "error: Local changes appeared. Reopen the menu to stash, rebase and reapply.",
    })
  })
})

describe("merge", () => {
  test("merges the remote base with a merge commit named after it", async () => {
    const { repo, target } = diverged()
    const result = await update(repo.dir)
    expect(result.ok).toBe(true)
    expect(repo.git("log", "-1", "--format=%s")).toBe("Merge origin/main into feature")
    expect(repo.git("rev-parse", "HEAD^2")).toBe(target)
  })

  test("asks to stash when local changes appeared", async () => {
    const { repo } = diverged()
    repo.write("other.txt", "edited\n")
    expect(await update(repo.dir)).toEqual({
      ok: false,
      output: "error: Local changes appeared. Reopen the menu to stash, merge and reapply.",
    })
  })

  test("local edits that conflict with the merged result stay in the stash", async () => {
    const { repo } = diverged()
    repo.write("README.md", "edited\n")
    const result = await update(repo.dir, { stash: true })
    expect(result).toMatchObject({ ok: false, mergeStep: "reapply" })
    expect(result.output).toContain("error: Merged main, but couldn't reapply local edits. Stash")
  })

  test("when git can't stash a nested repository, doesn't merge and puts the other changes back", async () => {
    const { repo, featureTip } = diverged()
    repo.git("init", "-q", "nested")
    repo.write("nested/file.txt", "x")
    repo.write("other.txt", "edited\n")
    const result = await update(repo.dir, { stash: true })
    expect(result).toEqual({
      ok: false,
      output: expect.stringMatching(
        /error: git can't stash nested\/, so nothing else was done\. Local changes are back in place\.$/,
      ),
    })
    expect(repo.head()).toBe(featureTip)
    expect(repo.read("other.txt")).toBe("edited\n")
  })

  test("refuses to stash while a merge is in progress", async () => {
    const { repo } = diverged({ "README.md": "feature\n" })
    expect(() => repo.git("merge", "-q", "origin/main")).toThrow()
    expect(await update(repo.dir, { stash: true })).toEqual({
      ok: false,
      output: "error: Finish or abort the merge first.",
    })
  })
})

describe("refusals", () => {
  test("reports nothing to do when the branch already has the base", async () => {
    const { repo } = diverged()
    repo.git("update-ref", "refs/remotes/origin/main", "main~1")
    expect(await update(repo.dir)).toEqual({ ok: true, output: "Already up to date." })
  })

  test("refuses when a different branch is checked out", async () => {
    const { repo } = diverged()
    expect(await update(repo.dir, { branch: "other" })).toEqual({
      ok: false,
      output: "error: The checked-out branch changed. Reopen the folder menu.",
    })
  })

  test.each(["HEAD", "bad..name"])("refuses the base %p", async (base) => {
    const { repo } = diverged()
    expect(await update(repo.dir, { base })).toEqual({ ok: false, output: "error: Invalid base branch." })
  })

  test("refuses a base with no remote-tracking branch", async () => {
    const { repo } = diverged()
    expect(await update(repo.dir, { base: "develop" })).toEqual({
      ok: false,
      output: "error: Couldn't find origin/develop.",
    })
  })

  test("refuses a folder outside any repository, and a relative one", async () => {
    expect(await update(tempDir("plain"))).toEqual({ ok: false, output: "error: Couldn't identify the repository." })
    expect(await update("relative/folder")).toEqual({ ok: false, output: "Not an absolute path." })
  })

  test("refuses while another git action runs in the folder", async () => {
    const { upstream, local } = githubRemotePair()
    upstream.commit("Remote")
    upstream.git("push", "-q")
    const pulling = host.rpc.gitPull({ directory: local.dir, runID: "pull" }) as Promise<GitResult>
    expect(await update(local.dir, { branch: "main" })).toEqual({
      ok: false,
      output: "error: Another git action is still running here.",
    })
    expect((await pulling).ok).toBe(true)
  })
})
