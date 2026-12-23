import { describe, expect, test } from "bun:test"
import { createRepo, git, openRepo } from "../../support/git-fixture"
import {
  applyPatch,
  buildPartialPatch,
  checkMergeCheckout,
  commitPromptContext,
  commonDir,
  discardAll,
  fileDiff,
  fileImage,
  listChanges,
  parsePatch,
  rangeFiles,
  revert,
  stage,
  unstage,
} from "../../support/seams"
import { byPath, pngBytes, statusLines } from "./helpers"

// A session can sit in a folder inside a larger checkout, such as a package of a monorepo. The Changes panel then
// lists the whole repository, with paths from its top level as git reports them, and every action on a listed path
// works from that folder too. Only Discard all stays inside the folder.
const monorepo = () => {
  const repo = createRepo({
    files: { "README.md": "root\n", "pkg/a.txt": "one\ntwo\n", "pkg/logo.png": "", "other/b.txt": "b\n" },
  })
  repo.write("pkg/logo.png", pngBytes(1))
  repo.commit("Add logo")
  return { repo, folder: repo.path("pkg") }
}

describe("a folder inside a larger checkout", () => {
  test("counts and lists the whole repository with diff.relative on", async () => {
    const { repo, folder } = monorepo()
    const from = repo.head()
    const to = repo.commit("Both", { "README.md": "root 2\n", "pkg/a.txt": "one\n" })
    const listed = async () => (await rangeFiles(folder, from, to)).files
    const plain = await listed()
    expect(plain.map((file) => [file.path, file.stagedAdded, file.stagedDeleted])).toEqual([
      ["README.md", 1, 1],
      ["pkg/a.txt", 0, 1],
    ])
    repo.git("config", "diff.relative", "true")
    expect(await listed()).toEqual(plain)
    repo.write("README.md", "root 3\n").write("pkg/a.txt", "one\ntwo\n").git("add", "pkg/a.txt")
    const files = byPath((await listChanges(folder)).files)
    expect(files["README.md"]).toMatchObject({ unstagedAdded: 1, unstagedDeleted: 1 })
    expect(files["pkg/a.txt"]).toMatchObject({ stagedAdded: 1, stagedDeleted: 0 })
    expect((await commitPromptContext(folder))?.stat).toContain("pkg/a.txt")
    repo.git("reset", "-q")
    expect((await commitPromptContext(folder))?.stat).toContain("README.md")
  })

  test("lists every change in the repository with paths from its top level", async () => {
    const { repo, folder } = monorepo()
    repo.write("README.md", "root changed\n").write("pkg/a.txt", "one\nTWO\nthree\n").write("pkg/new.txt", "x\ny\n")
    const files = byPath((await listChanges(folder)).files)
    expect(Object.keys(files).sort()).toEqual(["README.md", "pkg/a.txt", "pkg/new.txt"])
    expect(files["pkg/a.txt"]).toMatchObject({ unstaged: "M", unstagedAdded: 2, unstagedDeleted: 1 })
    expect(files["pkg/new.txt"]).toMatchObject({ unstaged: "?", unstagedAdded: 2 })
  })

  test("shows the diff of a listed file, inside the folder or outside it", async () => {
    const { repo, folder } = monorepo()
    repo.write("README.md", "root changed\n").write("pkg/a.txt", "one\nTWO\n")
    const inside = await fileDiff({ directory: folder, path: "pkg/a.txt", mode: "unstaged", untracked: false })
    const outside = await fileDiff({ directory: folder, path: "README.md", mode: "unstaged", untracked: false })
    expect(parsePatch(inside.patch).map((line) => `${line.kind}:${line.text}`)).toEqual([
      "context:one",
      "del:two",
      "add:TWO",
    ])
    expect(outside.patch).toContain("+root changed")
  })

  test("shows the diff of an untracked file, a staged file and the change since HEAD", async () => {
    const { repo, folder } = monorepo()
    repo.write("pkg/new.txt", "fresh\n")
    repo.write("pkg/a.txt", "one\nstaged\n").git("add", "pkg/a.txt")
    repo.write("pkg/a.txt", "one\nstaged\nmore\n")
    const untracked = await fileDiff({ directory: folder, path: "pkg/new.txt", mode: "unstaged", untracked: true })
    const staged = await fileDiff({ directory: folder, path: "pkg/a.txt", mode: "staged", untracked: false })
    const all = await fileDiff({ directory: folder, path: "pkg/a.txt", mode: "all", untracked: false })
    expect(untracked.patch).toContain("+fresh")
    expect(staged.patch).toContain("+staged")
    expect(staged.patch).not.toContain("+more")
    expect(all.patch).toContain("+staged")
    expect(all.patch).toContain("+more")
  })

  test("shows a file changed between two commits", async () => {
    const { repo, folder } = monorepo()
    const from = repo.head()
    const to = repo.commit("Edit", { "pkg/a.txt": "one\nedited\n" })
    expect((await rangeFiles(folder, from, to)).files.map((file) => file.path)).toEqual(["pkg/a.txt"])
    const diff = await fileDiff({ directory: folder, path: "pkg/a.txt", mode: "range", from, to, untracked: false })
    expect(diff.patch).toContain("+edited")
  })

  test("previews both sides of a changed image", async () => {
    const { repo, folder } = monorepo()
    repo.write("pkg/logo.png", pngBytes(2))
    const image = await fileImage({ directory: folder, path: "pkg/logo.png", mode: "unstaged", untracked: false })
    expect(Buffer.from(image.old!.data!, "base64")).toEqual(Buffer.from(pngBytes(1)))
    expect(Buffer.from(image.new!.data!, "base64")).toEqual(Buffer.from(pngBytes(2)))
  })

  test("stages and unstages listed files, inside the folder or outside it", async () => {
    const { repo, folder } = monorepo()
    repo.write("README.md", "root changed\n").write("pkg/a.txt", "changed\n").write("pkg/new.txt", "new\n")
    expect(await stage(folder, ["pkg/a.txt", "pkg/new.txt", "README.md"])).toEqual({ ok: true, output: "" })
    expect(statusLines(repo.dir).sort()).toEqual(["A  pkg/new.txt", "M  README.md", "M  pkg/a.txt"])
    expect(await unstage(folder, ["README.md", "pkg/new.txt"])).toEqual({ ok: true, output: "" })
    expect(statusLines(repo.dir).sort()).toEqual([" M README.md", "?? pkg/new.txt", "M  pkg/a.txt"])
  })

  test("discards a listed tracked file and deletes a listed untracked one", async () => {
    const { repo, folder } = monorepo()
    repo.write("other/b.txt", "changed\n").write("pkg/new.txt", "new\n")
    expect(await revert(folder, ["other/b.txt"], ["pkg/new.txt"])).toEqual({ ok: true, output: "" })
    expect(repo.read("other/b.txt")).toBe("b\n")
    expect(statusLines(repo.dir)).toEqual([])
  })

  test("applies a partial patch built from a listed file's diff", async () => {
    const { repo, folder } = monorepo()
    repo.write("pkg/a.txt", "ONE\ntwo\nthree\n")
    const diff = await fileDiff({ directory: folder, path: "pkg/a.txt", mode: "unstaged", untracked: false })
    const lines = parsePatch(diff.patch)
    const selected = new Set(lines.flatMap((line, i) => (line.text.toLowerCase() === "one" ? [i] : [])))
    const patch = buildPartialPatch("pkg/a.txt", lines, selected, "forward")!
    expect(await applyPatch(folder, patch, "stage")).toEqual({ ok: true, output: "" })
    expect(repo.git("show", ":pkg/a.txt")).toBe("ONE\ntwo")
  })

  test("Discard all leaves changes outside the folder alone", async () => {
    const { repo, folder } = monorepo()
    repo.write("README.md", "root changed\n").write("pkg/a.txt", "changed\n").write("pkg/new.txt", "new\n")
    const result = await discardAll(folder, "loom: discard pkg")
    expect(result).toMatchObject({ ok: true, stashBackup: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect(statusLines(repo.dir)).toEqual([" M README.md"])
    expect(repo.read("pkg/a.txt")).toBe("one\ntwo\n")
  })

  test("a merge check finds an ignored file in the way anywhere in the checkout", async () => {
    const repo = createRepo({ files: { ".gitignore": "*.local\n", "pkg/a.txt": "a\n" } })
    repo.git("switch", "-q", "-c", "feature")
    repo.git("switch", "-q", "main")
    repo.write("settings.local", "theirs\n")
    repo.git("add", "-f", "settings.local")
    repo.git("commit", "-qm", "Incoming")
    repo.git("switch", "-q", "feature")
    repo.write("settings.local", "mine\n")
    expect(await checkMergeCheckout(repo.path("pkg"), "main")).toEqual({
      ok: false,
      output: "error: Merge would overwrite ignored local files:\nsettings.local",
    })
  })
})

test("after git init in the folder, every action moves to the new repository and leaves the outer one alone", async () => {
  const outer = createRepo({ files: { "README.md": "outer\n" } })
  const inner = openRepo(outer.path("new"))
  outer.write("README.md", "outer edit\n").write("notes.txt", "outer notes\n").write("new/README.md", "inner\n")
  await listChanges(inner.dir)
  const outerGit = await commonDir(inner.dir)
  git(inner.dir, "init", "-q", "-b", "main")
  inner.commit("Inner")
  expect(await commonDir(inner.dir)).toBe(inner.git("rev-parse", "--path-format=absolute", "--git-common-dir"))
  expect(await commonDir(inner.dir)).not.toBe(outerGit)

  inner.write("README.md", "inner edit\n").write("notes.txt", "inner notes\n")
  const before = statusLines(outer.dir)
  expect((await stage(inner.dir, ["README.md"])).ok).toBe(true)
  expect(statusLines(inner.dir)).toEqual(["M  README.md", "?? notes.txt"])
  expect((await unstage(inner.dir, ["README.md"])).ok).toBe(true)
  const patch = "--- a/README.md\n+++ b/README.md\n@@ -1,1 +1,1 @@\n-inner\n+inner edit\n"
  expect((await applyPatch(inner.dir, patch, "stage")).ok).toBe(true)
  expect((await applyPatch(inner.dir, patch, "unstage")).ok).toBe(true)
  expect(await revert(inner.dir, ["README.md"], ["notes.txt"])).toEqual({ ok: true, output: "" })
  expect(statusLines(inner.dir)).toEqual([])
  expect(statusLines(outer.dir)).toEqual(before)
  expect(outer.read("README.md")).toBe("outer edit\n")
  expect(outer.read("notes.txt")).toBe("outer notes\n")
})
