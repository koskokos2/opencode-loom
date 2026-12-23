import { afterEach, beforeAll, expect, test } from "bun:test"
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Repo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { type GitResult, retryRefClash } from "../../support/seams"
import { githubRemotePair, outputText, waitFor } from "./helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => {
  host.events.length = 0
})

const RETRIED = "Git's branch records are locked or just changed, often by another fetch. Trying again."

/**
 * Makes `local`'s next fetch lose to another one: the remote holds back its answer until a second fetch, started once
 * the first has read its refs, has updated them. Returns whether that happened.
 */
function clashOnce(local: Repo) {
  const folder = tempDir("clash")
  const script = (name: string, text: string) => {
    writeFileSync(join(folder, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
    return join(folder, name)
  }
  const done = join(folder, "done")
  const hook = script(
    "hook.sh",
    `if [ ! -e '${done}' ]; then
  (unset GIT_DIR; git -C '${local.dir}' fetch --quiet --no-write-fetch-head --upload-pack git-upload-pack origin) </dev/null >&2 &&
    touch '${done}'
fi
exec "$@"`,
  )
  local.git(
    "config",
    "remote.origin.uploadpack",
    script("serve.sh", `git -c uploadpack.packObjectsHook='${hook}' upload-pack "$@"`),
  )
  return () => existsSync(done)
}

/** A checkout whose remote has news on `main` and `other`. */
function behindRemote() {
  const pair = githubRemotePair()
  pair.upstream.git("push", "-q", "origin", "main:other")
  pair.local.git("fetch", "-q")
  const target = pair.upstream.commit("Remote change", { "new.txt": "new\n" })
  pair.upstream.git("push", "-q", "origin", "main", "main:other")
  return { ...pair, target }
}

const pull = (directory: string, runID: string, stash = false) =>
  host.rpc.gitPull({ directory, runID, stash }) as Promise<GitResult>

test("a pull goes on when a background fetch updates the same branches first", async () => {
  const { local, target } = behindRemote()
  const clashed = clashOnce(local)
  const result = await pull(local.dir, "plain")
  expect(clashed()).toBe(true)
  expect(outputText(host.events, "plain")).toContain(RETRIED)
  expect(result).toMatchObject({ ok: true })
  expect(result.output).not.toContain("cannot lock ref")
  expect(local.head()).toBe(target)
})

test("a pull that stashes goes on too, and reapplies the edits", async () => {
  const { local, target } = behindRemote()
  local.write("README.md", "edited\n")
  const clashed = clashOnce(local)
  expect(await pull(local.dir, "stash", true)).toMatchObject({ ok: true })
  expect(clashed()).toBe(true)
  expect(local.head()).toBe(target)
  expect(local.read("README.md")).toBe("edited\n")
})

test("git's own pull is run again as well", async () => {
  const { local, target } = behindRemote()
  // Loom leaves a branch that merges two others to git.
  local.git("config", "--add", "branch.main.merge", "refs/heads/other")
  local.git("config", "pull.rebase", "false")
  const clashed = clashOnce(local)
  expect(await pull(local.dir, "own")).toMatchObject({ ok: true })
  expect(clashed()).toBe(true)
  expect(outputText(host.events, "own")).toContain(RETRIED)
  expect(local.git("merge-base", "HEAD", target)).toBe(target)
})

test("a background fetch that loses still reports the folder", async () => {
  const { local, target } = behindRemote()
  const clashed = clashOnce(local)
  await host.rpc.gitFetch({ directories: [local.dir] })
  await waitFor(() => host.events.some((event) => event.event === "fetched"))
  expect(clashed()).toBe(true)
  expect(local.git("rev-parse", "origin/main")).toBe(target)
})

test("fetching a pull request's base goes on when that branch was just updated", async () => {
  const { upstream, local, target } = behindRemote()
  upstream.git("push", "-q", "origin", "HEAD:refs/pull/7/head")
  const clashed = clashOnce(local)
  const input = { directory: local.dir, repo: "acme/web", number: 7, base: "other", baseSha: target }
  expect(await host.rpc.gitFetchPr(input)).toEqual({ ok: true, head: target })
  expect(clashed()).toBe(true)
})

test.each([
  "fatal: couldn't find remote ref refs/heads/gone",
  "error: cannot lock ref 'refs/remotes/origin/a/b': 'refs/remotes/origin/a' exists; cannot create 'refs/remotes/origin/a/b'",
  "fatal: Unable to create '/repo/.git/index.lock': File exists.",
])("a failure another try can't fix is reported at once: %s", async (output) => {
  let runs = 0
  const task = async () => ({ ok: false, output, run: ++runs })
  expect(await retryRefClash(task, ({ ok }) => !ok)).toEqual({ ok: false, output, run: 1 })
})
