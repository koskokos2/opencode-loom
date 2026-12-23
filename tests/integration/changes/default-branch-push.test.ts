import { beforeAll, describe, expect, test } from "bun:test"
import { commitChanges, defaultBranchPush, shippingSnapshot, shipSnapshot } from "../../support/seams"
import { createRemotePair, git } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"
import { context, githubBare, githubRemotePair } from "../repository/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
const push = (directory: string) => host.rpc.gitPush({ directory, runID: "push" }) as Promise<GitResult>

/** A branch made from `origin/main`, which git sets up to track it, with a staged edit. */
const fromMain = () => {
  const pair = createRemotePair()
  pair.local.git("switch", "-q", "-c", "my-feature", "--track", "origin/main")
  pair.local.write("README.md", "feature\n").git("add", "README.md")
  return { ...pair, before: pair.local.head() }
}
const advice = 'Publish it under its own name first, with "git push -u origin my-feature".'

describe("a branch that tracks the default branch under another name", () => {
  test("isn't pushed", async () => {
    const { local, remote, before } = fromMain()
    local.commit("Feature")
    const result = await push(local.dir)
    expect(result.ok).toBe(false)
    expect(result.output).toContain("Nothing was pushed: my-feature tracks origin/main, the default branch.")
    expect(result.output).toContain(advice)
    expect(git(remote, "rev-parse", "main")).toBe(before)
  })

  test("isn't committed by Commit & Push or the rocket", async () => {
    const { local, remote, before } = fromMain()
    const { token } = (await shippingSnapshot(local.dir))!
    for (const result of [
      await commitChanges(local.dir, "Feature", true),
      await shipSnapshot(local.dir, "Feature", token),
    ]) {
      expect(result).toMatchObject({ ok: false, committed: false, pushed: false })
      expect(result.output).toContain(advice)
    }
    const draft = await host.rpc.gitDraftCommit({ directory: local.dir, shipping: true }, context())
    expect(draft).toMatchObject({ ok: false, message: "", output: expect.stringContaining(advice) })
    expect([local.head(), git(remote, "rev-parse", "main")]).toEqual([before, before])
    expect(await commitChanges(local.dir, "Feature")).toMatchObject({ ok: true, committed: true })
  })

  test("is recognised when the recorded default branch is missing or out of date", async () => {
    const { local, remote } = fromMain()
    local.commit("Feature")
    local.git("remote", "set-head", "origin", "--delete")
    expect((await push(local.dir)).ok).toBe(false)
    local.git("push", "-q", "origin", "HEAD~1:refs/heads/old")
    local.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/old")
    expect((await push(local.dir)).ok).toBe(false)
    expect(git(remote, "rev-parse", "main")).not.toBe(local.head())
  })

  test("is pushed after following the advice", async () => {
    const { local, remote } = fromMain()
    const head = local.commit("Feature")
    local.git("push", "-q", "-u", "origin", "my-feature")
    expect((await push(local.dir)).ok).toBe(true)
    expect(git(remote, "rev-parse", "my-feature")).toBe(head)
  })

  test("is pushed where git's settings send it elsewhere", async () => {
    const { local, remote, before } = fromMain()
    const head = local.commit("Feature")
    local.git("config", "push.default", "current")
    expect((await push(local.dir)).ok).toBe(true)
    expect([git(remote, "rev-parse", "my-feature"), git(remote, "rev-parse", "main")]).toEqual([head, before])
  })
})

test("a review branch of a fork's own default branch is still pushed there, by remote name or address", async () => {
  const { remote, local } = githubRemotePair("example/demo")
  const before = local.head()
  const fork = githubBare("contributor/demo")
  local.git("remote", "add", "fork", fork)
  local.git("push", "-q", "fork", "main")
  local.git("switch", "-q", "-c", "contributor/main", "--track", "fork/main")
  const first = local.commit("Review fix")
  expect((await push(local.dir)).ok).toBe(true)
  expect(git(fork, "rev-parse", "main")).toBe(first)
  local.git("config", "branch.contributor/main.remote", fork)
  const second = local.commit("Follow-up")
  expect((await push(local.dir)).ok).toBe(true)
  expect([git(fork, "rev-parse", "main"), git(remote, "rev-parse", "main")]).toEqual([second, before])
})

describe("a branch still called what the default branch was before a rename", () => {
  const renamed = () => {
    const pair = createRemotePair()
    pair.local.git("branch", "-m", "master")
    pair.local.commit("Work")
    return pair
  }

  test("is told to rename, which makes the push work", async () => {
    const { local, remote } = renamed()
    const result = await push(local.dir)
    expect(result.ok).toBe(false)
    expect(result.output).toContain('"git branch -m master main"')
    expect(result.output).not.toContain("git push -u")
    local.git("branch", "-m", "master", "main")
    expect((await push(local.dir)).ok).toBe(true)
    expect(git(remote, "rev-parse", "main")).toBe(local.head())
  })

  test("is told to merge when the new name is taken", async () => {
    const { local } = renamed()
    local.git("branch", "main", "origin/main")
    expect((await push(local.dir)).output).toContain("switch to main, merge master into it")
  })
})

test("a branch tracking what used to be the default branch is pushed", async () => {
  const { local, remote } = fromMain()
  const head = local.commit("Feature")
  local.git("push", "-q", "origin", "HEAD~1:refs/heads/next")
  git(remote, "symbolic-ref", "HEAD", "refs/heads/next")
  expect(local.git("symbolic-ref", "refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/main")
  expect((await push(local.dir)).ok).toBe(true)
  expect(git(remote, "rev-parse", "main")).toBe(head)
})

test("a fork's own default branch is recognised behind an SSH host alias", async () => {
  const { local } = fromMain()
  local.git("branch", "-m", "contributor/main")
  local.git("remote", "set-url", "origin", "git@work-alias:contributor/demo.git")
  // Answers for the alias, as the refusal would otherwise come from a failed connection.
  const { remote } = createRemotePair()
  local.git("config", "core.sshCommand", `sh -c 'git-upload-pack "${remote}"' --`)
  expect(local.git("ls-remote", "--symref", "origin", "HEAD")).toContain("ref: refs/heads/main")
  expect(await defaultBranchPush(local.dir)).toBeUndefined()
  local.git("branch", "-m", "my-feature")
  expect(await defaultBranchPush(local.dir)).toContain(advice)
})
