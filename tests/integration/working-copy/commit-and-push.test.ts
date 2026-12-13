import { beforeAll, beforeEach, expect, test } from "bun:test"
import type { CommitResult } from "../../support/seams"
import { createRemotePair, createRepo, git } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { installHook } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
beforeEach(() => {
  host.events.length = 0
})

test("a commit announces the change", async () => {
  const repo = createRepo()
  repo.write("README.md", "edited\n").git("add", "README.md")
  expect(await host.rpc.gitCommit({ directory: repo.dir, message: "Edit readme" })).toEqual({
    ok: true,
    committed: true,
    pushed: false,
    output: "",
  })
  expect(repo.git("log", "-1", "--format=%s")).toBe("Edit readme")
  expect(host.events).toEqual([{ event: "changed", data: { directory: repo.dir } }])
})

test("a commit can be pushed to the tracked branch", async () => {
  const { local, remote } = createRemotePair()
  local.write("README.md", "edited\n").git("add", "README.md")
  const result = (await host.rpc.gitCommit({ directory: local.dir, message: "Ship it", push: true })) as CommitResult
  expect(result).toEqual({ ok: true, committed: true, pushed: true, output: "" })
  expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("Ship it")
})

test("a rejected push reports the commit and still announces it", async () => {
  const { local, upstream } = createRemotePair()
  upstream.commit("Elsewhere", { "other.txt": "x\n" })
  upstream.git("push", "-q")
  local.write("README.md", "edited\n").git("add", "README.md")
  const result = (await host.rpc.gitCommit({ directory: local.dir, message: "Late", push: true })) as CommitResult
  expect(result).toMatchObject({ ok: false, committed: true, pushed: false })
  expect(host.events).toEqual([{ event: "changed", data: { directory: local.dir } }])
})

test("a failing pre-commit hook blocks the commit without announcing a change", async () => {
  const repo = createRepo()
  installHook(repo, "pre-commit", 'echo "tests must pass" >&2\nexit 1')
  repo.write("README.md", "edited\n").git("add", "README.md")
  expect(await host.rpc.gitCommit({ directory: repo.dir, message: "Blocked" })).toEqual({
    ok: false,
    committed: false,
    pushed: false,
    output: "tests must pass",
  })
  expect(host.events).toEqual([])
})

test("a commit waits for staging queued before it", async () => {
  const repo = createRepo()
  repo.write("README.md", "edited\n").write("new.txt", "n\n")
  const [, committed] = await Promise.all([
    host.rpc.gitStage({ directory: repo.dir, paths: ["README.md", "new.txt"] }),
    host.rpc.gitCommit({ directory: repo.dir, message: "Both files" }),
  ])
  expect((committed as CommitResult).committed).toBe(true)
  expect(repo.git("show", "--name-only", "--format=", "HEAD").split("\n")).toEqual(["README.md", "new.txt"])
})

test("a blank message or relative folder is refused", async () => {
  const repo = createRepo()
  expect(await host.rpc.gitCommit({ directory: repo.dir, message: "  " })).toEqual({
    ok: false,
    committed: false,
    pushed: false,
    output: "Commit message is required",
  })
  expect(await host.rpc.gitCommit({ directory: "repo", message: "Hi" })).toEqual({
    ok: false,
    committed: false,
    pushed: false,
    output: "Not an absolute path.",
  })
  expect(host.events).toEqual([])
})
