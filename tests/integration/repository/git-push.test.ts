import { afterEach, beforeAll, expect, test } from "bun:test"
import { git } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"
import { changedDirectories, githubBare, githubRemotePair, outputText, stateOf } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => {
  host.events.length = 0
})

const push = (directory: string, runID = "push") => host.rpc.gitPush({ directory, runID }) as Promise<GitResult>

test("pushes new commits to the upstream branch, streaming git's output", async () => {
  const { remote, local } = githubRemotePair()
  const head = local.commit("Local")
  const result = await push(local.dir, "run-1")
  expect(result.ok).toBe(true)
  expect(git(remote, "rev-parse", "main")).toBe(head)
  expect(outputText(host.events, "run-1")).toBe(result.output)
  expect(changedDirectories(host.events)).toEqual([local.dir])
})

test("a new branch pushed with automatic upstream setup gets its upstream", async () => {
  const { remote, local } = githubRemotePair()
  local.git("config", "push.autoSetupRemote", "true")
  local.git("switch", "-q", "-c", "feature")
  const head = local.commit("Feature")
  const result = await push(local.dir)
  expect(result.ok).toBe(true)
  expect(git(remote, "rev-parse", "feature")).toBe(head)
  expect(await stateOf(host, local.dir)).toMatchObject({ upstream: "origin/feature", ahead: 0, behind: 0 })
})

test("a new branch without an upstream fails with git's advice", async () => {
  const { local } = githubRemotePair()
  local.git("switch", "-q", "-c", "feature")
  const result = await push(local.dir)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("has no upstream branch")
})

test("a push the remote rejects as non-fast-forward fails and leaves the remote alone", async () => {
  const { remote, upstream, local } = githubRemotePair()
  upstream.commit("Remote")
  upstream.git("push", "-q")
  local.commit("Local")
  const result = await push(local.dir)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("rejected")
  expect(git(remote, "rev-parse", "main")).toBe(upstream.head())
})

test("a branch tracking a differently named remote branch pushes to that branch", async () => {
  const { remote, upstream, local } = githubRemotePair()
  upstream.git("switch", "-q", "-c", "fix")
  upstream.commit("Fix")
  upstream.git("push", "-q", "origin", "fix")
  local.git("fetch", "-q")
  local.git("switch", "-q", "-c", "review-fix", "--track", "origin/fix")
  const head = local.commit("Review follow-up")
  expect((await push(local.dir)).ok).toBe(true)
  expect(git(remote, "rev-parse", "fix")).toBe(head)
  expect(() => git(remote, "rev-parse", "--verify", "review-fix")).toThrow()
})

test("fork review pushes target the fork and never fall back to origin on denial", async () => {
  const { remote, local } = githubRemotePair("example/demo")
  const fork = githubBare("contributor/demo")
  const origin = git(remote, "show-ref")
  local.git("remote", "add", "fork", fork)
  local.git("push", "-q", "fork", "main:test")
  local.git("switch", "-q", "-c", "contributor/test", "--track", "fork/test")
  const first = local.commit("Review fix")
  expect((await push(local.dir)).ok).toBe(true)
  expect(git(fork, "rev-parse", "test")).toBe(first)
  git(fork, "config", "receive.hideRefs", "refs/heads/test")
  local.commit("Follow-up")
  expect(await push(local.dir)).toMatchObject({ ok: false, output: expect.stringContaining("rejected") })
  expect(git(fork, "rev-parse", "test")).toBe(first)
  expect(git(remote, "show-ref")).toBe(origin)
})

test("refuses a relative folder", async () => {
  expect(await push("relative/folder")).toEqual({ ok: false, output: "Not an absolute path." })
})
