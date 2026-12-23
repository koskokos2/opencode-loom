import { beforeAll, describe, expect, test } from "bun:test"
import { symlinkSync } from "node:fs"
import { createRemotePair, createRepo, git, type Repo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"
import { statusLines } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const discard = (directory: string) => host.rpc.gitDiscardAll({ directory }) as Promise<GitResult>
const restore = (directory: string, sha: string, separate = false) =>
  host.rpc.gitRestoreBackup({ directory, sha, separate }) as Promise<GitResult>
const pull = (directory: string, stash = false) =>
  host.rpc.gitPull({ directory, runID: "run", stash }) as Promise<GitResult>
const update = (directory: string, rebase: boolean, stash = false) =>
  host.rpc.gitMergeBase({
    directory,
    runID: "run",
    branch: "feature",
    base: "main",
    stash,
    rebase,
  }) as Promise<GitResult>
const switchTo = (directory: string, branch: string) =>
  host.rpc.gitSwitch({ directory, runID: "run", branch, remote: false, stash: true }) as Promise<GitResult>
const stashes = (repo: Repo) => repo.git("stash", "list").split("\n").filter(Boolean)

/** Stops tracking `local.env` and ignores it, without committing that. */
const untrack = (repo: Repo) => {
  repo.git("rm", "-q", "--cached", "local.env")
  return repo.write(".gitignore", "local.env\n").write("local.env", "secret\n")
}

describe("a rebase over a file the branch stopped tracking", () => {
  const files = { "local.env": "template\n", "a.txt": "a\n" }
  const branch = (name: string) => {
    const pair = createRemotePair(files)
    if (name !== "main") pair.local.git("switch", "-q", "-c", name)
    untrack(pair.local).git("add", ".gitignore")
    pair.local.git("commit", "-q", "-m", "Stop tracking")
    return pair
  }
  const advance = (upstream: Repo) => {
    upstream.commit("Remote change", { "remote.txt": "remote\n" })
    upstream.git("push", "-q")
  }

  for (const stash of [false, true])
    test(`is refused ${stash ? "before stashing local edits" : "on a clean checkout"}, while a merge goes ahead`, async () => {
      const { upstream, local } = branch("feature")
      advance(upstream)
      local.git("fetch", "-q")
      if (stash) local.write("a.txt", "edited\n")
      const head = local.head()
      const result = await update(local.dir, true, stash)
      expect(result.ok).toBe(false)
      expect(result.output).toContain("Nothing was changed. Rebasing would delete local.env")
      expect([local.head(), local.read("local.env"), stashes(local).length]).toEqual([head, "secret\n", 0])
      expect(await update(local.dir, false, stash)).toMatchObject({ ok: true })
      expect(local.read("local.env")).toBe("secret\n")
    })

  for (const fetched of [true, false])
    test(`stops a rebasing pull ${fetched ? "that is known to be behind" : "whose remote moved since the last fetch"}`, async () => {
      const { upstream, local } = branch("main")
      local.git("config", "pull.rebase", "true")
      advance(upstream)
      if (fetched) local.git("fetch", "-q")
      const head = local.head()
      for (const stash of [false, true]) {
        if (stash) local.write("a.txt", "edited\n")
        const result = await pull(local.dir, stash)
        expect(result.ok).toBe(false)
        expect(result.output).toContain("Rebasing would delete local.env")
      }
      expect([local.head(), local.read("local.env"), stashes(local).length]).toEqual([head, "secret\n", 0])
    })

  test("doesn't stop a pull that merges or has nothing to bring in", async () => {
    const { upstream, local } = branch("main")
    local.git("config", "pull.rebase", "true")
    expect(await pull(local.dir)).toMatchObject({ ok: true })
    advance(upstream)
    local.git("config", "branch.main.rebase", "false")
    expect(await pull(local.dir)).toMatchObject({ ok: true })
    expect([local.read("local.env"), local.read("remote.txt")]).toEqual(["secret\n", "remote\n"])
  })
})

describe("an ignored folder in place of a tracked link", () => {
  const replaced = () => {
    const repo = createRepo({ files: { ".gitignore": "data/\n", "a.txt": "a\n" } })
    symlinkSync("elsewhere", repo.path("data"))
    repo.commit("Link")
    repo.git("branch", "other")
    return repo.remove("data").write("data/db", "mine\n").write("a.txt", "edited\n")
  }

  test("stops a stashed switch and a discard before they change anything", async () => {
    const repo = replaced()
    const before = statusLines(repo.dir)
    for (const result of [await switchTo(repo.dir, "other"), await discard(repo.dir)]) {
      expect(result.ok).toBe(false)
      expect(result.output).toContain("data took the place of a tracked file and is ignored")
    }
    expect([repo.branch(), repo.read("data/db"), stashes(repo).length]).toEqual(["main", "mine\n", 0])
    expect(statusLines(repo.dir)).toEqual(before)
  })
})

describe("a file removed from the index and ignored, but still there", () => {
  const files = { "local.env": "template\n", "pkg/local.env": "p\n", "a.txt": "a\n" }
  const untracked = () => untrack(createRepo({ files })).write("a.txt", "edited\n").write("new.txt", "new\n")

  for (const separate of [false, true])
    test(`is discarded into one backup that can be restored${separate ? " beside the checkout" : ""}`, async () => {
      const repo = untracked()
      const before = statusLines(repo.dir)
      const result = await discard(repo.dir)
      expect(result).toMatchObject({ ok: true })
      expect(result.remaining).toBeUndefined()
      expect([statusLines(repo.dir), stashes(repo).length]).toEqual([[], 1])
      const restored = await restore(repo.dir, result.stashBackup!, separate)
      expect(restored.ok).toBe(true)
      expect(statusLines(restored.output)).toEqual(before)
      expect(git(restored.output, "hash-object", "local.env")).toBe(untracked().git("hash-object", "local.env"))
    })

  test("is refused with a reason where git can't stash it, leaving everything as it was", async () => {
    const nested = untracked()
    git(nested.dir, "init", "-q", nested.path("tool"))
    nested.write("tool/file.txt", "inside\n")
    const inside = createRepo({ files })
    inside.git("rm", "-q", "--cached", "pkg/local.env")
    inside.write(".gitignore", "local.env\n").write("a.txt", "edited\n")
    for (const [repo, folder] of [
      [nested, nested.dir],
      [inside, inside.path("pkg")],
    ] as const) {
      const before = statusLines(repo.dir)
      const result = await discard(folder)
      expect(result.ok).toBe(false)
      expect(result.output).toContain("Commit the removal first")
      expect([statusLines(repo.dir), stashes(repo).length]).toEqual([before, 0])
    }
  })
})

describe("a discard git used to stop halfway", () => {
  test("clears staged changes the files no longer have", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.write("a.txt", "staged\n").write("new.txt", "new\n").git("add", "-A")
    repo.write("a.txt", "a\n").remove("new.txt")
    const result = await discard(repo.dir)
    expect(result).toMatchObject({ ok: true, stashBackup: expect.any(String) })
    expect([statusLines(repo.dir), stashes(repo).length]).toEqual([[], 1])
  })

  test("ignores a setting that rejects whitespace errors", async () => {
    const repo = createRepo({ files: { "a.txt": "a  \n" } })
    repo.git("config", "apply.whitespace", "error")
    repo.write("a.txt", "b\n")
    expect(await discard(repo.dir)).toMatchObject({ ok: true })
    expect(repo.read("a.txt")).toBe("a  \n")
  })
})

describe("a file deleted from the index but still there", () => {
  const twin = () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "b.txt": "b\n" } })
    repo.git("branch", "other")
    repo.git("rm", "-q", "--cached", "a.txt")
    repo.write("a.txt", "mine\n").write("b.txt", "edited\n").write("new.txt", "new\n")
    symlinkSync("a.txt", repo.path("link"))
    return repo
  }

  test("comes back from a backup and a stashed switch without an error", async () => {
    const repo = twin()
    const before = statusLines(repo.dir)
    const { stashBackup = "" } = await discard(repo.dir)
    expect(await restore(repo.dir, stashBackup, true)).toMatchObject({ ok: true })
    expect(await restore(repo.dir, stashBackup)).toMatchObject({ ok: true })
    expect(await switchTo(repo.dir, "other")).toMatchObject({ ok: true })
    expect([repo.branch(), statusLines(repo.dir)]).toEqual(["other", before])
    expect([repo.read("a.txt"), repo.read("b.txt"), repo.read("new.txt")]).toEqual(["mine\n", "edited\n", "new\n"])
  })

  test("still reports a backup that really didn't come back", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.git("switch", "-q", "-c", "other")
    repo.commit("Other", { "a.txt": "theirs\n" })
    repo.git("switch", "-q", "main")
    repo.git("rm", "-q", "--cached", "a.txt")
    repo.write("a.txt", "mine\n")
    const result = await switchTo(repo.dir, "other")
    expect(result).toMatchObject({ ok: false, mergeStep: "reapply", stashBackup: expect.any(String) })
  })

  test("a folder where a file was is still reported when it can't come back", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.remove("a.txt").write("a.txt/inner", "mine\n")
    const { stashBackup = "" } = await discard(repo.dir)
    expect((await restore(repo.dir, stashBackup)).ok).toBe(false)
  })
})
