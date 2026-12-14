import { beforeAll, beforeEach, expect, test } from "bun:test"
import { basename } from "node:path"
import type { GitResult } from "../../support/seams"
import { createRepo, openRepo, tempDir } from "../../support/git-fixture"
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

test("linked worktrees share the stash stack but cannot inspect or apply one another's backups", async () => {
  const repo = createRepo()
  const sibling = tempDir()
  repo.git("worktree", "add", "--detach", sibling, "HEAD")
  repo.write("README.md", "from main\n")
  const { stashBackup: sha } = (await host.rpc.gitDiscardAll({ directory: repo.dir })) as GitResult
  if (!sha) throw new Error("Expected a backup")
  expect(openRepo(sibling).git("rev-parse", "stash")).toBe(sha)
  const activity = await host.rpc.gitActivity({ directory: sibling })
  expect(activity).toMatchObject({
    entries: expect.arrayContaining([expect.objectContaining({ reflog: true, after: repo.head() })]),
  })
  expect(JSON.stringify(activity)).not.toContain(sha)
  await expect(host.rpc.gitInspectBackup({ directory: sibling, sha })).rejects.toThrow("Backup no longer available")
  expect(await host.rpc.gitRestoreBackup({ directory: sibling, sha, separate: false })).toMatchObject({ ok: false })
  expect(statusLines(sibling)).toEqual([])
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

test("activity survives restart and restores the original index, edits and untracked files by stash id", async () => {
  const repo = createRepo()
  const directory = repo.dir
  repo.write("README.md", "staged\n").git("add", "README.md")
  repo.write("README.md", "unstaged\n").write("new.txt", "private contents\n")
  const { stashBackup: sha } = (await host.rpc.gitDiscardAll({ directory })) as GitResult
  if (!sha) throw new Error("Expected a backup")
  const next = await startPlugin({ storage: host.storage })
  const activity = await next.rpc.gitActivity({ directory })
  expect(activity).toMatchObject({
    entries: expect.arrayContaining([expect.objectContaining({ action: "discard", backup: sha, available: true })]),
  })
  expect(JSON.stringify(activity)).not.toContain("private contents")
  expect(await next.rpc.gitInspectBackup({ directory, sha })).toMatchObject({
    sections: [
      { kind: "staged", files: ["M\tREADME.md"], patch: expect.stringContaining("+staged") },
      { kind: "unstaged", files: ["M\tREADME.md"], patch: expect.stringContaining("+unstaged") },
      { kind: "untracked", files: ["A\tnew.txt"], patch: expect.stringContaining("+private contents") },
    ],
  })
  expect(await next.rpc.gitRestoreBackup({ directory, sha, separate: false })).toMatchObject({ ok: true })
  expect(repo.git("show", ":README.md")).toBe("staged")
  expect(repo.read("README.md")).toBe("unstaged\n")
  expect(repo.read("new.txt")).toBe("private contents\n")
  expect(repo.git("rev-parse", "stash")).toBe(sha)
})

test("preview shows both sides of an edit undone only in the working tree", async () => {
  const repo = createRepo()
  const original = repo.read("README.md")
  repo.write("README.md", "staged version\n").git("add", "README.md")
  repo.write("README.md", original).write("other.txt", "keep\n")
  const directory = repo.dir
  const { stashBackup: sha } = (await host.rpc.gitDiscardAll({ directory })) as GitResult
  if (!sha) throw new Error("Expected a backup")
  expect(await host.rpc.gitInspectBackup({ directory, sha })).toMatchObject({
    sections: [
      { kind: "staged", patch: expect.stringContaining("+staged version") },
      { kind: "unstaged", patch: expect.stringContaining("-staged version") },
      { kind: "untracked", files: ["A\tother.txt"] },
    ],
  })
})

test("rechecks dirty state and stash membership at restore time and can recover separately", async () => {
  const repo = createRepo()
  const directory = repo.dir
  repo.write("README.md", "old work\n")
  const { stashBackup: sha } = (await host.rpc.gitDiscardAll({ directory })) as GitResult
  await host.rpc.gitInspectBackup({ directory, sha })
  repo.write("README.md", "new work\n")
  expect(await host.rpc.gitRestoreBackup({ directory, sha, separate: false })).toMatchObject({ ok: false })
  const recovered = (await host.rpc.gitRestoreBackup({ directory, sha, separate: true })) as GitResult
  expect(recovered.ok).toBe(true)
  expect(openRepo(recovered.output).read("README.md")).toBe("old work\n")
  expect(repo.read("README.md")).toBe("new work\n")
  repo.git("stash", "drop")
  expect(await host.rpc.gitRestoreBackup({ directory, sha, separate: true })).toMatchObject({ ok: false })
  expect(JSON.stringify(await host.rpc.gitActivity({ directory }))).toContain('"available":false')
})
