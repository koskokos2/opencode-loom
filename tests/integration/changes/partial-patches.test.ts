import { describe, expect, test } from "bun:test"
import { applyPatch } from "../../support/seams"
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
