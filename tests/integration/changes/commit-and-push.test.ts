import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { COMMIT_TIMEOUT_MS, commitChanges, pushArgs, shippingSnapshot, shipSnapshot } from "../../support/seams"
import { createRemotePair, createRepo, git } from "../../support/git-fixture"
import { installHook, statusLines } from "./helpers"

describe("committing", () => {
  test("commits what is staged with the trimmed message", async () => {
    const repo = createRepo()
    repo.write("README.md", "staged\n").git("add", "README.md")
    repo.write("other.txt", "untracked\n")
    expect(await commitChanges(repo.dir, "  Update the readme\n\nWith a body.\n  ")).toEqual({
      ok: true,
      committed: true,
      pushed: false,
      output: "",
    })
    expect(repo.git("log", "-1", "--format=%B")).toBe("Update the readme\n\nWith a body.")
    expect(repo.git("status", "--porcelain")).toBe("?? other.txt")
  })

  test("a blank message is refused before running git", async () => {
    const repo = createRepo()
    const head = repo.head()
    repo.write("README.md", "staged\n").git("add", "README.md")
    expect(await commitChanges(repo.dir, " \n ")).toEqual({
      ok: false,
      committed: false,
      pushed: false,
      output: "Commit message is required",
    })
    expect(repo.head()).toBe(head)
  })

  test("nothing staged reports git's explanation", async () => {
    const repo = createRepo()
    const result = await commitChanges(repo.dir, "Empty")
    expect(result).toMatchObject({ ok: false, committed: false, pushed: false })
    expect(result.output).toContain("nothing to commit")
  })

  test("a failing commit hook stops the commit and its message is reported", async () => {
    const repo = createRepo()
    installHook(repo, "pre-commit", 'echo "lint failed: missing semicolon" >&2\nexit 1')
    const head = repo.head()
    repo.write("README.md", "staged\n").git("add", "README.md")
    const result = await commitChanges(repo.dir, "Blocked", true)
    expect(result).toEqual({ ok: false, committed: false, pushed: false, output: "lint failed: missing semicolon" })
    expect(repo.head()).toBe(head)
  })

  test("commits and pushes to the tracked branch", async () => {
    const { local, remote } = createRemotePair()
    local.write("README.md", "pushed\n").git("add", "README.md")
    expect(await commitChanges(local.dir, "Push me", true)).toEqual({
      ok: true,
      committed: true,
      pushed: true,
      output: "",
    })
    expect(git(remote, "rev-parse", "main")).toBe(local.head())
  })

  test("a rejected push still reports the commit", async () => {
    const { local, upstream, remote } = createRemotePair()
    upstream.commit("Elsewhere", { "other.txt": "x\n" })
    upstream.git("push", "-q")
    local.write("README.md", "local\n").git("add", "README.md")
    const result = await commitChanges(local.dir, "Diverged", true)
    expect(result).toMatchObject({ ok: false, committed: true, pushed: false })
    expect(result.output).toContain("rejected")
    expect(local.git("log", "-1", "--format=%s")).toBe("Diverged")
    expect(git(remote, "rev-parse", "main")).toBe(upstream.head())
  })

  test("a branch with no upstream commits but can't push", async () => {
    const { local } = createRemotePair()
    local.git("switch", "-q", "-c", "topic")
    local.write("README.md", "topic\n").git("add", "README.md")
    const result = await commitChanges(local.dir, "Topic work", true)
    expect(result).toMatchObject({ ok: false, committed: true, pushed: false })
    expect(result.output).toContain("no upstream branch")
  })

  test("a branch tracking a differently named remote branch pushes there", async () => {
    const { local, remote } = createRemotePair()
    local.git("push", "-q", "origin", "main:review/topic")
    local.git("switch", "-q", "-c", "topic", "--track", "origin/review/topic")
    local.write("README.md", "review\n").git("add", "README.md")
    expect((await commitChanges(local.dir, "Review fix", true)).pushed).toBe(true)
    expect(git(remote, "rev-parse", "review/topic")).toBe(local.head())
    expect(git(remote, "branch", "--list", "topic")).toBe("")
  })
})

describe("push arguments", () => {
  const upgraded = ["-c", "push.default=upstream", "push"]

  test("a branch tracking the same name uses a plain push", async () => {
    const { local } = createRemotePair()
    expect(await pushArgs(local.dir)).toEqual(["push"])
  })

  test("a branch with no upstream or a detached HEAD uses a plain push", async () => {
    const repo = createRepo()
    expect(await pushArgs(repo.dir)).toEqual(["push"])
    repo.git("switch", "-q", "--detach")
    expect(await pushArgs(repo.dir)).toEqual(["push"])
  })

  test("a branch tracking a differently named branch pushes to its upstream", async () => {
    const repo = createRepo()
    repo.git("config", "branch.main.remote", "origin")
    repo.git("config", "branch.main.merge", "refs/heads/feature")
    expect(await pushArgs(repo.dir)).toEqual(upgraded)
    repo.git("config", "push.default", "simple")
    expect(await pushArgs(repo.dir)).toEqual(upgraded)
    repo.git("config", "remote.pushDefault", "origin")
    expect(await pushArgs(repo.dir)).toEqual(upgraded)
  })

  test.each([
    ["an explicit push.default", ["push.default", "current"]],
    ["a separate push remote for the branch", ["branch.main.pushRemote", "fork"]],
    ["a separate default push remote", ["remote.pushDefault", "fork"]],
  ])("%s keeps git's own choice", async (_label, [key, value]) => {
    const repo = createRepo()
    repo.git("config", "branch.main.remote", "origin")
    repo.git("config", "branch.main.merge", "refs/heads/feature")
    repo.git("config", key, value)
    expect(await pushArgs(repo.dir)).toEqual(["push"])
  })

  test("a branch tracking a local branch or a non-branch ref uses a plain push", async () => {
    const repo = createRepo()
    repo.git("config", "branch.main.remote", ".")
    repo.git("config", "branch.main.merge", "refs/heads/other")
    expect(await pushArgs(repo.dir)).toEqual(["push"])
    repo.git("config", "branch.main.remote", "origin")
    repo.git("config", "branch.main.merge", "refs/tags/v1")
    expect(await pushArgs(repo.dir)).toEqual(["push"])
  })
})

describe("running out of time", () => {
  test("a commit and a push each get five minutes", () => {
    expect(COMMIT_TIMEOUT_MS).toBe(5 * 60_000)
  })

  test("a slow commit hook says the commit timed out and leaves nothing committed or locked", async () => {
    const repo = createRepo()
    installHook(repo, "pre-commit", 'echo "checking" >&2\nsleep 5')
    const head = repo.head()
    repo.write("README.md", "staged\n").git("add", "README.md")
    const result = await commitChanges(repo.dir, "Slow", true, 1000)
    expect(result).toEqual({
      ok: false,
      committed: false,
      pushed: false,
      output: "error: The commit timed out after 1 second.\nchecking",
    })
    expect(repo.head()).toBe(head)
    expect(existsSync(repo.path(".git/index.lock"))).toBe(false)
    expect(statusLines(repo.dir)).toEqual(["M  README.md"])
  })

  test("a commit whose later hook runs out of time still counts as made", async () => {
    const repo = createRepo()
    installHook(repo, "post-commit", "sleep 5")
    repo.write("README.md", "staged\n").git("add", "README.md")
    expect(await commitChanges(repo.dir, "Made", false, 1000)).toMatchObject({ ok: true, committed: true })
    expect(repo.git("log", "-1", "--format=%s")).toBe("Made")
  })

  test("a slow push says the push timed out after the commit succeeded", async () => {
    const { local, remote } = createRemotePair()
    installHook(local, "pre-push", "sleep 5")
    const before = git(remote, "rev-parse", "main")
    local.write("README.md", "pushed\n").git("add", "README.md")
    expect(await commitChanges(local.dir, "Push me", true, 1500)).toEqual({
      ok: false,
      committed: true,
      pushed: false,
      output: "error: The push timed out after 2 seconds.",
    })
    expect(git(remote, "rev-parse", "main")).toBe(before)
  })

  test("the rocket reports a slow hook the same way and leaves the branch alone", async () => {
    const { local } = createRemotePair()
    installHook(local, "pre-commit", "sleep 5")
    const head = local.head()
    local.write("README.md", "shipped\n").git("add", "README.md")
    const point = await shippingSnapshot(local.dir)
    expect(await shipSnapshot(local.dir, "Ship", point!.token, 1000)).toEqual({
      ok: false,
      committed: false,
      pushed: false,
      output: "error: The commit timed out after 1 second.",
    })
    expect(local.head()).toBe(head)
  })
})
