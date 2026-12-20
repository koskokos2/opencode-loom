import { beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import type { GitResult } from "../../support/seams"
import { createRepo, openRepo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { lines, statusLines } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
beforeEach(() => {
  host.events.length = 0
})

const changedEvents = (directory: string) =>
  host.events.filter(
    (entry) => entry.event === "changed" && (entry.data as { directory: string }).directory === directory,
  )

describe("staging over RPC", () => {
  test("stages and unstages files and announces each change", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n").write("new.txt", "n\n")
    expect(await host.rpc.gitStage({ directory: repo.dir, paths: ["README.md", "new.txt"] })).toEqual({
      ok: true,
      output: "",
    })
    expect(statusLines(repo.dir)).toEqual(["M  README.md", "A  new.txt"])
    expect(await host.rpc.gitUnstage({ directory: repo.dir, paths: ["new.txt"] })).toEqual({ ok: true, output: "" })
    expect(statusLines(repo.dir)).toEqual(["M  README.md", "?? new.txt"])
    expect(changedEvents(repo.dir)).toHaveLength(2)
  })

  test("a failed action still announces a change", async () => {
    const repo = createRepo()
    const result = (await host.rpc.gitStage({ directory: repo.dir, paths: ["../outside"] })) as GitResult
    expect(result).toEqual({ ok: false, output: "Invalid path" })
    expect(changedEvents(repo.dir)).toHaveLength(1)
  })

  test("one bulk index update stages and unstages only the literal selection", async () => {
    const repo = createRepo()
    const paths = Array.from({ length: 1075 }, (_, i) => `docs/${i}-${"long-name-".repeat(10)}.txt`)
    paths.push("tools/a*.txt", "tools/line\nbreak.txt", "-leading-option")
    repo.write("tools/another.txt", "leave alone")
    for (const path of paths) repo.write(path, "example\n")
    const selected = { directory: repo.dir, paths }
    expect(await host.rpc.gitStage(selected)).toMatchObject({ ok: true })
    const staged = repo.git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean)
    expect(staged.sort()).toEqual([...paths].sort())
    expect(await host.rpc.gitUnstage(selected)).toMatchObject({ ok: true })
    expect(repo.git("diff", "--cached", "--name-only")).toBe("")
    expect(repo.read("tools/a*.txt")).toBe("example\n")
    expect(changedEvents(repo.dir)).toHaveLength(2)
  })

  test("bulk unstage before the first commit keeps working files", async () => {
    const repo = openRepo(tempDir())
    repo.git("init", "-q")
    const paths = Array.from({ length: 201 }, (_, i) => `file-${i}.txt`)
    for (const path of paths) repo.write(path, "new\n")
    const input = { directory: repo.dir, paths }
    expect(await host.rpc.gitStage(input)).toMatchObject({ ok: true })
    expect(await host.rpc.gitUnstage(input)).toMatchObject({ ok: true })
    expect(repo.git("ls-files")).toBe("")
    expect(repo.read(paths[200])).toBe("new\n")
  })

  test("invalid entries late in a large selection cannot leave earlier files staged", async () => {
    const repo = createRepo()
    const paths = Array.from({ length: 405 }, (_, i) => `entry-${i}.txt`)
    for (const path of paths) repo.write(path, "new\n")
    for (const invalid of ["missing.txt", "entry-0.txt\0entry-1.txt"]) {
      expect(await host.rpc.gitStage({ directory: repo.dir, paths: [...paths, invalid] })).toMatchObject({ ok: false })
      expect(repo.git("diff", "--cached", "--name-only")).toBe("")
    }
  })

  test("rapid toggles run one at a time in the order they were made", async () => {
    const repo = createRepo()
    const paths = Array.from({ length: 30 }, (_, i) => `file-${i}.txt`)
    for (const path of paths) repo.write(path, "x\n")
    const finished: number[] = []
    const calls = Array.from({ length: 12 }, (_, i) => {
      const run = i % 2 === 0 ? host.rpc.gitStage : host.rpc.gitUnstage
      return (run({ directory: repo.dir, paths }) as Promise<GitResult>).then((result) => {
        finished.push(i)
        return result
      })
    })
    const results = await Promise.all(calls)
    expect(results.every((result) => result.ok)).toBe(true)
    expect(finished).toEqual([...finished].sort((a, b) => a - b))
    expect(statusLines(repo.dir).every((line) => line.startsWith("??"))).toBe(true)
    expect(changedEvents(repo.dir)).toHaveLength(12)
  })

  test("a failing action doesn't hold up the ones queued after it", async () => {
    const repo = createRepo()
    repo.write("ok.txt", "x\n")
    const [failed, staged] = (await Promise.all([
      host.rpc.gitStage({ directory: repo.dir, paths: ["missing.txt"] }),
      host.rpc.gitStage({ directory: repo.dir, paths: ["ok.txt"] }),
    ])) as GitResult[]
    expect(failed.ok).toBe(false)
    expect(staged.ok).toBe(true)
    expect(statusLines(repo.dir)).toEqual(["A  ok.txt"])
  })

  test("a relative folder is refused without announcing a change", async () => {
    const refused = { ok: false, output: "Not an absolute path." }
    expect(await host.rpc.gitStage({ directory: "repo", paths: ["a"] })).toEqual(refused)
    expect(await host.rpc.gitUnstage({ directory: "repo", paths: ["a"] })).toEqual(refused)
    expect(await host.rpc.gitRevert({ directory: "repo", tracked: ["a"], untracked: [] })).toEqual(refused)
    expect(await host.rpc.gitApplyPatch({ directory: "repo", patch: "x", target: "stage" })).toEqual(refused)
    expect(await host.rpc.gitDiscardAll({ directory: "repo" })).toEqual(refused)
    expect(host.events).toEqual([])
  })
})

describe("reverting over RPC", () => {
  test("restores tracked files, deletes untracked ones and announces the change", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n").write("new.txt", "n\n")
    expect(await host.rpc.gitRevert({ directory: repo.dir, tracked: ["README.md"], untracked: ["new.txt"] })).toEqual({
      ok: true,
      output: "",
    })
    expect(repo.read("README.md")).toBe("# Fixture\n")
    expect(existsSync(repo.path("new.txt"))).toBe(false)
    expect(changedEvents(repo.dir)).toHaveLength(1)
  })
})

describe("partial patches over RPC", () => {
  const original = lines(30)
  const edited = original.replace("line 2\n", "line two\n").replace("line 28\n", "line twenty-eight\n")
  const firstHunk = (patch: string) => {
    const [header, ...hunks] = patch.split(/\n(?=@@)/)
    return `${header}\n${hunks[0]}\n`
  }

  test("stages, unstages and discards one hunk at a time", async () => {
    const repo = createRepo({ files: { "notes.txt": original } })
    repo.write("notes.txt", edited)
    const patch = firstHunk(repo.git("diff", "--no-color"))
    expect(await host.rpc.gitApplyPatch({ directory: repo.dir, patch, target: "stage" })).toEqual({
      ok: true,
      output: "",
    })
    expect(repo.git("diff", "--cached", "--stat")).toContain("1 insertion(+), 1 deletion(-)")
    expect(await host.rpc.gitApplyPatch({ directory: repo.dir, patch, target: "unstage" })).toEqual({
      ok: true,
      output: "",
    })
    expect(repo.git("diff", "--cached")).toBe("")
    expect(await host.rpc.gitApplyPatch({ directory: repo.dir, patch, target: "discard" })).toEqual({
      ok: true,
      output: "",
    })
    expect(repo.read("notes.txt")).toBe(original.replace("line 28\n", "line twenty-eight\n"))
    expect(changedEvents(repo.dir)).toHaveLength(3)
  })

  test("an empty patch is refused", async () => {
    const repo = createRepo()
    expect(await host.rpc.gitApplyPatch({ directory: repo.dir, patch: "", target: "stage" })).toEqual({
      ok: false,
      output: "Empty patch",
    })
  })
})
