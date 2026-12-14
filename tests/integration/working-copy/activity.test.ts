import { expect, test } from "bun:test"
import { createRemotePair, createRepo } from "../../support/git-fixture"
import { memoryStorage, startPlugin } from "../../support/plugin-host"
import { mergeActivity, type ActivityRow } from "../../support/seams"

test("switches at the same commit within one second retain reflog order and distinct destinations", () => {
  const first: ActivityRow = {
    directory: "repo",
    at: 1000,
    action: "switch",
    before: "abc",
    after: "abc",
    from: "main",
    to: "topic",
    duration: 0,
    ok: true,
    reflog: true,
  }
  const second = { ...first, from: "topic", to: "next" }
  const saved = { ...first, reflog: false, at: 1170, duration: 80 }
  expect(mergeActivity([saved], [second, first])).toMatchObject([second, saved])
})

test("activity includes earlier branch switches and commits without writing Git history to plugin storage", async () => {
  const repo = createRepo()
  const before = repo.head()
  repo.git("switch", "-c", "feature")
  const after = repo.commit("Improve search")
  const host = await startPlugin()
  const directory = repo.dir
  expect(await host.rpc.gitActivity({ directory })).toMatchObject({
    entries: [
      { action: "commit", subject: "Improve search", before, after, reflog: true },
      { action: "switch", from: "main", to: "feature", after: before },
      { action: "commit", subject: "Initial", after: before },
    ],
  })
  expect(host.storage.entries.size).toBe(0)
  repo.write("README.md", "new text\n").git("add", "README.md")
  await host.rpc.gitCommit({ directory, message: "Update the documentation" })
  expect(await host.rpc.gitActivity({ directory })).toMatchObject({
    entries: [
      { action: "commit", subject: "Update the documentation", to: "feature" },
      { action: "commit", after },
      { action: "switch" },
      { action: "commit", after: before },
    ],
  })
  expect(JSON.stringify([...host.storage.entries.values()])).not.toContain("Update the documentation")
})

test("a clone shows the checked out revision without exposing its remote URL", async () => {
  const { local, remote } = createRemotePair()
  const host = await startPlugin()
  const activity = await host.rpc.gitActivity({ directory: local.dir })
  expect(activity).toMatchObject({ entries: [{ action: "clone", after: local.head(), reflog: true }] })
  expect(JSON.stringify(activity)).not.toContain(remote)
})

test("a temporary storage failure keeps backups usable and refresh saves them alongside earlier history", async () => {
  const repo = createRepo()
  const directory = repo.dir
  const storage = memoryStorage()
  const host = await startPlugin({ storage })
  const discard = async (text: string) => {
    repo.write("README.md", text)
    await host.rpc.gitDiscardAll({ directory })
    return repo.git("rev-parse", "stash")
  }
  const earlier = await discard("earlier\n")
  const { get, set } = storage
  const offline = async () => {
    throw new Error("Unavailable")
  }
  storage.set = offline
  const latest = await discard("latest\n")
  expect(await host.rpc.gitActivity({ directory })).toMatchObject({ temporary: true })
  storage.get = offline
  storage.set = set
  expect(await host.rpc.gitInspectBackup({ directory, sha: latest })).toMatchObject({
    sections: [{ kind: "unstaged", patch: expect.stringContaining("+latest") }],
  })
  storage.get = get
  expect(await host.rpc.gitActivity({ directory })).not.toHaveProperty("temporary")
  const restarted = await startPlugin({ storage })
  for (const sha of [earlier, latest]) {
    expect(await restarted.rpc.gitInspectBackup({ directory, sha })).toHaveProperty("sections")
  }
})
