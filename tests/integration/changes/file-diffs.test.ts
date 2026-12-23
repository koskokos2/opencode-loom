import { describe, expect, test } from "bun:test"
import { fileDiff, parsePatch, type DiffMode } from "../../support/seams"
import { createRepo, tempDir, type Repo } from "../../support/git-fixture"
import { binaryBytes, fakeLfs, lfsPointer, lines, startConflict } from "./helpers"

const diff = (repo: Repo, path: string, mode: DiffMode, extra: Partial<Parameters<typeof fileDiff>[0]> = {}) =>
  fileDiff({ directory: repo.dir, path, mode, untracked: false, ...extra })

const added = (patch: string) => patch.split("\n").filter((line) => /^\+[^+]/.test(line))
const removed = (patch: string) => patch.split("\n").filter((line) => /^-[^-]/.test(line))

describe("text diffs", () => {
  test("an unstaged diff carries the whole file as context", async () => {
    const repo = createRepo({ files: { "notes.txt": lines(200) } })
    repo.write("notes.txt", lines(200).replace("line 100\n", "line one hundred\n"))
    const result = await diff(repo, "notes.txt", "unstaged")
    expect(result).toMatchObject({ binary: false, tooLarge: false })
    expect(result.patch).toContain("\n line 1\n")
    expect(result.patch).toContain("\n line 200\n")
    expect(added(result.patch)).toEqual(["+line one hundred"])
    expect(removed(result.patch)).toEqual(["-line 100"])
  })

  test("staged, unstaged and all modes compare the index, the working copy and HEAD", async () => {
    const repo = createRepo({ files: { "a.txt": "base\n" } })
    repo.write("a.txt", "staged\n").git("add", "a.txt")
    repo.write("a.txt", "working\n")
    const staged = await diff(repo, "a.txt", "staged")
    expect(removed(staged.patch)).toEqual(["-base"])
    expect(added(staged.patch)).toEqual(["+staged"])
    const unstaged = await diff(repo, "a.txt", "unstaged")
    expect(removed(unstaged.patch)).toEqual(["-staged"])
    expect(added(unstaged.patch)).toEqual(["+working"])
    const all = await diff(repo, "a.txt", "all")
    expect(removed(all.patch)).toEqual(["-base"])
    expect(added(all.patch)).toEqual(["+working"])
  })

  test("a file moved and then mostly rewritten is compared with its old version", async () => {
    const repo = createRepo({ files: { "old.txt": lines(20) } })
    repo.git("mv", "old.txt", "new.txt")
    repo.write("new.txt", "line 1\n" + Array.from({ length: 30 }, (_, i) => `other ${i}\n`).join(""))
    const { patch } = await diff(repo, "new.txt", "all", { oldPath: "old.txt" })
    expect(patch.match(/^diff --git/gm)).toHaveLength(1)
    expect(patch).toContain("rename from old.txt")
    expect(parsePatch(patch)[0]).toMatchObject({ kind: "context", text: "line 1" })
  })

  test("a copy never brings in the changes of the file it came from", async () => {
    const repo = createRepo({ files: { "source.txt": lines(20) } })
    repo.write("copy.txt", lines(20)).write("source.txt", lines(20).replace("line 3\n", "changed\n"))
    repo.git("add", "-A")
    const { patch } = await diff(repo, "copy.txt", "staged", { oldPath: "source.txt" })
    expect(patch.match(/^diff --git/gm)).toHaveLength(1)
    expect(removed(patch)).toEqual([])
    expect(added(patch)).toHaveLength(20)
  })

  test("before the first commit, all changes are compared with nothing", async () => {
    const repo = createRepo({ files: { "a.txt": "one\n" } })
    repo.git("update-ref", "-d", "HEAD")
    repo.write("a.txt", "one\ntwo\n")
    expect(added((await diff(repo, "a.txt", "all")).patch)).toEqual(["+one", "+two"])
  })

  test.each(["unstaged", "staged", "all"] as const)("a conflicted file shows its markers in %s", async (mode) => {
    const repo = createRepo({ files: { "a.txt": "one\nbase\n" } })
    startConflict(repo, "a.txt")
    const { patch } = await diff(repo, "a.txt", mode)
    expect(parsePatch(patch).map((line) => `${line.kind} ${line.text}`)).toEqual([
      "add <<<<<<< HEAD",
      "context main",
      "add =======",
      "add topic",
      "add >>>>>>> topic",
    ])
  })

  test("a file only one side of a conflict deleted shows what's left of it, if that differs from HEAD", async () => {
    const repo = createRepo({ files: { "ours.txt": "base\n", "theirs.txt": "base\n" } })
    repo.git("switch", "-q", "-c", "topic")
    repo.remove("ours.txt").commit("Topic", { "theirs.txt": "topic\n" })
    repo.git("switch", "-q", "main")
    repo.remove("theirs.txt").commit("Main", { "ours.txt": "main\n" })
    expect(() => repo.git("merge", "-q", "topic")).toThrow()
    for (const mode of ["unstaged", "staged", "all"] as const) {
      expect(added((await diff(repo, "theirs.txt", mode)).patch)).toEqual(["+topic"])
      const kept = await diff(repo, "ours.txt", mode)
      expect(kept).toMatchObject({ binary: false, tooLarge: false })
      expect(parsePatch(kept.patch)).toEqual([])
    }
  })

  test("a file with no changes in the mode has an empty patch", async () => {
    const repo = createRepo({ files: { "a.txt": "base\n" } })
    repo.write("a.txt", "working\n")
    expect(await diff(repo, "a.txt", "staged")).toEqual({ patch: "", binary: false, tooLarge: false })
  })

  test("an untracked file is compared with nothing", async () => {
    const repo = createRepo()
    repo.write("fresh.txt", "one\ntwo\n")
    const result = await diff(repo, "fresh.txt", "unstaged", { untracked: true })
    expect(result.patch).toContain("new file mode")
    expect(added(result.patch)).toEqual(["+one", "+two"])
  })

  test("staged new and deleted files diff against nothing", async () => {
    const repo = createRepo({ files: { "old.txt": "bye\n" } })
    repo.write("new.txt", "hi\n").git("add", "new.txt")
    repo.git("rm", "-q", "old.txt")
    expect((await diff(repo, "new.txt", "staged")).patch).toContain("new file mode")
    const deleted = (await diff(repo, "old.txt", "staged")).patch
    expect(deleted).toContain("deleted file mode")
    expect(removed(deleted)).toEqual(["-bye"])
  })

  test("ignoring whitespace hides whitespace-only edits", async () => {
    const repo = createRepo({ files: { "code.ts": "if (a) {\n  call()\n}\n" } })
    repo.write("code.ts", "if (a) {\n      call()\n}\n")
    expect((await diff(repo, "code.ts", "unstaged")).patch).not.toBe("")
    expect((await diff(repo, "code.ts", "unstaged", { ignoreWhitespace: true })).patch).toBe("")
  })

  test("ignoring whitespace doesn't apply to untracked files", async () => {
    const repo = createRepo()
    repo.write("fresh.txt", "  spaced\n")
    const result = await diff(repo, "fresh.txt", "unstaged", { untracked: true, ignoreWhitespace: true })
    expect(added(result.patch)).toEqual(["+  spaced"])
  })

  test("a staged rename shows as a rename from the old path", async () => {
    const repo = createRepo({ files: { "before.txt": lines(30) } })
    repo.git("mv", "before.txt", "after.txt")
    repo.write("after.txt", lines(30) + "tail\n").git("add", "after.txt")
    const result = await diff(repo, "after.txt", "staged", { oldPath: "before.txt" })
    expect(result.patch).toContain("rename from before.txt")
    expect(result.patch).toContain("rename to after.txt")
    expect(added(result.patch)).toEqual(["+tail"])
  })

  test("an unstaged diff of a renamed file only looks at its new path", async () => {
    const repo = createRepo({ files: { "before.txt": lines(3) } })
    repo.git("mv", "before.txt", "after.txt")
    repo.write("after.txt", lines(3) + "more\n")
    const result = await diff(repo, "after.txt", "unstaged", { oldPath: "before.txt" })
    expect(result.patch).not.toContain("rename")
    expect(added(result.patch)).toEqual(["+more"])
  })

  test("a range compares two commits and follows renames", async () => {
    const repo = createRepo({ files: { "src/a.txt": lines(30) } })
    const from = repo.head()
    repo.git("mv", "src/a.txt", "src/b.txt")
    const to = repo.commit("Rename", { "src/b.txt": lines(30) + "added\n" })
    const result = await diff(repo, "src/b.txt", "range", { oldPath: "src/a.txt", from, to })
    expect(result.patch).toContain("rename from src/a.txt")
    expect(added(result.patch)).toEqual(["+added"])
    const parent = await diff(repo, "src/b.txt", "range", { oldPath: "src/a.txt", from: `${to.slice(0, 7)}^`, to })
    expect(parent.patch).toBe(result.patch)
  })

  test("paths are read from the repository's top level, as the listing gives them, even from a folder inside it", async () => {
    const repo = createRepo({ files: { "pkg/a.txt": "a\n" } })
    repo.write("pkg/a.txt", "b\n")
    const result = await fileDiff({
      directory: repo.path("pkg"),
      path: "pkg/a.txt",
      mode: "unstaged",
      untracked: false,
    })
    expect(added(result.patch)).toEqual(["+b"])
  })
})

describe("refused input", () => {
  const repo = createRepo()
  test.each(["", "/etc/passwd", "../outside.txt", "a/../../b"])("the path %p is refused", async (path) => {
    await expect(diff(repo, path, "unstaged")).rejects.toThrow("Invalid path")
  })

  test("an unsafe old path is refused", async () => {
    await expect(diff(repo, "a.txt", "staged", { oldPath: "../a.txt" })).rejects.toThrow("Invalid path")
  })

  test.each([
    [undefined, "abcdef1"],
    ["abcdef1", undefined],
    ["HEAD", "abcdef1"],
    ["abcdef1", "--output=x"],
    ["abc", "abcdef1"],
  ])("a range from %p to %p is refused", async (from, to) => {
    await expect(diff(repo, "README.md", "range", { from, to })).rejects.toThrow("Invalid revision")
  })

  test("a git failure is reported as an error", async () => {
    await expect(
      fileDiff({ directory: tempDir("plain"), path: "a", mode: "staged", untracked: false }),
    ).rejects.toThrow()
  })

  test("an unknown commit in a range is reported as an error", async () => {
    await expect(diff(repo, "README.md", "range", { from: "1234567", to: repo.head() })).rejects.toThrow()
  })
})

describe("binary diffs", () => {
  test("a modified binary file reports both sizes instead of a patch", async () => {
    const repo = createRepo()
    repo.write("data.bin", binaryBytes(100)).commit("Add")
    repo.write("data.bin", binaryBytes(150, 3))
    expect(await diff(repo, "data.bin", "unstaged")).toEqual({
      patch: "",
      binary: true,
      tooLarge: false,
      oldSize: 100,
      newSize: 150,
    })
    expect(await diff(repo, "data.bin", "all")).toMatchObject({ oldSize: 100, newSize: 150 })
  })

  test("a new binary file has no old size and a deleted one has no new size", async () => {
    const repo = createRepo()
    repo.write("gone.bin", binaryBytes(40)).commit("Add")
    repo.write("new.bin", binaryBytes(60)).git("add", "new.bin")
    repo.git("rm", "-q", "gone.bin")
    expect(await diff(repo, "new.bin", "staged")).toEqual({ patch: "", binary: true, tooLarge: false, newSize: 60 })
    expect(await diff(repo, "gone.bin", "staged")).toEqual({ patch: "", binary: true, tooLarge: false, oldSize: 40 })
  })

  test("an untracked binary file reports only its own size", async () => {
    const repo = createRepo()
    repo.write("fresh.bin", binaryBytes(70))
    expect(await diff(repo, "fresh.bin", "unstaged", { untracked: true })).toEqual({
      patch: "",
      binary: true,
      tooLarge: false,
      newSize: 70,
    })
  })

  test("a binary change between commits reports each commit's size", async () => {
    const repo = createRepo()
    const from = repo.commit("Add", { "data.bin": "" })
    repo.write("data.bin", binaryBytes(90))
    const to = repo.commit("Fill")
    expect(await diff(repo, "data.bin", "range", { from, to })).toMatchObject({ binary: true, oldSize: 0, newSize: 90 })
  })

  test("a conflicted binary file reads our side while the index entry is unmerged", async () => {
    const repo = createRepo()
    repo.write("data.bin", binaryBytes(10)).commit("Add")
    repo.git("switch", "-q", "-c", "topic")
    repo.write("data.bin", binaryBytes(20, 2)).commit("Topic")
    repo.git("switch", "-q", "main")
    repo.write("data.bin", binaryBytes(30, 3)).commit("Main")
    expect(() => repo.git("merge", "-q", "topic")).toThrow()
    expect(await diff(repo, "data.bin", "unstaged")).toMatchObject({ binary: true, oldSize: 30, newSize: 30 })
  })

  test("a binary file deleted from the working copy has no new side against HEAD", async () => {
    const repo = createRepo()
    repo.write("data.bin", binaryBytes(10)).commit("Add")
    repo.remove("data.bin")
    repo.git("rm", "-q", "--cached", "data.bin")
    expect(await diff(repo, "data.bin", "all")).toEqual({ patch: "", binary: true, tooLarge: false, oldSize: 10 })
  })
})

describe("Git LFS diffs", () => {
  test("a pointer change reads as a binary change between the real sizes", async () => {
    const repo = createRepo()
    repo.write("art.psd", lfsPointer("first version").text).commit("Add")
    repo.write("art.psd", lfsPointer("the second version").text)
    expect(await diff(repo, "art.psd", "unstaged")).toEqual({
      patch: "",
      binary: true,
      tooLarge: false,
      lfs: true,
      oldSize: 13,
      newSize: 18,
    })
  })

  test("a new pointer reports only the new size", async () => {
    const repo = createRepo()
    repo.write("art.psd", lfsPointer("content").text)
    expect(await diff(repo, "art.psd", "unstaged", { untracked: true })).toEqual({
      patch: "",
      binary: true,
      tooLarge: false,
      lfs: true,
      newSize: 7,
    })
  })

  test("a text file that quotes a pointer keeps its diff", async () => {
    const repo = createRepo({ files: { "doc.md": "# Pointers\n" } })
    repo.write("doc.md", "# Pointers\n" + lfsPointer("x").text)
    const result = await diff(repo, "doc.md", "unstaged")
    expect(result.lfs).toBeUndefined()
    expect(result.patch).toContain("+version https://git-lfs.github.com/spec/v1")
  })

  test("moving a binary file into LFS is reported as a move in", async () => {
    const repo = createRepo()
    const content = binaryBytes(2000)
    repo.write("art.psd", content).commit("Add")
    fakeLfs(repo, "*.psd")
    repo.write("art.psd", lfsPointer(content).text)
    expect(await diff(repo, "art.psd", "unstaged")).toEqual({
      patch: "",
      binary: true,
      tooLarge: false,
      lfs: true,
      lfsMove: "in",
      oldSize: 2000,
      newSize: 2000,
    })
  })

  test("moving a file out of LFS is reported as a move out", async () => {
    const repo = createRepo()
    const content = binaryBytes(3000)
    repo.write("art.psd", lfsPointer(content).text).commit("Add")
    repo.write("art.psd", content)
    expect(await diff(repo, "art.psd", "unstaged")).toMatchObject({ lfs: true, lfsMove: "out", oldSize: 3000 })
  })
})

describe("large diffs", () => {
  test("a huge file with a small edit falls back to compact context", async () => {
    const big = lines(150_000, "a fairly long line of text")
    const repo = createRepo({ files: { "big.txt": big } })
    repo.write("big.txt", big.replace("text 75000\n", "edited\n"))
    const result = await diff(repo, "big.txt", "unstaged")
    expect(result.tooLarge).toBe(false)
    expect(added(result.patch)).toEqual(["+a fairly long line of edited"])
    expect(result.patch.length).toBeLessThan(10_000)
  })

  test("a patch over the size limit is reported as too large", async () => {
    const repo = createRepo()
    repo.write("huge.txt", lines(250_000, "line of text"))
    expect(await diff(repo, "huge.txt", "unstaged", { untracked: true })).toEqual({
      patch: "",
      binary: false,
      tooLarge: true,
    })
  })

  test("output beyond git's buffer is reported as too large", async () => {
    const repo = createRepo()
    repo.write("huge.txt", lines(450_000, "line of text"))
    expect(await diff(repo, "huge.txt", "unstaged", { untracked: true })).toEqual({
      patch: "",
      binary: false,
      tooLarge: true,
    })
  })
})
