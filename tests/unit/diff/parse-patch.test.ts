import { describe, expect, test } from "bun:test"
import { parsePatch } from "../../support/seams"
import { gitRaw, hunk, unstagedScenario } from "./helpers"
import { createRepo } from "../../support/git-fixture"

describe("parsePatch", () => {
  test("numbers each line on its side and drops git's file headers", () => {
    const { patch } = unstagedScenario("one\ntwo\nthree\nfour\n", "one\nTWO\nthree\nfour\nfive\n")
    expect(patch).toStartWith("diff --git a/src/app.ts b/src/app.ts\n")
    expect(parsePatch(patch)).toEqual([
      { kind: "context", text: "one", old: 1, new: 1 },
      { kind: "del", text: "two", old: 2 },
      { kind: "add", text: "TWO", new: 2 },
      { kind: "context", text: "three", old: 3, new: 3 },
      { kind: "context", text: "four", old: 4, new: 4 },
      { kind: "add", text: "five", new: 5 },
    ])
  })

  test("an empty patch has no lines", () => {
    expect(parsePatch("")).toEqual([])
  })

  test("lines before the first hunk header are ignored, even when they look like changes", () => {
    const patch = ["--- a/notes.md", "+++ b/notes.md", "+not a change", "@@ -1 +1 @@", "-old", "+new"].join("\n")
    expect(parsePatch(patch)).toEqual([
      { kind: "del", text: "old", old: 1 },
      { kind: "add", text: "new", new: 1 },
    ])
  })

  test("a hunk header without counts still sets the starting line numbers", () => {
    expect(parsePatch(hunk("@@ -7 +7 @@", "-a", "+b"))).toEqual([
      { kind: "del", text: "a", old: 7, skipped: 6 },
      { kind: "add", text: "b", new: 7 },
    ])
  })

  test("keeps the enclosing declaration from the hunk header on the section's first line", () => {
    const lines = parsePatch(hunk("@@ -20,3 +20,3 @@   export function total(items) {  ", " a", "-b", "+c", " d"))
    expect(lines[0].headerScope).toBe("export function total(items) {")
    expect(lines.slice(1).some((line) => line.headerScope)).toBe(false)
  })

  test("a header with only whitespace after it has no scope", () => {
    expect(parsePatch(hunk("@@ -1,1 +1,1 @@  ", "-a", "+b"))[0].headerScope).toBeUndefined()
  })

  test("marks the old last line when the old file lacked a trailing newline", () => {
    const { patch } = unstagedScenario("alpha\nbeta", "alpha\nbeta\ngamma\n")
    expect(patch).toContain("\\ No newline at end of file")
    expect(parsePatch(patch)).toEqual([
      { kind: "context", text: "alpha", old: 1, new: 1 },
      { kind: "del", text: "beta", old: 2, noEol: true },
      { kind: "add", text: "beta", new: 2 },
      { kind: "add", text: "gamma", new: 3 },
    ])
  })

  test("marks the new last line when the new file drops its trailing newline", () => {
    const { lines } = unstagedScenario("alpha\nbeta\n", "alpha\nbeta")
    expect(lines).toEqual([
      { kind: "context", text: "alpha", old: 1, new: 1 },
      { kind: "del", text: "beta", old: 2 },
      { kind: "add", text: "beta", new: 2, noEol: true },
    ])
  })

  test("marks an unchanged last line when neither side ends with a newline", () => {
    const { lines } = unstagedScenario("first\nmiddle\nlast", "FIRST\nmiddle\nlast")
    expect(lines.at(-1)).toEqual({ kind: "context", text: "last", old: 3, new: 3, noEol: true })
  })

  test("a no-newline marker before any line is ignored", () => {
    expect(parsePatch(hunk("@@ -1,1 +1,1 @@", "\\ No newline at end of file", " a"))).toEqual([
      { kind: "context", text: "a", old: 1, new: 1 },
    ])
  })

  test("a pure rename and a binary change have no lines", () => {
    const repo = createRepo({ files: { "old-name.txt": "same\n", "logo.bin": "\u0000\u0001" }, name: "rename" })
    repo.git("mv", "old-name.txt", "new-name.txt")
    repo.write("logo.bin", "\u0000\u0002\u0003")
    repo.git("add", "-A")
    const renamed = gitRaw(repo.dir, ["diff", "--cached", "-M", "--", "old-name.txt", "new-name.txt"])
    const binary = gitRaw(repo.dir, ["diff", "--cached", "--", "logo.bin"])
    expect(renamed).toContain("rename to new-name.txt")
    expect(binary).toContain("Binary files")
    expect(parsePatch(renamed)).toEqual([])
    expect(parsePatch(binary)).toEqual([])
  })

  test("a rename with edits numbers its lines like any other change", () => {
    const repo = createRepo({ files: { "a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n" }, name: "rename-edit" })
    repo.git("mv", "a.txt", "b.txt")
    repo.write("b.txt", "1\n2\n3\n4\n5\n6\n7\nEIGHT\n")
    repo.git("add", "-A")
    const lines = parsePatch(gitRaw(repo.dir, ["diff", "--cached", "-M"]))
    expect(lines.filter((line) => line.kind !== "context")).toEqual([
      { kind: "del", text: "8", old: 8 },
      { kind: "add", text: "EIGHT", new: 8 },
    ])
  })

  test("unknown prefixes inside a hunk and blank lines after it are skipped", () => {
    expect(parsePatch(hunk("@@ -1,2 +1,2 @@", " a", "?junk", " b", ""))).toEqual([
      { kind: "context", text: "a", old: 1, new: 1 },
      { kind: "context", text: "b", old: 2, new: 2 },
    ])
  })

  test("an empty unchanged line is a context line with empty text", () => {
    expect(parsePatch(hunk("@@ -1,3 +1,3 @@", " a", " ", "-b", "+c"))[1]).toEqual({
      kind: "context",
      text: "",
      old: 2,
      new: 2,
    })
  })

  test("a file creation and a deletion number only their own side", () => {
    const created = parsePatch(hunk("@@ -0,0 +1,2 @@", "+x", "+y"))
    const deleted = parsePatch(hunk("@@ -1,2 +0,0 @@", "-x", "-y"))
    expect(created).toEqual([
      { kind: "add", text: "x", new: 1 },
      { kind: "add", text: "y", new: 2 },
    ])
    expect(deleted).toEqual([
      { kind: "del", text: "x", old: 1 },
      { kind: "del", text: "y", old: 2 },
    ])
  })

  test("a section that only adds is placed by its new lines", () => {
    const lines = parsePatch(hunk("@@ -1,1 +1,1 @@", "-a", "+b") + "\n" + hunk("@@ -10,0 +11,2 @@", "+c", "+d"))
    expect(lines[2]).toEqual({ kind: "add", text: "c", new: 11, skipped: 9 })
  })

  test("several sections of a real short-context diff each record their skipped lines", () => {
    const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") + "\n"
    const after = before.replace("line 5\n", "line five\n").replace("line 25\n", "line twenty-five\n")
    const repo = createRepo({ files: { "list.txt": before }, name: "sections" })
    repo.write("list.txt", after)
    const lines = parsePatch(gitRaw(repo.dir, ["diff", "-U1", "--", "list.txt"]))
    expect(lines.filter((line) => line.skipped).map((line) => [line.text, line.skipped])).toEqual([
      ["line 4", 3],
      ["line 24", 17],
    ])
  })

  test("an unchanged empty line counts when git leaves its space out", () => {
    const repo = createRepo({ files: { "a.txt": "one\n\ntwo\nthree\n" }, name: "blank" })
    repo.git("config", "diff.suppressBlankEmpty", "true")
    repo.write("a.txt", "one\n\ntwo\nTHREE\n")
    expect(parsePatch(gitRaw(repo.dir, ["diff", "--", "a.txt"]))).toEqual([
      { kind: "context", text: "one", old: 1, new: 1 },
      { kind: "context", text: "", old: 2, new: 2 },
      { kind: "context", text: "two", old: 3, new: 3 },
      { kind: "del", text: "three", old: 4 },
      { kind: "add", text: "THREE", new: 4 },
    ])
  })

  test("the headers of a second patch for the same path aren't lines of the first", () => {
    const patch = [
      "diff --git a/link b/link",
      "deleted file mode 100644",
      "--- a/link",
      "+++ /dev/null",
      hunk("@@ -1 +0,0 @@", "-text"),
      "diff --git a/link b/link",
      "new file mode 120000",
      "--- /dev/null",
      "+++ b/link",
      hunk("@@ -0,0 +1 @@", "+target"),
      "\\ No newline at end of file",
    ].join("\n")
    expect(parsePatch(patch).map((line) => `${line.kind} ${line.text}`)).toEqual(["del text", "add target"])
  })
})
