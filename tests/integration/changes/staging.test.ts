import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync } from "node:fs"
import { revert, stage, unstage } from "../../support/seams"
import { createRepo, git, openRepo, tempDir } from "../../support/git-fixture"
import { lines, statusLines as status } from "./helpers"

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

  test.each([
    ["on its own", ["dir/new.txt"]],
    ["through its folder", ["dir"]],
  ])("a rename marked with git add -N, staged %s, takes the old file out of the commit", async (_label, paths) => {
    const repo = createRepo({ files: { "old.txt": lines(12) } })
    repo.remove("old.txt").write("dir/new.txt", lines(12)).git("add", "-N", "dir/new.txt")
    expect(await stage(repo.dir, paths)).toEqual({ ok: true, output: "" })
    expect(status(repo.dir)).toEqual(["R  old.txt -> dir/new.txt"])
  })

  test("says so when the only file is gone", async () => {
    const repo = createRepo()
    expect(await stage(repo.dir, ["missing.txt"])).toEqual({
      ok: false,
      output: "error: missing.txt is no longer there, so there was nothing to stage. Nothing was staged.",
    })
  })

  test.each([3, 450])("stages the rest and names files that are gone, among %p", async (count) => {
    const repo = createRepo({ files: { "a.txt": "a\n", "old/b.txt": "b\n", "c.txt": "c\n" } })
    const paths = Array.from({ length: count }, (_, i) => `files/${i}.txt`)
    for (const path of paths) repo.write(path, "x\n")
    repo.write("a.txt", "a2\n").remove("old").remove("files/1.txt").remove("files/2.txt")
    repo.git("rm", "-q", "c.txt")
    const result = await stage(repo.dir, ["a.txt", "old/b.txt", "c.txt", ...paths])
    expect(result).toEqual({
      ok: false,
      output:
        "error: files/1.txt, files/2.txt are no longer there, so there was nothing to stage. Everything else was staged.",
    })
    const staged = status(repo.dir)
    expect(staged).toHaveLength(count - 2 + 3)
    expect(staged.every((line) => line[1] === " ")).toBe(true)
  })

  test("a deletion that is already staged isn't missing", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "b.txt": "b\n" } })
    repo.git("rm", "-q", "a.txt")
    expect(await stage(repo.dir, ["a.txt"])).toEqual({ ok: true, output: "" })
    repo.write("b.txt", "b2\n")
    expect(await stage(repo.dir, ["a.txt", "b.txt"])).toEqual({ ok: true, output: "" })
    expect(status(repo.dir)).toEqual(["D  a.txt", "M  b.txt"])
  })

  test("names files outside a sparse checkout, and says what was staged", async () => {
    const repo = createRepo({ files: { "in/a.txt": "a\n", "out/b.txt": "b\n" } })
    repo.git("sparse-checkout", "set", "in")
    repo.write("in/a.txt", "a2\n").write("out/new.txt", "n\n")
    const outside = "error: out/new.txt is outside the sparse checkout, so git didn't stage it."
    expect(await stage(repo.dir, ["out/new.txt"])).toEqual({ ok: false, output: `${outside} Nothing was staged.` })
    expect(await stage(repo.dir, ["in/a.txt", "out/new.txt", "gone.txt"])).toEqual({
      ok: false,
      output: `error: gone.txt is no longer there, so there was nothing to stage. ${outside.slice(7)} Everything else was staged.`,
    })
    expect(status(repo.dir)).toEqual(["M  in/a.txt", "?? out/new.txt"])
  })
})

describe("unstaging", () => {
  test("puts back a file whose place a folder took, and the other way round", async () => {
    const repo = createRepo({ files: { y: "y\n", "x/a.txt": "a\n" } })
    repo.remove("y").write("y/b.txt", "b\n").remove("x").write("x", "x\n")
    const before = status(repo.dir)
    const paths = ["x", "x/a.txt", "y", "y/b.txt"]
    expect(await stage(repo.dir, paths)).toEqual({ ok: true, output: "" })
    expect(status(repo.dir).every((line) => line[1] === " ")).toBe(true)
    expect(await unstage(repo.dir, paths)).toEqual({ ok: true, output: "" })
    expect(repo.git("diff", "--cached", "--name-only")).toBe("")
    expect(status(repo.dir)).toEqual(before)
  })

  test("moves staged changes back to the working copy", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.write("a.txt", "a2\n").write("new.txt", "n\n").git("add", "-A")
    expect(await unstage(repo.dir, ["a.txt", "new.txt"])).toEqual({ ok: true, output: "" })
    expect(status(repo.dir)).toEqual([" M a.txt", "?? new.txt"])
    expect(repo.read("a.txt")).toBe("a2\n")
  })

  test.each([
    ["on its own", ["dir/new name.txt"]],
    ["with every staged file", ["dir/new name.txt", "z.txt"]],
    ["through its folder", ["dir"]],
  ])("a rename unstaged %s keeps the old file in the next commit", async (_label, paths) => {
    const repo = createRepo({ files: { "old.txt": lines(12), "z.txt": "z\n" } })
    mkdirSync(repo.path("dir"))
    repo.git("mv", "old.txt", "dir/new name.txt")
    repo.write("z.txt", "z2\n").git("add", "z.txt")
    expect(status(repo.dir)[0]).toStartWith("R  ")
    expect(await unstage(repo.dir, paths)).toEqual({ ok: true, output: "" })
    expect(status(repo.dir)).toContain(" D old.txt")
    repo.git("add", "z.txt")
    repo.git("commit", "-qm", "Only z")
    expect(repo.git("show", "--name-status", "--format=", "HEAD")).toBe("M\tz.txt")
    expect(repo.read("dir/new name.txt")).toBe(lines(12))
  })

  test("unstaging a copy leaves the staged edit to its source", async () => {
    const repo = createRepo({ files: { "a.txt": lines(12) } })
    repo.git("config", "status.renames", "copies")
    repo
      .write("copy.txt", lines(12))
      .write("a.txt", `${lines(12)}more\n`)
      .git("add", "-A")
    expect(repo.git("status", "--porcelain=v2")).toContain("2 C.")
    expect(await unstage(repo.dir, ["copy.txt"])).toEqual({ ok: true, output: "" })
    expect(status(repo.dir)).toEqual(["M  a.txt", "?? copy.txt"])
  })

  test("works before the first commit", async () => {
    const directory = tempDir("unborn")
    git(directory, "init", "-q", "-b", "main")
    const repo = openRepo(directory)
    repo.write("dir/a.txt", "a\n").write("b.txt", "b\n").git("add", "-A")
    expect(await unstage(directory, ["dir", "b.txt"])).toEqual({ ok: true, output: "" })
    expect(status(directory)).toEqual(["?? b.txt", "?? dir/a.txt"])
  })

  test("before the first commit, a file edited after staging keeps its edit", async () => {
    const directory = tempDir("unborn")
    git(directory, "init", "-q", "-b", "main")
    const repo = openRepo(directory)
    repo.write("a.txt", "a\n").git("add", "a.txt")
    repo.write("a.txt", "edited\n")
    expect(await unstage(directory, ["a.txt"])).toEqual({ ok: true, output: "" })
    expect(status(directory)).toEqual(["?? a.txt"])
    expect(repo.read("a.txt")).toBe("edited\n")
  })

  test("a large folder rename doesn't hold up everything else", async () => {
    const count = 12_000
    const files = Object.fromEntries(Array.from({ length: count }, (_, i) => [`src/deep/folder/file${i}.ts`, `${i}\n`]))
    const repo = createRepo({ files })
    repo.git("mv", "src", "app")
    let last = performance.now()
    let longest = 0
    const timer = setInterval(() => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
    }, 5)
    const paths = Object.keys(files).map((path) => path.replace("src", "app"))
    expect((await unstage(repo.dir, paths)).ok).toBe(true)
    clearInterval(timer)
    expect(repo.git("diff", "--cached", "--name-only")).toBe("")
    expect(longest).toBeLessThan(500)
  }, 60_000)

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

  test("deletes a file added with git add -N instead of leaving it empty", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.write("new.txt", "draft\n").write("a.txt", "a2\n").git("add", "-N", "new.txt")
    expect(await revert(repo.dir, ["a.txt", "new.txt"], [])).toEqual({ ok: true, output: "" })
    expect(existsSync(repo.path("new.txt"))).toBe(false)
    expect(status(repo.dir)).toEqual([])
  })

  test("discarding a rename that isn't staged brings the old file back", async () => {
    const repo = createRepo({ files: { "old.txt": lines(12) } })
    repo.remove("old.txt").write("new.txt", lines(12)).git("add", "-N", "new.txt")
    expect(repo.git("status", "--porcelain=v2")).toContain("2 .R")
    expect(await revert(repo.dir, ["new.txt"], [])).toEqual({ ok: true, output: "" })
    expect(repo.read("old.txt")).toBe(lines(12))
    expect(status(repo.dir)).toEqual([])
  })

  test("says when a nested repository is left in place", async () => {
    const repo = createRepo()
    repo.write("new.txt", "n\n").write("vendor/tool/a.txt", "a\n")
    git(repo.path("vendor/tool"), "init", "-q")
    openRepo(repo.path("vendor/tool")).commit("Tool")
    expect(status(repo.dir)).toEqual(["?? new.txt", "?? vendor/tool/"])
    const result = await revert(repo.dir, [], ["new.txt", "vendor/tool/"])
    expect(result.ok).toBe(false)
    expect(result.output).toContain("vendor/tool/ is still in place. Everything else was discarded.")
    expect(existsSync(repo.path("new.txt"))).toBe(false)
    expect(existsSync(repo.path("vendor/tool/a.txt"))).toBe(true)
  })

  test("says when a submodule keeps its changes", async () => {
    const library = createRepo({ files: { "lib.txt": "one\n" } })
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.git("submodule", "add", "-q", library.dir, "vendor")
    repo.commit("Add library")
    repo.write("vendor/lib.txt", "edited\n").write("a.txt", "a2\n")
    const kept = "error: Git can't discard changes inside a submodule, so vendor is still changed."
    expect(await revert(repo.dir, ["vendor"], [])).toEqual({ ok: false, output: kept })
    const both = await revert(repo.dir, ["a.txt", "vendor"], [])
    expect(both).toEqual({ ok: false, output: `${kept} Everything else was discarded.` })
    expect(status(repo.dir)).toEqual([" M vendor"])
    expect(repo.read("vendor/lib.txt")).toBe("edited\n")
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
