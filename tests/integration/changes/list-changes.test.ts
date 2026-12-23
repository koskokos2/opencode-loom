import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { utimesSync, writeFileSync } from "node:fs"
import { listChanges } from "../../support/seams"
import { createRepo, git, type Repo, tempDir } from "../../support/git-fixture"
import { binaryBytes, byPath, fakeLfs, lfsPointer, lines, pngBytes, startConflict } from "./helpers"

const stampsOf = async (repo: Repo) =>
  Object.fromEntries((await listChanges(repo.dir)).files.map((file) => [file.path, file.stamp]))

describe("listing working-copy changes", () => {
  test("a clean checkout lists no files and names its branch", async () => {
    const repo = createRepo()
    const changes = await listChanges(repo.dir)
    expect(changes).toEqual({ branch: "main", files: [], total: 0, truncated: false, version: expect.any(String) })
  })

  test("staged, unstaged and untracked changes carry git's status letters and line counts", async () => {
    const repo = createRepo({ files: { "edit.txt": lines(3), "gone.txt": "bye\n", "unstage-gone.txt": "x\n" } })
    repo.write("edit.txt", "line 1\nchanged\nline 3\nextra\n").git("add", "edit.txt")
    repo.write("edit.txt", "line 1\nchanged\nline 3\nextra\nmore\n")
    repo.write("added.txt", "a\nb\n").git("add", "added.txt")
    repo.git("rm", "-q", "gone.txt")
    repo.remove("unstage-gone.txt")
    repo.write("new.txt", "one\ntwo\nthree")
    repo.write("empty.txt", "")
    repo.write("dir with space/file name.txt", "x\n")

    const changes = await listChanges(repo.dir)
    const files = byPath(changes.files)
    expect(changes.total).toBe(7)
    expect(files["edit.txt"]).toEqual({
      path: "edit.txt",
      staged: "M",
      unstaged: "M",
      stagedAdded: 2,
      stagedDeleted: 1,
      unstagedAdded: 1,
      unstagedDeleted: 0,
      binary: false,
      stamp: expect.any(String),
    })
    expect(files["added.txt"]).toMatchObject({ staged: "A", stagedAdded: 2, stagedDeleted: 0 })
    expect(files["added.txt"].unstaged).toBeUndefined()
    expect(files["gone.txt"]).toMatchObject({ staged: "D", stagedDeleted: 1 })
    expect(files["unstage-gone.txt"]).toMatchObject({ unstaged: "D", unstagedDeleted: 1 })
    expect(files["unstage-gone.txt"].staged).toBeUndefined()
    expect(files["new.txt"]).toMatchObject({ unstaged: "?", unstagedAdded: 3, binary: false })
    expect(files["empty.txt"]).toMatchObject({ unstaged: "?", unstagedAdded: 0 })
    expect(files["dir with space/file name.txt"]).toMatchObject({ unstaged: "?", unstagedAdded: 1 })
    expect(changes.files.at(-1)?.unstaged).toBe("?")
  })

  test("a staged rename reports the old path", async () => {
    const repo = createRepo({ files: { "old name.txt": lines(20) } })
    repo.git("mv", "old name.txt", "new name.txt")
    const [file] = (await listChanges(repo.dir)).files
    expect(file).toMatchObject({ path: "new name.txt", oldPath: "old name.txt", staged: "R", stagedAdded: 0 })
  })

  test("a conflicted file is marked U on both sides", async () => {
    const repo = createRepo()
    startConflict(repo)
    const [file] = (await listChanges(repo.dir)).files
    expect(file).toMatchObject({ path: "README.md", staged: "U", unstaged: "U" })
  })

  test("binary files are flagged", async () => {
    const repo = createRepo({ files: { README: "x\n" } })
    repo.write("data.bin", binaryBytes(64)).commit("Add binary")
    repo.write("data.bin", binaryBytes(80, 2))
    repo.write("fresh.bin", binaryBytes(32))
    repo.write("picture.png", pngBytes())
    const files = byPath((await listChanges(repo.dir)).files)
    expect(files["data.bin"]).toMatchObject({ unstaged: "M", binary: true, unstagedAdded: 0, unstagedDeleted: 0 })
    expect(files["fresh.bin"]).toMatchObject({ unstaged: "?", binary: true, unstagedAdded: 0 })
  })

  test("a file's stamp changes with its text, even at the same size, and with nothing else", async () => {
    const repo = createRepo({ files: { "a.txt": "one\ntwo\n", "b.txt": "b\n" } })
    repo.write("a.txt", "one\nTWO\n").write("b.txt", "B\n").write("new.txt", "x\n").write("logo.png", pngBytes())
    const first = await stampsOf(repo)
    expect(Object.values(first)).toEqual([
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ])
    expect(await stampsOf(repo)).toEqual(first)
    repo.git("add", "b.txt")
    const staged = await stampsOf(repo)
    expect(staged).toEqual({ ...first, "b.txt": expect.any(String) })
    expect(staged["b.txt"]).not.toBe(first["b.txt"])
    repo.write("a.txt", "one\nTOO\n").write("new.txt", "y\n").write("logo.png", pngBytes(2))
    // Some tools put an edited file's time back.
    const edited = await stampsOf(repo)
    utimesSync(repo.path("a.txt"), new Date(0), new Date(0))
    const restored = await stampsOf(repo)
    for (const path of ["a.txt", "new.txt", "logo.png"]) expect(edited[path]).not.toBe(staged[path])
    expect(restored["a.txt"]).not.toBe(edited["a.txt"])
    expect(edited["b.txt"]).toBe(staged["b.txt"])
  })

  test("a staged file's stamp follows the index and HEAD", async () => {
    const repo = createRepo({ files: { "a.txt": "one\n" } })
    repo.commit("Two", { "a.txt": "two\n" })
    repo.write("a.txt", "three\n").git("add", "a.txt")
    const first = await stampsOf(repo)
    repo.write("a.txt", "third\n").git("add", "a.txt")
    const second = await stampsOf(repo)
    expect(second["a.txt"]).not.toBe(first["a.txt"])
    repo.git("reset", "-q", "--soft", "HEAD~1")
    expect((await stampsOf(repo))["a.txt"]).not.toBe(second["a.txt"])
  })

  test("an untracked file over a megabyte gets no line count", async () => {
    const repo = createRepo()
    repo.write("huge.log", "x\n".repeat(600_000))
    const [file] = (await listChanges(repo.dir)).files
    expect(file).toMatchObject({ path: "huge.log", unstaged: "?", unstagedAdded: 0, binary: false })
  })

  test("an edited untracked file is counted again", async () => {
    const repo = createRepo()
    repo.write("draft.txt", "a\n")
    expect((await listChanges(repo.dir)).files[0].unstagedAdded).toBe(1)
    writeFileSync(repo.path("draft.txt"), "a\nb\nc\n")
    expect((await listChanges(repo.dir)).files[0].unstagedAdded).toBe(3)
  })

  test("a detached HEAD has no branch", async () => {
    const repo = createRepo()
    repo.git("switch", "-q", "--detach")
    const changes = await listChanges(repo.dir)
    expect(changes.branch).toBeUndefined()
    expect(changes.files).toEqual([])
  })

  test("a folder inside a checkout lists the whole checkout's changes with root-relative paths", async () => {
    const repo = createRepo({ files: { "pkg/a.txt": "a\n", "top.txt": "t\n" } })
    repo.write("pkg/a.txt", "a2\n").write("top.txt", "t2\n")
    const paths = (await listChanges(repo.path("pkg"))).files.map((file) => file.path).sort()
    expect(paths).toEqual(["pkg/a.txt", "top.txt"])
  })

  test("passing the current version back returns an empty unchanged result until something changes", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n")
    const first = await listChanges(repo.dir)
    expect(first.unchanged).toBeUndefined()
    const again = await listChanges(repo.dir, undefined, first.version)
    expect(again).toEqual({
      branch: "main",
      files: [],
      total: 1,
      truncated: false,
      version: first.version,
      unchanged: true,
    })
    repo.write("README.md", "edited\nagain\n")
    const changed = await listChanges(repo.dir, undefined, first.version)
    expect(changed.unchanged).toBeUndefined()
    expect(changed.version).not.toBe(first.version)
    expect(changed.files[0].unstagedAdded).toBe(2)
  })

  test("a stale version is ignored", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n")
    const changes = await listChanges(repo.dir, undefined, "not-a-version")
    expect(changes.files).toHaveLength(1)
    expect(changes.unchanged).toBeUndefined()
  })

  test("a folder that isn't a repository is an error", async () => {
    await expect(listChanges(tempDir("plain"))).rejects.toThrow(/not a git repository/)
  })

  test("an aborted signal fails the listing", async () => {
    const repo = createRepo()
    const controller = new AbortController()
    controller.abort()
    await expect(listChanges(repo.dir, controller.signal)).rejects.toThrow()
  })

  describe("with Git LFS set up", () => {
    test("tracked LFS files read as binary with no line counts", async () => {
      const repo = createRepo()
      fakeLfs(repo, "*.psd")
      repo.write("art.psd", lfsPointer("first").text).commit("Add art")
      repo.write("art.psd", lfsPointer("second").text)
      repo.write("README.md", "plain edit\n")
      const files = byPath((await listChanges(repo.dir)).files)
      expect(files["art.psd"]).toMatchObject({ unstaged: "M", binary: true, unstagedAdded: 0, unstagedDeleted: 0 })
      expect(files["README.md"]).toMatchObject({ binary: false, unstagedAdded: 1 })
    })

    test("untracked LFS files keep their own line counts", async () => {
      const repo = createRepo()
      fakeLfs(repo, "*.psd")
      repo.commit("Track art")
      repo.write("new.psd", "a\nb\n")
      expect((await listChanges(repo.dir)).files[0]).toMatchObject({ unstaged: "?", unstagedAdded: 2, binary: false })
    })

    test("a custom lfs.storage folder is honoured", async () => {
      const repo = createRepo()
      repo.write(".gitattributes", "*.psd filter=lfs -text\n")
      repo.write("art.psd", lfsPointer("first").text).commit("Add art")
      repo.git("config", "lfs.storage", "custom-lfs")
      repo.write(".git/custom-lfs/objects/.keep", "")
      repo.write("art.psd", lfsPointer("second").text)
      expect((await listChanges(repo.dir)).files[0].binary).toBe(true)
    })
  })

  test("past the listing limit only the first 25,000 files are listed but all are counted", async () => {
    const repo = createRepo()
    // Index-only entries avoid writing 25,001 files: each reads as staged and then deleted from the working copy.
    const blob = repo.git("hash-object", "-w", "--stdin")
    const entries = Array.from({ length: 25_001 }, (_, i) => `100644 ${blob}\tmany/${i}`).join("\n")
    execFileSync("git", ["-C", repo.dir, "update-index", "--index-info"], { input: entries + "\n" })
    const changes = await listChanges(repo.dir)
    expect(changes.total).toBe(25_001)
    expect(changes.files).toHaveLength(25_000)
    expect(changes.truncated).toBe(true)
  }, 60_000)
})

test("a submodule's entry changes with the commit checked out in it", async () => {
  const repo = createRepo()
  const library = createRepo({ name: "library" })
  repo.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", library.dir, "lib")
  repo.commit("Submodule")
  const inside = (...args: string[]) => git(repo.path("lib"), ...args)
  const read = async (since?: string) => {
    const changes = await listChanges(repo.dir, undefined, since)
    return { version: changes.version, unchanged: changes.unchanged, stamp: changes.files[0]?.stamp }
  }
  inside("commit", "-q", "--allow-empty", "-m", "One")
  const one = await read()
  expect((await read(one.version)).unchanged).toBe(true)
  inside("commit", "-q", "--allow-empty", "-m", "Two")
  const two = await read(one.version)
  expect(two.unchanged).toBeUndefined()
  expect(two.stamp).not.toBe(one.stamp)
  repo.write("lib/README.md", "edited\n")
  const edited = await read(two.version)
  expect(edited.unchanged).toBeUndefined()
  expect(edited.stamp).not.toBe(two.stamp)
})
