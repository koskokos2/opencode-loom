import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { checkMergeCheckout, operationInProgress } from "../../support/seams"
import { createRepo, openRepo, tempDir, type Repo } from "../../support/git-fixture"
import { startConflict } from "./helpers"

describe("operations stopped partway", () => {
  test("a clean checkout has none", async () => {
    expect(await operationInProgress(createRepo().dir)).toBeUndefined()
  })

  test("a folder that isn't a repository has none", async () => {
    expect(await operationInProgress(tempDir("plain"))).toBeUndefined()
  })

  test("a conflicted merge", async () => {
    const repo = createRepo()
    startConflict(repo)
    expect(await operationInProgress(repo.dir)).toBe("merge")
  })

  const diverge = (repo: Repo) => {
    repo.git("switch", "-q", "-c", "topic")
    const topic = repo.commit("Topic", { "README.md": "topic\n" })
    repo.git("switch", "-q", "main")
    repo.commit("Main", { "README.md": "main\n" })
    return topic
  }

  test("a conflicted rebase", async () => {
    const repo = createRepo()
    diverge(repo)
    repo.git("switch", "-q", "topic")
    expect(() => repo.git("rebase", "main")).toThrow()
    expect(await operationInProgress(repo.dir)).toBe("rebase")
  })

  test("a conflicted cherry-pick", async () => {
    const repo = createRepo()
    const topic = diverge(repo)
    expect(() => repo.git("cherry-pick", topic)).toThrow()
    expect(await operationInProgress(repo.dir)).toBe("cherry-pick")
  })

  test("a conflicted revert", async () => {
    const repo = createRepo()
    const change = repo.commit("Change", { "README.md": "one\n" })
    repo.commit("Change again", { "README.md": "two\n" })
    expect(() => repo.git("revert", "--no-edit", change)).toThrow()
    expect(await operationInProgress(repo.dir)).toBe("revert")
  })

  test.each([
    ["rebase-apply", "rebase"],
    ["sequencer", "cherry-pick"],
  ])("a leftover %s folder", async (marker, operation) => {
    const repo = createRepo()
    mkdirSync(repo.path(join(".git", marker)))
    expect<string | undefined>(await operationInProgress(repo.dir)).toBe(operation)
  })

  test("a linked worktree reports only its own operation", async () => {
    const repo = createRepo()
    const linked = join(tempDir("linked"), "tree")
    repo.git("worktree", "add", "-q", "-b", "side", linked)
    startConflict(repo)
    expect(await operationInProgress(repo.dir)).toBe("merge")
    expect(await operationInProgress(linked)).toBeUndefined()
  })
})

describe("checking a merge against ignored files", () => {
  const locked: string[] = []
  afterEach(() => {
    for (const path of locked.splice(0)) chmodSync(path, 0o755)
  })

  // `main` gets `files` and `.gitignore` ignores them; the checkout goes back to the commit before.
  const incoming = (files: Record<string, string>) => {
    const repo = createRepo({ files: { ".gitignore": "*.local\ncache\n" } })
    repo.git("switch", "-q", "-c", "feature")
    repo.git("switch", "-q", "main")
    for (const [file, text] of Object.entries(files)) repo.write(file, text)
    repo.git("add", "-f", ...Object.keys(files))
    repo.git("commit", "-qm", "Incoming")
    repo.git("switch", "-q", "feature")
    return repo
  }

  test("passes when nothing ignored is in the way", async () => {
    const repo = incoming({ "new.txt": "n\n", "dir/deep.txt": "d\n" })
    repo.write("unrelated.local", "mine\n")
    expect(await checkMergeCheckout(repo.dir, "main")).toEqual({ ok: true, output: "" })
  })

  test("refuses to overwrite an ignored file", async () => {
    const repo = incoming({ "settings.local": "theirs\n", "other.txt": "o\n" })
    repo.write("settings.local", "mine\n")
    expect(await checkMergeCheckout(repo.dir, "main")).toEqual({
      ok: false,
      output: "error: Merge would overwrite ignored local files:\nsettings.local",
    })
  })

  test("refuses to replace an ignored directory with a file", async () => {
    const repo = incoming({ "build.local": "file\n" })
    repo.write("build.local/output.bin", "mine\n")
    expect(await checkMergeCheckout(repo.dir, "main")).toEqual({
      ok: false,
      output: "error: Merge would overwrite ignored local files:\nbuild.local/",
    })
  })

  test("refuses to put a directory where an ignored file is", async () => {
    const repo = incoming({ "cache/data.txt": "d\n" })
    repo.write("cache", "mine\n")
    expect(await checkMergeCheckout(repo.dir, "main")).toEqual({
      ok: false,
      output: "error: Merge would overwrite ignored local files:\ncache",
    })
  })

  test("an untracked file that isn't ignored is left for git's own check", async () => {
    const repo = incoming({ "new.txt": "n\n" })
    repo.write("new.txt", "mine\n")
    expect((await checkMergeCheckout(repo.dir, "main")).ok).toBe(true)
  })

  test("a conflicting merge is still checked", async () => {
    const repo = incoming({ "settings.local": "theirs\n", "README.md": "theirs\n" })
    repo.commit("Ours", { "README.md": "ours\n" })
    repo.write("settings.local", "mine\n")
    expect((await checkMergeCheckout(repo.dir, "main")).output).toContain("settings.local")
  })

  test("an unknown target is reported", async () => {
    const result = await checkMergeCheckout(createRepo().dir, "no-such-branch")
    expect(result.ok).toBe(false)
    expect(result.output).toMatch(/no-such-branch|not something we can merge/)
  })

  test("an unreadable folder in the way is reported", async () => {
    const repo = incoming({ "private/data.txt": "d\n" })
    mkdirSync(repo.path("private/inner"), { recursive: true })
    chmodSync(repo.path("private"), 0o000)
    locked.push(repo.path("private"))
    const result = await checkMergeCheckout(repo.dir, "main")
    expect(result.ok).toBe(false)
    expect(result.output).toStartWith("error: Couldn't inspect incoming paths:")
  })

  test("incoming file names that aren't valid UTF-8 are refused", async () => {
    const repo = createRepo()
    const blob = execFileSync("git", ["-C", repo.dir, "hash-object", "-w", "--stdin"], { input: "x\n" })
      .toString()
      .trim()
    const listing = execFileSync("git", ["-C", repo.dir, "ls-tree", "HEAD"])
    const odd = Buffer.concat([listing, Buffer.from(`100644 blob ${blob}\tbad`), Buffer.from([0xff, 0x0a])])
    const tree = execFileSync("git", ["-C", repo.dir, "mktree"], { input: odd }).toString().trim()
    const commit = openRepo(repo.dir).git("commit-tree", tree, "-p", "HEAD", "-m", "Odd name")
    expect(await checkMergeCheckout(repo.dir, commit)).toEqual({
      ok: false,
      output: "error: Couldn't safely decode incoming file names.",
    })
  })
})
