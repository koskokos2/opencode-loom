import { describe, expect, test } from "bun:test"
import { commitPromptContext } from "../../support/seams"
import { createRepo, git, openRepo, tempDir } from "../../support/git-fixture"
import { lines } from "./helpers"

describe("context for drafting a commit message", () => {
  test("uses staged changes and recent subjects when something is staged", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n", "b.txt": "b\n" } })
    repo.commit("Second commit", { "a.txt": "a1\n" })
    repo.write("a.txt", "staged\n").git("add", "a.txt")
    repo.write("b.txt", "unstaged only\n")
    const context = await commitPromptContext(repo.dir)
    expect(context?.scope).toBe("staged")
    expect(context?.recent).toBe("Second commit\nInitial")
    expect(context?.stat).toContain("a.txt")
    expect(context?.stat).not.toContain("b.txt")
    expect(context?.diff).toContain("+staged")
    expect(context?.diff).not.toContain("unstaged only")
  })

  test("falls back to working-copy edits and lists untracked files", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.write("a.txt", "edited\n").write("new.txt", "n\n")
    const context = await commitPromptContext(repo.dir)
    expect(context).toEqual({
      scope: "working",
      recent: "Initial",
      stat: expect.stringContaining("a.txt"),
      diff: expect.stringContaining("+edited"),
    })
    expect(context?.stat).toEndWith("new file: new.txt")
  })

  test("untracked files alone are enough, listing at most forty", async () => {
    const repo = createRepo()
    for (let i = 0; i < 45; i++) repo.write(`new/${String(i).padStart(2, "0")}.txt`, "x\n")
    const context = await commitPromptContext(repo.dir)
    expect(context?.scope).toBe("working")
    expect(context?.diff).toBe("")
    const listed = context?.stat.split("\n") ?? []
    expect(listed).toHaveLength(40)
    expect(listed[0]).toBe("new file: new/00.txt")
  })

  test("file names outside ASCII are given as they are", async () => {
    const repo = createRepo({ files: { "größe.txt": "a\n" } })
    repo.write("größe.txt", "b\n").write("naïve.txt", "n\n")
    const working = await commitPromptContext(repo.dir)
    expect(working?.stat).toContain("größe.txt")
    expect(working?.stat).toEndWith("new file: naïve.txt")
    expect(working?.diff).toContain("+++ b/größe.txt")
    repo.git("add", "größe.txt")
    const staged = await commitPromptContext(repo.dir)
    expect(staged?.stat).toContain("größe.txt")
    expect(staged?.diff).toContain("+++ b/größe.txt")
  })

  test("the diff is cut to sixteen thousand characters", async () => {
    const repo = createRepo()
    repo.write("big.txt", lines(3000)).git("add", "big.txt")
    const context = await commitPromptContext(repo.dir)
    expect(context?.diff).toHaveLength(16_000)
  })

  test("a clean checkout has nothing to summarize", async () => {
    expect(await commitPromptContext(createRepo().dir)).toBeUndefined()
  })

  test("a repository with no commits yet has no recent subjects", async () => {
    const directory = tempDir("unborn")
    git(directory, "init", "-q", "-b", "main")
    openRepo(directory).write("first.txt", "1\n").git("add", "first.txt")
    expect(await commitPromptContext(directory)).toMatchObject({ scope: "staged", recent: "" })
    git(directory, "rm", "-q", "--cached", "first.txt")
    expect(await commitPromptContext(directory)).toMatchObject({
      scope: "working",
      recent: "",
      stat: "new file: first.txt",
    })
  })
})
