import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync } from "node:fs"
import { discardAll } from "../../support/seams"
import { createRepo, git, tempDir } from "../../support/git-fixture"
import { startConflict, statusLines as status } from "./helpers"

describe("discarding everything", () => {
  test("moves staged, unstaged and untracked changes into a named stash and keeps ignored files", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "b.txt": "b\n", ".gitignore": "*.log\n" } })
    repo.write("a.txt", "staged\n").git("add", "a.txt")
    repo.write("b.txt", "unstaged\n").write("new.txt", "untracked\n").write("debug.log", "ignored\n")

    const result = await discardAll(repo.dir, "discard test one")
    expect(result.ok).toBe(true)
    expect(result.output).toContain("discard test one")
    expect(result.remaining).toBeUndefined()
    expect(status(repo.dir)).toEqual([])
    expect(repo.git("reflog", "--format=%gs")).toBe("commit (initial): Initial")
    expect(repo.read("debug.log")).toBe("ignored\n")
    expect(result.stashBackup).toBe(repo.git("rev-parse", "stash@{0}"))
    expect(repo.git("log", "-1", "--format=%gs", "-g", "refs/stash")).toBe("On main: discard test one")
    expect(repo.git("show", `${result.stashBackup}^2:a.txt`)).toBe("staged")
    expect(repo.git("show", `${result.stashBackup}:b.txt`)).toBe("unstaged")
    expect(repo.git("show", `${result.stashBackup}^3:new.txt`)).toBe("untracked")
  })

  test("finds its stash by message even when it isn't the newest", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n")
    const first = await discardAll(repo.dir, "first discard")
    repo.write("README.md", "edited again\n")
    const second = await discardAll(repo.dir, "second discard")
    expect(first.stashBackup).toBeDefined()
    expect(second.stashBackup).toBeDefined()
    expect(first.stashBackup).not.toBe(second.stashBackup)
    expect(repo.git("stash", "list", "--format=%H").split("\n")).toEqual([second.stashBackup!, first.stashBackup!])
  })

  test("a folder inside a checkout discards only its own changes", async () => {
    const repo = createRepo({ files: { "pkg/a.txt": "a\n", "top.txt": "t\n" } })
    repo.write("pkg/a.txt", "a2\n").write("pkg/new.txt", "n\n").write("top.txt", "t2\n")
    const result = await discardAll(repo.path("pkg"), "scoped discard")
    expect(result.ok).toBe(true)
    expect(status(repo.dir)).toEqual([" M top.txt"])
    expect(repo.read("pkg/a.txt")).toBe("a\n")
  })

  test("leaves nested repositories in place and reports them", async () => {
    const repo = createRepo()
    git(repo.dir, "init", "-q", repo.path("tool"))
    repo.write("tool/file.txt", "inside\n").write("README.md", "edited\n").write("loose.txt", "x\n")
    const result = await discardAll(repo.dir, "nested discard")
    expect(result.ok).toBe(true)
    expect(result.remaining).toEqual(["tool/"])
    expect(repo.read("tool/file.txt")).toBe("inside\n")
    expect(repo.read("README.md")).toBe("# Fixture\n")
    expect(existsSync(repo.path("loose.txt"))).toBe(false)
  })

  test("a nested repository with commits inside an untracked folder is left in place", async () => {
    const repo = createRepo()
    const nested = repo.path("vendor/tool")
    git(repo.dir, "init", "-q", nested)
    repo.write("vendor/tool/file.txt", "inside\n").write("README.md", "edited\n")
    git(nested, "add", ".")
    git(nested, "commit", "-qm", "Nested")
    const result = await discardAll(repo.dir, "deep nested discard")
    expect(result.ok).toBe(true)
    expect(result.remaining).toEqual(["vendor/tool/"])
    expect(repo.read("vendor/tool/file.txt")).toBe("inside\n")
  })

  test("a nested repository without commits doesn't stop the other changes from being discarded", async () => {
    const repo = createRepo()
    git(repo.dir, "init", "-q", repo.path("vendor/tool"))
    repo.write("vendor/tool/file.txt", "inside\n").write("README.md", "edited\n")
    const result = await discardAll(repo.dir, "unborn nested discard")
    expect(result).toMatchObject({ ok: true, remaining: ["vendor/tool/"] })
    expect(repo.read("README.md")).toBe("# Fixture\n")
    expect(repo.read("vendor/tool/file.txt")).toBe("inside\n")
  })

  // git saves the stash first, then can't put back a file in a folder it may not write to.
  test("a stash that fails after saving names the stash holding the changes", async () => {
    const repo = createRepo({ files: { "locked/file.txt": "inside\n" } })
    repo.write("locked/file.txt", "edited\n")
    chmodSync(repo.path("locked"), 0o555)
    const result = await discardAll(repo.dir, "failed discard").finally(() => chmodSync(repo.path("locked"), 0o755))
    expect(result.ok).toBe(false)
    const saved = repo.git("stash", "list", "--format=%H")
    expect(result.output).toEndWith(`Stash ${saved} holds the changes; check the folder for any left behind.`)
  })

  test("with nothing to discard there is no backup", async () => {
    const repo = createRepo()
    const result = await discardAll(repo.dir, "empty discard")
    expect(result).toEqual({ ok: true, output: "No local changes to save" })
  })

  test("refuses while a merge is waiting for conflicts to be resolved", async () => {
    const repo = createRepo()
    startConflict(repo)
    expect(await discardAll(repo.dir, "merge discard")).toEqual({
      ok: false,
      output: "Finish or abort the merge first.",
    })
    expect(repo.git("stash", "list")).toBe("")
  })

  test("reports git's error outside a repository", async () => {
    const result = await discardAll(tempDir("plain"), "nowhere")
    expect(result.ok).toBe(false)
    expect(result.output).toMatch(/not a git repository/i)
  })
})
