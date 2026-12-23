import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { fileDiff, listChanges, revert, stage } from "../../support/seams"
import { createRepo } from "../../support/git-fixture"
import { byPath, startConflict, statusLines as status } from "./helpers"

describe("restoring a deleted file whose place was taken", () => {
  test("a folder of the same name keeps its untracked files", async () => {
    const repo = createRepo({ files: { config: "tracked\n" } })
    repo.remove("config").write("config/mine.txt", "mine\n").write("config/deep/more.txt", "more\n")
    const result = await revert(repo.dir, ["config"], [])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("config/mine.txt")
    expect(result.output).toContain("config/deep/more.txt")
    expect(repo.read("config/mine.txt")).toBe("mine\n")
  })

  test("a file where its folder was is kept", async () => {
    const repo = createRepo({ files: { "dir/deep/a.txt": "a\n", "b.txt": "b\n" } })
    repo.remove("dir").write("dir", "mine\n").write("b.txt", "edited\n")
    const result = await revert(repo.dir, ["dir/deep/a.txt", "b.txt"], [])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("Nothing was discarded. dir took the place")
    expect([repo.read("dir"), repo.read("b.txt")]).toEqual(["mine\n", "edited\n"])
  })

  test("a file where a moved file's folder was is kept", async () => {
    const repo = createRepo({ files: { "config/base": "one\ntwo\nthree\n" } })
    repo.git("mv", "config/base", "base")
    repo.git("reset", "-q")
    repo.git("add", "-N", "base")
    repo.remove("config").write("config", "mine\n")
    const result = await revert(repo.dir, ["base"], [])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("Nothing was discarded. config took the place")
    expect([repo.read("config"), repo.read("base")]).toEqual(["mine\n", "one\ntwo\nthree\n"])
  })

  test("goes ahead when the files in the way are discarded too", async () => {
    const repo = createRepo({ files: { config: "tracked\n", "dir/a.txt": "a\n" } })
    repo.remove("config").write("config/mine.txt", "mine\n").remove("dir").write("dir", "mine\n")
    expect(await revert(repo.dir, ["config", "dir/a.txt"], ["config/mine.txt", "dir"])).toEqual({
      ok: true,
      output: "",
    })
    expect(status(repo.dir)).toEqual([])
    expect([repo.read("config"), repo.read("dir/a.txt")]).toEqual(["tracked\n", "a\n"])
  })
})

test("a conflicted file is named instead of reported as git's unmerged path", async () => {
  const repo = createRepo({ files: { "README.md": "base\n", "b.txt": "b\n" } })
  startConflict(repo)
  repo.write("b.txt", "edited\n")
  const result = await revert(repo.dir, ["README.md", "b.txt"], [])
  expect(result.ok).toBe(false)
  expect(result.output).toContain("can't discard a file with conflicts, so README.md is still changed")
  expect(result.output).toContain("Everything else was discarded.")
  expect(repo.read("b.txt")).toBe("b\n")
  expect(repo.read("README.md")).toContain("<<<<<<<")
})

describe("a file deleted from the index but still there", () => {
  const recreated = () => {
    const repo = createRepo({ files: { "a.txt": "one\n", "z.txt": "z\n" } })
    repo.git("rm", "-q", "--cached", "a.txt")
    return repo.write("a.txt", "two\nthree\n")
  }

  test("is one changed file with both sides", async () => {
    const { files, total } = await listChanges(recreated().dir)
    expect(total).toBe(1)
    expect(files).toHaveLength(1)
    expect(byPath(files)["a.txt"]).toMatchObject({ staged: "D", unstaged: "?", stagedDeleted: 1, unstagedAdded: 2 })
  })

  test("can be staged again", async () => {
    const repo = recreated()
    expect((await stage(repo.dir, ["a.txt"])).ok).toBe(true)
    expect(status(repo.dir)).toEqual(["M  a.txt"])
  })
})

describe("submodules", () => {
  const withSubmodule = () => {
    const inner = createRepo({ files: { "file.txt": "inner\n" } })
    const repo = createRepo()
    repo.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", inner.dir, "lib")
    repo.commit("Add submodule")
    return repo
  }

  test("one with only untracked files is reported as still changed", async () => {
    const repo = withSubmodule().write("lib/new.txt", "new\n")
    const result = await revert(repo.dir, ["lib"], [])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("lib is still changed")
    expect(repo.read("lib/new.txt")).toBe("new\n")
  })

  test("edits inside one survive with submodule.recurse", async () => {
    const repo = withSubmodule().write("lib/file.txt", "edited\n")
    repo.git("config", "submodule.recurse", "true")
    expect((await revert(repo.dir, ["lib"], [])).ok).toBe(false)
    expect(repo.read("lib/file.txt")).toBe("edited\n")
  })
})

test("staging one file has the same time limit as staging many", async () => {
  const repo = createRepo()
  repo.git("config", "filter.slow.clean", "sleep 3; cat")
  repo.write(".gitattributes", "*.bin filter=slow\n").write("a.bin", "a\n")
  const result = await stage(repo.dir, ["a.bin"], 500)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("timed out")
  expect(existsSync(repo.path("a.bin"))).toBe(true)
})

test("a name with brackets shows only its own diff", async () => {
  const repo = createRepo({ files: { "[id].ts": "a\n", "i.ts": "i\n" } })
  repo.write("[id].ts", "b\n").write("i.ts", "other\n")
  const { patch } = await fileDiff({ directory: repo.dir, path: "[id].ts", mode: "unstaged", untracked: false })
  expect(patch).toContain("+b")
  expect(patch).not.toContain("+other")
})
