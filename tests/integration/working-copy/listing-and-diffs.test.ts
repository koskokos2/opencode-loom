import { beforeAll, describe, expect, test } from "bun:test"
import type { Changes, FileDiff, FileImage } from "../../support/seams"
import { createRepo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { pngBytes } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

describe("listing changes over RPC", () => {
  test("returns the working copy's changes and a version to poll with", async () => {
    const repo = createRepo()
    repo.write("README.md", "edited\n").write("new.txt", "n\n")
    const changes = (await host.rpc.gitChanges({ directory: repo.dir }, host.signal())) as Changes
    expect(changes.branch).toBe("main")
    expect(changes.files.map((file) => [file.path, file.unstaged])).toEqual([
      ["README.md", "M"],
      ["new.txt", "?"],
    ])
    const again = (await host.rpc.gitChanges({ directory: repo.dir, since: changes.version }, host.signal())) as Changes
    expect(again).toMatchObject({ unchanged: true, files: [], total: 2, version: changes.version })
  })

  test("a relative folder is refused", async () => {
    expect(() => host.rpc.gitChanges({ directory: "relative/repo" }, host.signal())).toThrow("Not an absolute path.")
  })
  test("equal line counts cannot hide a different staged blob, and wildcard filenames stage literally", async () => {
    const repo = createRepo()
    repo.write("a*.txt", "first\n").write("also.txt", "other\n")
    const directory = repo.dir
    await host.rpc.gitStage({ directory, paths: ["a*.txt"] }, host.signal())
    const initial = (await host.rpc.gitChanges({ directory }, host.signal())) as Changes
    expect(initial.files.filter((f) => f.staged).map((f) => f.path)).toEqual(["a*.txt"])
    repo.write("a*.txt", "second\n")
    await host.rpc.gitStage({ directory, paths: ["a*.txt"] }, host.signal())
    const next = (await host.rpc.gitChanges({ directory, since: initial.version }, host.signal())) as Changes
    expect(next.version).not.toBe(initial.version)
  })

  test("listing doesn't announce a change", async () => {
    const repo = createRepo()
    host.events.length = 0
    await host.rpc.gitChanges({ directory: repo.dir }, host.signal())
    expect(host.events).toEqual([])
  })
})

describe("file diffs over RPC", () => {
  test("returns the patch for the requested mode", async () => {
    const repo = createRepo({ files: { "a.txt": "a\n" } })
    repo.write("a.txt", "staged\n").git("add", "a.txt")
    repo.write("a.txt", "working\n")
    const input = { directory: repo.dir, path: "a.txt", untracked: false }
    const staged = (await host.rpc.gitFileDiff({ ...input, mode: "staged" }, host.signal())) as FileDiff
    const all = (await host.rpc.gitFileDiff(
      { ...input, mode: "all", ignoreWhitespace: true },
      host.signal(),
    )) as FileDiff
    expect(staged.patch).toContain("+staged")
    expect(all.patch).toContain("-a\n+working")
  })

  test("a range diff needs two commits", async () => {
    const repo = createRepo()
    const from = repo.head()
    const to = repo.commit("Edit", { "README.md": "edited\n" })
    const input = { directory: repo.dir, path: "README.md", untracked: false, mode: "range" }
    expect(((await host.rpc.gitFileDiff({ ...input, from, to }, host.signal())) as FileDiff).patch).toContain("+edited")
    await expect(host.rpc.gitFileDiff({ ...input, from }, host.signal())).rejects.toThrow("Invalid revision")
  })

  test("a relative folder is refused", async () => {
    const input = { directory: "repo", path: "a.txt", mode: "unstaged", untracked: false }
    expect(() => host.rpc.gitFileDiff(input, host.signal())).toThrow("Not an absolute path.")
  })
})

describe("image previews over RPC", () => {
  test("returns both sides of an edited image", async () => {
    const repo = createRepo()
    repo.write("logo.png", pngBytes(1)).commit("Add logo")
    repo.write("logo.png", pngBytes(2))
    const input = { directory: repo.dir, path: "logo.png", mode: "unstaged", untracked: false }
    const result = (await host.rpc.gitFileImage(input, host.signal())) as FileImage
    expect(result.old?.data).toBe(Buffer.from(pngBytes(1)).toString("base64"))
    expect(result.new?.data).toBe(Buffer.from(pngBytes(2)).toString("base64"))
  })

  test("a file that isn't an image is refused", async () => {
    const repo = createRepo()
    const input = { directory: repo.dir, path: "README.md", mode: "unstaged", untracked: false }
    await expect(host.rpc.gitFileImage(input, host.signal())).rejects.toThrow("Not an image")
  })

  test("a relative folder is refused", async () => {
    const input = { directory: "repo", path: "logo.png", mode: "unstaged", untracked: false }
    expect(() => host.rpc.gitFileImage(input, host.signal())).toThrow("Not an absolute path.")
  })
})
