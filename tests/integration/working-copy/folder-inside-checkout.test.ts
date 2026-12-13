import { beforeAll, expect, test } from "bun:test"
import type { Changes, FileDiff, GitResult } from "../../support/seams"
import { createRepo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { statusLines } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

test("from a folder inside a checkout, a listed file's diff shows and staging it works", async () => {
  const repo = createRepo({ files: { "README.md": "root\n", "pkg/a.txt": "one\n" } })
  repo.write("README.md", "root changed\n").write("pkg/a.txt", "two\n")
  const directory = repo.path("pkg")
  const changes = (await host.rpc.gitChanges({ directory }, host.signal())) as Changes
  expect(changes.files.map((file) => file.path).sort()).toEqual(["README.md", "pkg/a.txt"])
  for (const file of changes.files) {
    const diff = (await host.rpc.gitFileDiff(
      { directory, path: file.path, mode: "unstaged", untracked: false },
      host.signal(),
    )) as FileDiff
    expect(diff.patch).toContain("@@")
  }
  const staged = (await host.rpc.gitStage({ directory, paths: ["pkg/a.txt"] }, host.signal())) as GitResult
  expect(staged).toEqual({ ok: true, output: "" })
  expect(statusLines(repo.dir).sort()).toEqual([" M README.md", "M  pkg/a.txt"])
})
