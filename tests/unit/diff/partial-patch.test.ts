import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { buildPartialPatch, parsePatch, type DiffLine } from "../../support/seams"
import { gitRaw, indexContent, pick, stagedScenario, unstagedScenario, type Scenario } from "./helpers"

type Target = "stage" | "unstage" | "discard"

// The same `git apply` arguments the plugin uses, checked first without `--recount` so wrong hunk counts fail too.
const APPLY_ARGS: Record<Target, string[]> = {
  stage: ["apply", "--cached"],
  unstage: ["apply", "--cached", "-R"],
  discard: ["apply", "-R"],
}

function applyPartial(scenario: Scenario, selected: ReadonlySet<number>, target: Target) {
  const direction = target === "stage" ? "forward" : "reverse"
  const patch = buildPartialPatch(scenario.file, scenario.lines, selected, direction)
  if (!patch) throw new Error("no patch was built")
  gitRaw(scenario.repo.dir, [...APPLY_ARGS[target], "--check", "-"], patch)
  gitRaw(scenario.repo.dir, [...APPLY_ARGS[target], "--recount", "--whitespace=nowarn", "-"], patch)
  return patch
}

const worktreeContent = (scenario: Scenario) => readFileSync(scenario.repo.path(scenario.file), "utf8")
const text = (line: string) => (candidate: DiffLine) => candidate.text === line
const numbered = (count: number, label = "line") => Array.from({ length: count }, (_, i) => `${label} ${i + 1}`)
const file = (lines: string[]) => lines.join("\n") + "\n"

describe("buildPartialPatch when staging", () => {
  const before = file(numbered(12))
  const after = file(
    numbered(12)
      .map((line) => (line === "line 2" ? "line two" : line === "line 11" ? "line eleven" : line))
      .flatMap((line) => (line === "line 6" ? [line, "inserted A", "inserted B"] : [line])),
  )

  test("stages one replaced line and leaves the other changes in the worktree", () => {
    const scenario = unstagedScenario(before, after)
    applyPartial(
      scenario,
      pick(scenario.lines, (line) => line.text.endsWith("2") || line.text === "line two"),
      "stage",
    )
    expect(indexContent(scenario.repo, scenario.file)).toBe(before.replace("line 2\n", "line two\n"))
    expect(worktreeContent(scenario)).toBe(after)
  })

  test("stages a single added line out of several", () => {
    const scenario = unstagedScenario(before, after)
    applyPartial(scenario, pick(scenario.lines, text("inserted B")), "stage")
    expect(indexContent(scenario.repo, scenario.file)).toBe(before.replace("line 6\n", "line 6\ninserted B\n"))
  })

  test("staging only the deletion of a replaced line removes it without adding its replacement", () => {
    const scenario = unstagedScenario(before, after)
    applyPartial(
      scenario,
      pick(scenario.lines, (line) => line.kind === "del" && line.text === "line 11"),
      "stage",
    )
    expect(indexContent(scenario.repo, scenario.file)).toBe(before.replace("line 11\n", ""))
  })

  test("staging only the addition of a replaced line keeps the old line too", () => {
    const scenario = unstagedScenario(before, after)
    applyPartial(scenario, pick(scenario.lines, text("line eleven")), "stage")
    expect(indexContent(scenario.repo, scenario.file)).toBe(before.replace("line 11\n", "line 11\nline eleven\n"))
  })

  test("staging lines in several places shifts the later sections by the earlier ones", () => {
    const scenario = unstagedScenario(before, after, { context: "-U1" })
    const patch = applyPartial(
      scenario,
      pick(
        scenario.lines,
        (line) => line.text.startsWith("inserted") || line.text.endsWith("11") || line.text === "line eleven",
      ),
      "stage",
    )
    expect(patch.match(/^@@/gm)).toHaveLength(2)
    expect(indexContent(scenario.repo, scenario.file)).toBe(
      before.replace("line 6\n", "line 6\ninserted A\ninserted B\n").replace("line 11\n", "line eleven\n"),
    )
  })

  test("changes far apart inside one section become separate hunks", () => {
    const long = numbered(40)
    const edited = long.map((line) => (line === "line 2" || line === "line 30" ? `${line}!` : line))
    const scenario = unstagedScenario(file(long), file(edited), { context: "-U100000" })
    const patch = applyPartial(
      scenario,
      pick(scenario.lines, () => true),
      "stage",
    )
    expect(patch.match(/^@@.*/gm)).toEqual(["@@ -1,5 +1,5 @@", "@@ -27,7 +27,7 @@"])
    expect(indexContent(scenario.repo, scenario.file)).toBe(file(edited))
  })

  describe("in a replacement of several lines", () => {
    const old = file(["one", "two", "three", "four"])
    const replaced = file(["one", "TWO", "THREE", "four"])
    const lower =
      (...texts: string[]) =>
      (line: DiffLine) =>
        texts.includes(line.text.toLowerCase())

    test("git lists all removed lines before the added ones", () => {
      const scenario = unstagedScenario(old, replaced)
      expect(scenario.lines.map((line) => line.kind)).toEqual(["context", "del", "del", "add", "add", "context"])
    })

    test("staging the first pair puts its new line where the old one was", () => {
      const scenario = unstagedScenario(old, replaced)
      applyPartial(scenario, pick(scenario.lines, lower("two")), "stage")
      expect(indexContent(scenario.repo, scenario.file)).toBe(file(["one", "TWO", "three", "four"]))
    })

    test("staging the second pair keeps the first old line before it", () => {
      const scenario = unstagedScenario(old, replaced)
      applyPartial(scenario, pick(scenario.lines, lower("three")), "stage")
      expect(indexContent(scenario.repo, scenario.file)).toBe(file(["one", "two", "THREE", "four"]))
    })

    test("staging the first new line alone keeps both old lines, with the new one after the first", () => {
      const scenario = unstagedScenario(old, replaced)
      applyPartial(scenario, pick(scenario.lines, text("TWO")), "stage")
      expect(indexContent(scenario.repo, scenario.file)).toBe(file(["one", "two", "TWO", "three", "four"]))
    })

    test("staging every line gives the new content", () => {
      const scenario = unstagedScenario(old, replaced)
      applyPartial(
        scenario,
        pick(scenario.lines, () => true),
        "stage",
      )
      expect(indexContent(scenario.repo, scenario.file)).toBe(replaced)
    })

    test("stages a pair when more lines were added than removed", () => {
      const scenario = unstagedScenario(old, file(["one", "TWO", "THREE", "extra", "four"]))
      applyPartial(scenario, pick(scenario.lines, lower("three")), "stage")
      expect(indexContent(scenario.repo, scenario.file)).toBe(file(["one", "two", "THREE", "four"]))
    })

    test("unstaging the first pair puts its old line back in place", () => {
      const scenario = stagedScenario(old, replaced)
      applyPartial(scenario, pick(scenario.lines, lower("two")), "unstage")
      expect(indexContent(scenario.repo, scenario.file)).toBe(file(["one", "two", "THREE", "four"]))
    })

    test("discarding the second pair restores its old line in place", () => {
      const scenario = unstagedScenario(old, replaced)
      applyPartial(scenario, pick(scenario.lines, lower("three")), "discard")
      expect(worktreeContent(scenario)).toBe(file(["one", "TWO", "three", "four"]))
    })
  })

  test("changes close together share one hunk", () => {
    const scenario = unstagedScenario(
      file(numbered(10)),
      file(numbered(10).map((l) => (l === "line 3" || l === "line 7" ? `${l}!` : l))),
    )
    const patch = applyPartial(
      scenario,
      pick(scenario.lines, () => true),
      "stage",
    )
    expect(patch.match(/^@@/gm)).toHaveLength(1)
    expect(patch.startsWith("--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,10 +1,10 @@\n")).toBe(true)
  })

  test("stages an insertion at the very start of the file", () => {
    const scenario = unstagedScenario(file(["b", "c"]), file(["a", "b", "c"]))
    const patch = applyPartial(
      scenario,
      pick(scenario.lines, () => true),
      "stage",
    )
    expect(patch).toBe("--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,3 @@\n+a\n b\n c\n")
    expect(indexContent(scenario.repo, scenario.file)).toBe(file(["a", "b", "c"]))
  })

  test("stages some lines of a new file marked with intent to add", () => {
    const scenario = unstagedScenario(file(["kept"]), file(["kept"]))
    scenario.repo.write("src/new.ts", file(["a", "b", "c"]))
    scenario.repo.git("add", "-N", "src/new.ts")
    const patch = gitRaw(scenario.repo.dir, ["diff", "-U20", "--", "src/new.ts"])
    const created = { ...scenario, file: "src/new.ts", patch, lines: parsePatch(patch) }
    expect(applyPartial(created, pick(created.lines, text("b")), "stage")).toBe(
      "--- a/src/new.ts\n+++ b/src/new.ts\n@@ -0,0 +1,1 @@\n+b\n",
    )
    expect(indexContent(created.repo, created.file)).toBe("b\n")
  })

  test("stages lines added after a last line that had no newline, keeping the file valid", () => {
    const scenario = unstagedScenario("alpha\nbeta", "alpha\nbeta\ngamma\n")
    applyPartial(scenario, pick(scenario.lines, text("gamma")), "stage")
    expect(indexContent(scenario.repo, scenario.file)).toBe("alpha\nbeta\ngamma\n")
  })

  test("stages only the added newline at the end of the file", () => {
    const scenario = unstagedScenario("alpha\nbeta", "alpha\nbeta\ngamma\n")
    const selected = new Set(scenario.lines.flatMap((line, index) => (line.text === "beta" ? [index] : [])))
    applyPartial(scenario, selected, "stage")
    expect(indexContent(scenario.repo, scenario.file)).toBe("alpha\nbeta\n")
  })

  test("stages a change that drops the final newline", () => {
    const scenario = unstagedScenario("alpha\nbeta\n", "alpha\nBETA")
    applyPartial(
      scenario,
      pick(scenario.lines, () => true),
      "stage",
    )
    expect(indexContent(scenario.repo, scenario.file)).toBe("alpha\nBETA")
  })

  test("leaving out the new last line keeps the earlier line's missing newline intact", () => {
    const scenario = unstagedScenario("one\ntwo\nthree", "ONE\ntwo\nthree\nfour")
    applyPartial(
      scenario,
      pick(scenario.lines, (line) => line.text.toLowerCase() === "one"),
      "stage",
    )
    expect(indexContent(scenario.repo, scenario.file)).toBe("ONE\ntwo\nthree")
  })
})

describe("buildPartialPatch when unstaging or discarding", () => {
  const before = file(numbered(10))
  const after = file(
    numbered(10)
      .filter((line) => line !== "line 4")
      .flatMap((line) => (line === "line 8" ? [line, "extra 1", "extra 2"] : [line])),
  )

  test("unstages one added line and keeps the rest staged", () => {
    const scenario = stagedScenario(before, after)
    applyPartial(scenario, pick(scenario.lines, text("extra 1")), "unstage")
    expect(indexContent(scenario.repo, scenario.file)).toBe(after.replace("extra 1\n", ""))
    expect(worktreeContent(scenario)).toBe(after)
  })

  test("unstages a deletion so the line comes back in the index", () => {
    const scenario = stagedScenario(before, after)
    applyPartial(scenario, pick(scenario.lines, text("line 4")), "unstage")
    expect(indexContent(scenario.repo, scenario.file)).toBe(after.replace("line 3\n", "line 3\nline 4\n"))
  })

  test("unstages changes in two places at once", () => {
    const scenario = stagedScenario(before, after, { context: "-U1" })
    const patch = applyPartial(
      scenario,
      pick(scenario.lines, () => true),
      "unstage",
    )
    expect(patch.match(/^@@/gm)).toHaveLength(2)
    expect(indexContent(scenario.repo, scenario.file)).toBe(before)
  })

  test("unstaging a later section alone accounts for the earlier staged changes", () => {
    const scenario = stagedScenario(before, after, { context: "-U1" })
    applyPartial(scenario, pick(scenario.lines, text("extra 2")), "unstage")
    expect(indexContent(scenario.repo, scenario.file)).toBe(after.replace("extra 2\n", ""))
  })

  test("discards selected worktree lines and keeps the others", () => {
    const scenario = unstagedScenario(before, after)
    applyPartial(
      scenario,
      pick(scenario.lines, (line) => line.text === "line 4" || line.text === "extra 2"),
      "discard",
    )
    expect(worktreeContent(scenario)).toBe(before.replace("line 8\n", "line 8\nextra 1\n"))
    expect(indexContent(scenario.repo, scenario.file)).toBe(before)
  })

  test("discards a change that removed the final newline", () => {
    const scenario = unstagedScenario("alpha\nbeta\n", "alpha\nbeta\ngamma")
    applyPartial(
      scenario,
      pick(scenario.lines, () => true),
      "discard",
    )
    expect(worktreeContent(scenario)).toBe("alpha\nbeta\n")
  })

  test("discarding a new last line that has no newline leaves the line before it with its newline", () => {
    const scenario = unstagedScenario("alpha\nbeta", "alpha\nbeta\ngamma\ndelta")
    applyPartial(scenario, pick(scenario.lines, text("delta")), "discard")
    expect(worktreeContent(scenario)).toBe("alpha\nbeta\ngamma\n")
  })

  test("discards every line of a deleted file's content", () => {
    const scenario = unstagedScenario(file(["a", "b"]), "")
    const patch = applyPartial(
      scenario,
      pick(scenario.lines, () => true),
      "discard",
    )
    expect(patch).toBe("--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +0,0 @@\n-a\n-b\n")
    expect(worktreeContent(scenario)).toBe(file(["a", "b"]))
  })
})

describe("buildPartialPatch selections", () => {
  const lines = unstagedScenario("a\nb\nc\n", "a\nB\nc\n").lines

  test("returns nothing when no changed line is selected", () => {
    expect(buildPartialPatch("f.txt", lines, new Set(), "forward")).toBeUndefined()
    expect(buildPartialPatch("f.txt", lines, new Set([0, 3]), "forward")).toBeUndefined()
    expect(buildPartialPatch("f.txt", lines, new Set([99]), "reverse")).toBeUndefined()
  })

  test("names the file in both headers and ends with a newline", () => {
    const patch = buildPartialPatch("docs/read me.md", lines, new Set([1, 2]), "forward")
    expect(patch).toBe("--- a/docs/read me.md\n+++ b/docs/read me.md\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n")
  })

  test("a reverse patch keeps unselected additions as context and drops unselected deletions", () => {
    expect(buildPartialPatch("f.txt", lines, new Set([1]), "reverse")).toBe(
      "--- a/f.txt\n+++ b/f.txt\n@@ -1,4 +1,3 @@\n a\n-b\n B\n c\n",
    )
    expect(buildPartialPatch("f.txt", lines, new Set([2]), "reverse")).toBe(
      "--- a/f.txt\n+++ b/f.txt\n@@ -1,2 +1,3 @@\n a\n+B\n c\n",
    )
  })
})
