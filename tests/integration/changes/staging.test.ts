import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { revert, stage, unstage } from "../../support/seams"
import { createRepo, git, openRepo, tempDir } from "../../support/git-fixture"
import { statusLines as status } from "./helpers"

describe("staging", () => {
  test("stages edits, deletions and new files", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "b.txt": "b\n" } })
    repo.write("a.txt", "a2\n").remove("b.txt").write("c.txt", "c\n")
    expect(await stage(repo.dir, ["a.txt", "b.txt", "c.txt"])).toEqual({ ok: true, output: "" })
    expect(status(repo.dir).sort()).toEqual(["A  c.txt", "D  b.txt", "M  a.txt"])
  })

  test("stages only the paths given, and folders as a whole", async () => {
    const repo = createRepo()
    repo.write("dir/one.txt", "1\n").write("dir/two.txt", "2\n").write("other.txt", "o\n")
    await stage(repo.dir, ["dir"])
    expect(status(repo.dir)).toEqual(["A  dir/one.txt", "A  dir/two.txt", "?? other.txt"])
  })

  test("stages more paths than fit in one git call", async () => {
    const repo = createRepo()
    const paths = Array.from({ length: 450 }, (_, i) => `files/${i}.txt`)
    for (const path of paths) repo.write(path, "x\n")
    expect((await stage(repo.dir, paths)).ok).toBe(true)
    expect(repo.git("diff", "--cached", "--name-only").split("\n")).toHaveLength(450)
  })

  test("an empty list does nothing", async () => {
    expect(await stage(tempDir("plain"), [])).toEqual({ ok: true, output: "" })
    expect(await unstage(tempDir("plain"), [])).toEqual({ ok: true, output: "" })
  })

  test.each([[["/abs.txt"]], [["../up.txt"]], [[""]], [["ok.txt", "dir/../../x"]]])(
    "refuses unsafe paths %p",
    async (paths) => {
      const repo = createRepo()
      repo.write("ok.txt", "x\n")
      expect(await stage(repo.dir, paths)).toEqual({ ok: false, output: "Invalid path" })
      expect(await unstage(repo.dir, paths)).toEqual({ ok: false, output: "Invalid path" })
      expect(await revert(repo.dir, paths, [])).toEqual({ ok: false, output: "Invalid path" })
      expect(await revert(repo.dir, [], paths)).toEqual({ ok: false, output: "Invalid path" })
      expect(status(repo.dir)).toEqual(["?? ok.txt"])
    },
  )

  test("reports git's error for a path it doesn't know", async () => {
    const repo = createRepo()
    const result = await stage(repo.dir, ["missing.txt"])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("missing.txt")
  })
})

describe("unstaging", () => {
  test("moves staged changes back to the working copy", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.write("a.txt", "a2\n").write("new.txt", "n\n").git("add", "-A")
    expect(await unstage(repo.dir, ["a.txt", "new.txt"])).toEqual({ ok: true, output: "" })
    expect(status(repo.dir)).toEqual([" M a.txt", "?? new.txt"])
    expect(repo.read("a.txt")).toBe("a2\n")
  })

  test("works before the first commit", async () => {
    const directory = tempDir("unborn")
    git(directory, "init", "-q", "-b", "main")
    const repo = openRepo(directory)
    repo.write("dir/a.txt", "a\n").write("b.txt", "b\n").git("add", "-A")
    expect(await unstage(directory, ["dir", "b.txt"])).toEqual({ ok: true, output: "" })
    expect(status(directory)).toEqual(["?? b.txt", "?? dir/a.txt"])
  })

  test("reports git's error for a path it doesn't know", async () => {
    const repo = createRepo()
    const result = await unstage(repo.dir, ["missing.txt"])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("missing.txt")
  })
})

describe("reverting", () => {
  test("puts tracked files back to their staged version and deletes untracked ones", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "b.txt": "b\n" } })
    repo.write("a.txt", "staged\n").git("add", "a.txt")
    repo.write("a.txt", "working\n").remove("b.txt").write("new.txt", "n\n").write("keep.txt", "k\n")
    expect(await revert(repo.dir, ["a.txt", "b.txt"], ["new.txt"])).toEqual({ ok: true, output: "" })
    expect(repo.read("a.txt")).toBe("staged\n")
    expect(repo.read("b.txt")).toBe("b\n")
    expect(existsSync(repo.path("new.txt"))).toBe(false)
    expect(status(repo.dir)).toEqual(["M  a.txt", "?? keep.txt"])
  })

  test("nothing to revert succeeds", async () => {
    expect(await revert(createRepo().dir, [], [])).toEqual({ ok: true, output: "" })
  })

  test("stops before deleting untracked files when restoring tracked ones fails", async () => {
    const repo = createRepo()
    repo.write("new.txt", "n\n")
    const result = await revert(repo.dir, ["missing.txt"], ["new.txt"])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("missing.txt")
    expect(existsSync(repo.path("new.txt"))).toBe(true)
  })

  test("leaves ignored files alone", async () => {
    const repo = createRepo({ files: { ".gitignore": "*.log\n" } })
    repo.write("debug.log", "x\n")
    expect((await revert(repo.dir, [], ["debug.log"])).ok).toBe(true)
    expect(existsSync(repo.path("debug.log"))).toBe(true)
  })
})
