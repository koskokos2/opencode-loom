import { beforeAll, describe, expect, test } from "bun:test"
import { existsSync, lstatSync, readdirSync } from "node:fs"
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
const merge = (directory: string) =>
  host.rpc.gitMergeBase({
    directory,
    runID: "run",
    branch: "main",
    base: "main",
    stash: true,
  }) as Promise<GitResult>
const discard = (directory: string) => host.rpc.gitDiscardAll({ directory }) as Promise<GitResult>
const restore = (directory: string, sha: string) =>
  host.rpc.gitRestoreBackup({ directory, sha, separate: false }) as Promise<GitResult>
const stashes = (repo: Repo) => repo.git("stash", "list").split("\n").filter(Boolean)

/** A checkout one commit behind its fetched remote, with a second branch `other`. */
function behind(files: Record<string, string>) {
  const { upstream, local } = createRemotePair(files)
  upstream.commit("Remote change", { "remote.txt": "remote\n" })
  upstream.git("push", "-q")
  local.git("fetch", "-q")
  local.git("branch", "other")
  return local
}
const ignoresCase = () => {
  const repo = createRepo()
  return existsSync(repo.path("readme.MD"))
}

describe("edits hidden with --assume-unchanged", () => {
  const hidden = () => {
    const local = behind({ "a.txt": "a\n", "local.env": "base\n", "same.env": "same\n" })
    local.git("update-index", "--assume-unchanged", "local.env", "same.env")
    return local.write("local.env", "secret\n").write("a.txt", "edited\n")
  }
  const flows: [string, (directory: string) => Promise<GitResult>][] = [
    ["pull", pull],
    ["merge", merge],
    ["switch", (directory) => switchTo(directory, "other")],
  ]
  for (const [name, flow] of flows)
    test(`stop a stashed ${name}, which names the file and changes nothing`, async () => {
      const local = hidden()
      const head = local.head()
      const result = await flow(local.dir)
      expect(result.ok).toBe(false)
      expect(result.output).toContain("local.env is edited but marked --assume-unchanged")
      expect(result.output).not.toContain("same.env")
      expect([local.read("local.env"), local.read("a.txt"), local.head()]).toEqual(["secret\n", "edited\n", head])
      expect(stashes(local)).toEqual([])
      expect(local.git("ls-files", "-v", "local.env")).toBe("h local.env")
    })

  test("don't stop a pull while the file is unedited", async () => {
    const local = hidden().write("local.env", "base\n")
    expect(await pull(local.dir)).toMatchObject({ ok: true })
    expect(local.read("a.txt")).toBe("edited\n")
  })

  test("survive a discard of the folder", async () => {
    const local = hidden()
    expect(await discard(local.dir)).toMatchObject({ ok: true })
    expect([local.read("local.env"), local.read("a.txt")]).toEqual(["secret\n", "a\n"])
  })
})

describe.if(ignoresCase())("a staged rename that only changes case", () => {
  const renamed = (repo = createRepo({ files: { "Name.txt": "one\n", "a.txt": "a\n" } })) => {
    repo.git("mv", "Name.txt", "name.txt")
    return repo.write("name.txt", "two\n").write("a.txt", "edited\n").write("new.txt", "new\n")
  }

  test("is discarded into one backup that can be restored", async () => {
    const repo = renamed()
    const result = await discard(repo.dir)
    expect(result).toMatchObject({ ok: true })
    expect(result.remaining).toBeUndefined()
    expect(statusLines(repo.dir)).toEqual([])
    expect(repo.read("Name.txt")).toBe("one\n")
    expect(stashes(repo)).toHaveLength(1)
    expect((await restore(repo.dir, result.stashBackup!)).ok).toBe(true)
    expect([repo.read("name.txt"), repo.read("a.txt"), repo.read("new.txt")]).toEqual(["two\n", "edited\n", "new\n"])
  })

  test("beside a hidden edit is refused without touching either", async () => {
    const repo = renamed(createRepo({ files: { "Name.txt": "one\n", "a.txt": "a\n", "local.env": "base\n" } }))
    repo.git("update-index", "--assume-unchanged", "local.env")
    repo.write("local.env", "secret\n")
    const before = statusLines(repo.dir)
    const result = await discard(repo.dir)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("local.env")
    expect(repo.read("local.env")).toBe("secret\n")
    expect(statusLines(repo.dir)).toEqual(before)
    expect(stashes(repo)).toEqual([])
  })

  test("is refused with a reason beside a nested repository, leaving the index as it was", async () => {
    const repo = renamed()
    git(repo.dir, "init", "-q", repo.path("tool"))
    repo.write("tool/file.txt", "inside\n")
    const before = statusLines(repo.dir)
    for (const run of [discard, pull]) {
      const result = await run(repo.dir)
      expect(result.ok).toBe(false)
      expect(result.output).toContain("only the case of the name changed")
      expect(statusLines(repo.dir)).toEqual(before)
    }
    expect(stashes(repo)).toEqual([])
  })
})

describe("an uncommitted ignore rule", () => {
  const ignoring = (repo: Repo, count = 1) => {
    repo.write(".gitignore", "logs/\n").write("a.txt", "edited\n")
    for (let i = 0; i < count; i++) repo.write(`logs/${i}.log`, `${i}\n`)
    return repo
  }

  test("doesn't stop a stashed pull, and its files stay ignored and in place", async () => {
    const local = ignoring(behind({ "a.txt": "a\n" }), 5)
    expect(await pull(local.dir)).toMatchObject({ ok: true })
    expect(local.read("remote.txt")).toBe("remote\n")
    expect(statusLines(local.dir)).toEqual([" M a.txt", "?? .gitignore"])
    expect(readdirSync(local.path("logs"))).toHaveLength(5)
  })

  test("can be discarded and restored in place", async () => {
    const repo = ignoring(createRepo({ files: { "a.txt": "a\n" } }), 30)
    const result = await discard(repo.dir)
    expect(result).toMatchObject({ ok: true })
    expect(result.remaining).toBeUndefined()
    expect(result.output).toContain("and 27 more")
    expect(result.output.length).toBeLessThan(500)
    expect(repo.read("logs/7.log")).toBe("7\n")
    expect((await restore(repo.dir, result.stashBackup!)).ok).toBe(true)
    expect(statusLines(repo.dir)).toEqual([" M a.txt", "?? .gitignore"])
  })

  test("a file created after the discard still stops the restore", async () => {
    const repo = ignoring(createRepo({ files: { "a.txt": "a\n" } }))
    const { stashBackup = "" } = await discard(repo.dir)
    repo.write("later.txt", "later\n")
    expect((await restore(repo.dir, stashBackup)).ok).toBe(false)
    expect(repo.read("later.txt")).toBe("later\n")
  })
})

test("a stash git can't complete names a few files, not all of them", async () => {
  const local = behind({ "a.txt": "a\n" })
  const inner = createRepo()
  for (let i = 0; i < 6; i++)
    local.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", inner.dir, `m${i}`)
  local.commit("Add submodules")
  local.write("a.txt", "edited\n")
  for (let i = 0; i < 6; i++) local.write(`m${i}/README.md`, "edited\n")
  const result = await pull(local.dir)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("m0, m1, m2 and 3 more")
  expect(local.read("a.txt")).toBe("edited\n")
})

describe("conflicts left by a stash that didn't reapply", () => {
  const conflicted = () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "pkg/b.txt": "b\n" } })
    repo.write("a.txt", "mine\n").git("stash")
    repo.commit("Theirs", { "a.txt": "theirs\n" })
    expect(() => repo.git("stash", "apply")).toThrow()
    repo.git("stash", "drop", "-q")
    return repo.write("pkg/b.txt", "edited\n")
  }

  test("are discarded with everything else into a backup", async () => {
    const repo = conflicted()
    const marked = repo.read("a.txt")
    expect(marked).toContain("<<<<<<<")
    const result = await discard(repo.dir)
    expect(result).toMatchObject({ ok: true })
    expect(statusLines(repo.dir)).toEqual([])
    expect(repo.git("show", `${result.stashBackup}:a.txt`)).toBe(marked.trim())
  })

  test("stop a discard of another folder and a stashed pull, which name the file", async () => {
    const repo = conflicted()
    const before = statusLines(repo.dir)
    for (const result of [await discard(repo.path("pkg")), await pull(repo.dir)]) {
      expect(result.ok).toBe(false)
      expect(result.output).toContain("a.txt")
      expect(result.output).toMatch(/Resolve the conflicts/)
    }
    expect(statusLines(repo.dir)).toEqual(before)
    expect(repo.read("pkg/b.txt")).toBe("edited\n")
  })

  test("come back when the stash fails", async () => {
    const repo = conflicted()
    const stages = repo.git("ls-files", "--unmerged")
    repo.write(".git/refs/stash.lock", "")
    expect((await discard(repo.dir)).ok).toBe(false)
    expect(repo.git("ls-files", "--unmerged")).toBe(stages)
    expect(lstatSync(repo.path("a.txt")).isFile()).toBe(true)
  })
})
