import { beforeAll, beforeEach, expect, test } from "bun:test"
import { basename } from "node:path"
import type { GitResult } from "../../support/seams"
import { createRepo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { startConflict, statusLines } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
beforeEach(() => {
  host.events.length = 0
})

test("discarding everything leaves a uniquely named backup stash and announces the change", async () => {
  const repo = createRepo()
  repo.write("README.md", "edited\n").write("new.txt", "n\n")
  const result = (await host.rpc.gitDiscardAll({ directory: repo.dir })) as GitResult
  expect(result.ok).toBe(true)
  expect(statusLines(repo.dir)).toEqual([])
  expect(result.stashBackup).toBe(repo.git("rev-parse", "stash@{0}"))
  const message = repo.git("log", "-1", "-g", "--format=%gs", "refs/stash")
  expect(message).toMatch(
    new RegExp(`^On main: Loom discard in ${basename(repo.dir)} \\([0-9a-f]{8}-[0-9a-f-]{27}\\)$`),
  )
  expect(host.events).toEqual([{ event: "changed", data: { directory: repo.dir } }])
})

test("two discards make two distinct backups", async () => {
  const repo = createRepo()
  repo.write("README.md", "one\n")
  const first = (await host.rpc.gitDiscardAll({ directory: repo.dir })) as GitResult
  repo.write("README.md", "two\n")
  const second = (await host.rpc.gitDiscardAll({ directory: repo.dir })) as GitResult
  expect(repo.git("stash", "list", "--format=%H").split("\n")).toEqual([second.stashBackup!, first.stashBackup!])
})

test("discarding during a merge is refused", async () => {
  const repo = createRepo()
  startConflict(repo)
  expect(await host.rpc.gitDiscardAll({ directory: repo.dir })).toEqual({
    ok: false,
    output: "Finish or abort the merge first.",
  })
  expect(repo.git("stash", "list")).toBe("")
})
