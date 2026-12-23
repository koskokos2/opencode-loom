import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, readFileSync } from "node:fs"
import { applyPatch, buildNewFilePatch, fileDiff, listChanges, parsePatch } from "../../support/seams"
// @ts-expect-error The Desktop plugin is plain JavaScript, checked by its own project.
import { operation } from "../../../gui/changes-write"
import { createRepo, type Repo } from "../../support/git-fixture"
import { lines } from "./helpers"

const original = lines(30)
const edited = original.replace("line 2\n", "line two\n").replace("line 28\n", "line twenty-eight\n")

// The first hunk of `git diff` output, with its file header.
const firstHunk = (patch: string) => {
  const [header, ...hunks] = patch.split(/\n(?=@@)/)
  return `${header}\n${hunks[0]}\n`
}

const twoEdits = () => {
  const repo = createRepo({ files: { "notes.txt": original } })
  repo.write("notes.txt", edited)
  return repo
}

const cached = (repo: Repo) => repo.git("diff", "--cached", "--no-color")
const working = (repo: Repo) => repo.git("diff", "--no-color")

describe("unstaging all of a new file", () => {
  test.each([
    ["src/new.ts", "one\ntwo\n", 0o644],
    ["my notes 2024-01-01", "one", 0o644],
    ['ünï "q".sh', "#!/bin/sh\r\n", 0o755],
  ])("%s leaves the index as it was, and undoing it stages the same file", async (path, content, mode) => {
    const repo = createRepo()
    repo.write(path, content)
    chmodSync(repo.path(path), mode)
    repo.git("add", "-A")
    const before = repo.git("ls-files", "--stage")
    const { patch } = await fileDiff({ directory: repo.dir, path, mode: "staged", untracked: false })
    const created = buildNewFilePatch(path, parsePatch(patch), /^new file mode (\d+)$/m.exec(patch)?.[1])
    const listed = async (target: "stage" | "unstage") => {
      const files = new Map((await listChanges(repo.dir)).files.map((file) => [file.path, file]))
      const rpc = async () => ({ ok: true, output: "" })
      operation(rpc, repo.dir, files, "gitApplyPatch", { directory: repo.dir, patch: created, target }, undefined)
    }
    await listed("unstage")
    expect(await applyPatch(repo.dir, created, "unstage")).toEqual({ ok: true, output: "" })
    expect(repo.git("ls-files", "--stage")).not.toBe(before)
    expect(repo.read(path)).toBe(content)
    await listed("stage")
    expect(await applyPatch(repo.dir, created, "stage")).toEqual({ ok: true, output: "" })
    expect(repo.git("ls-files", "--stage")).toBe(before)
  })
})

describe("applying part of a diff", () => {
  test("stages one hunk and leaves the other unstaged", async () => {
    const repo = twoEdits()
    const patch = firstHunk(repo.git("diff", "--no-color", "-U3"))
    expect(await applyPatch(repo.dir, patch, "stage")).toEqual({ ok: true, output: "" })
    expect(cached(repo)).toContain("+line two")
    expect(cached(repo)).not.toContain("twenty-eight")
    expect(working(repo)).toContain("+line twenty-eight")
    expect(working(repo)).not.toContain("+line two")
  })

  test("unstages one hunk of a staged change", async () => {
    const repo = twoEdits()
    repo.git("add", "notes.txt")
    const patch = firstHunk(repo.git("diff", "--cached", "--no-color", "-U3"))
    expect(await applyPatch(repo.dir, patch, "unstage")).toEqual({ ok: true, output: "" })
    expect(cached(repo)).not.toContain("+line two")
    expect(cached(repo)).toContain("+line twenty-eight")
    expect(repo.read("notes.txt")).toBe(edited)
  })

  test("discards one hunk from the working copy", async () => {
    const repo = twoEdits()
    const patch = firstHunk(repo.git("diff", "--no-color", "-U3"))
    expect(await applyPatch(repo.dir, patch, "discard")).toEqual({ ok: true, output: "" })
    expect(repo.read("notes.txt")).toBe(original.replace("line 28\n", "line twenty-eight\n"))
  })

  test("stages a single line of a hunk with stale line counts", async () => {
    const repo = createRepo({ files: { "list.txt": "a\nb\nc\n" } })
    repo.write("list.txt", "a\nb\nnew one\nnew two\nc\n")
    const patch = [
      "diff --git a/list.txt b/list.txt",
      "--- a/list.txt",
      "+++ b/list.txt",
      "@@ -1,3 +1,5 @@",
      " a",
      " b",
      "+new one",
      " c",
      "",
    ].join("\n")
    expect(await applyPatch(repo.dir, patch, "stage")).toEqual({ ok: true, output: "" })
    expect(repo.git("show", ":list.txt")).toBe("a\nb\nnew one\nc")
  })

  test("an empty patch is refused", async () => {
    const repo = createRepo()
    expect(await applyPatch(repo.dir, "  \n", "stage")).toEqual({ ok: false, output: "Empty patch" })
  })

  test("a patch that doesn't apply reports git's error and changes nothing", async () => {
    const repo = twoEdits()
    const patch = firstHunk(repo.git("diff", "--no-color", "-U3")).replace(" line 1\n", " line one\n")
    const result = await applyPatch(repo.dir, patch, "stage")
    expect(result.ok).toBe(false)
    expect(result.output).toContain("patch does not apply")
    expect(cached(repo)).toBe("")
  })

  test("garbage input reports git's error", async () => {
    const repo = createRepo()
    const result = await applyPatch(repo.dir, "not a patch\n", "discard")
    expect(result.ok).toBe(false)
    expect(result.output).not.toBe("")
  })
})

describe("text the panel can't show exactly", () => {
  const latin1 = (text: string) => Buffer.from(text, "latin1")
  const bytes = (repo: Repo, ...args: string[]) =>
    execFileSync("git", ["-C", repo.dir, ...args], { env: process.env }).toString("latin1")

  test.each([
    ["discard", "Discard the whole file instead."],
    ["stage", "Stage the whole file instead."],
    ["unstage", "Unstage the whole file instead."],
  ] as const)("refuses to %s a line that isn't UTF-8 and changes nothing", async (target, advice) => {
    const repo = createRepo()
    repo.write("menu.txt", latin1("tea\ncaf\xe9\nmilk\n"))
    repo.commit("Menu")
    repo.write("menu.txt", latin1(target === "discard" ? "tea\nmilk\n" : "tea\ncaf\xe9\nna\xefve\nmilk\n"))
    if (target === "unstage") repo.git("add", "menu.txt")
    const patch = `${repo.git("diff", "--no-color", ...(target === "unstage" ? ["--cached"] : []))}\n`
    expect(patch).toContain("\uFFFD")
    const before = [readFileSync(repo.path("menu.txt"), "latin1"), bytes(repo, "show", ":menu.txt")]
    const result = await applyPatch(repo.dir, patch, target)
    expect(result.ok).toBe(false)
    expect(result.output).toContain(advice)
    expect([readFileSync(repo.path("menu.txt"), "latin1"), bytes(repo, "show", ":menu.txt")]).toEqual(before)
  })

  test("other lines of a file that isn't UTF-8 can still be staged on their own", async () => {
    const repo = createRepo()
    repo.write("menu.txt", latin1(`caf\xe9\n${lines(20)}`))
    repo.commit("Menu")
    repo.write("menu.txt", latin1(`caf\xe9\n${lines(20)}tea\n`))
    const patch = `${repo.git("diff", "--no-color")}\n`
    expect(await applyPatch(repo.dir, patch, "stage")).toEqual({ ok: true, output: "" })
    expect(bytes(repo, "show", ":menu.txt")).toBe(`caf\xe9\n${lines(20)}tea\n`)
  })

  test("a UTF-8 file that contains the replacement character still works", async () => {
    const repo = createRepo({ files: { "docs/décodé.txt": "one\nbad: \uFFFD\nthree\n" } })
    repo.write("docs/décodé.txt", "one\nthree\n")
    const patch = `${repo.git("diff", "--no-color")}\n`
    expect(await applyPatch(repo.dir, patch, "discard")).toEqual({ ok: true, output: "" })
    expect(repo.read("docs/décodé.txt")).toBe("one\nbad: \uFFFD\nthree\n")
  })
})
