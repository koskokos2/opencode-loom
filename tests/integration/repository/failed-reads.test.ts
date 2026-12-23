import { afterEach, beforeAll, expect, setSystemTime, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { compareFork } from "../../../src/git/status"
import { createRepo, type Repo, tempDir } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { lfsObjects, type RepoHealth } from "../../support/seams"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})
afterEach(() => void setSystemTime())

/** Runs `read` while git can't read the repository's settings, so each of its commands fails without an answer. */
async function whileUnreadable<T>(repo: Repo, read: () => Promise<T>) {
  chmodSync(repo.path(".git/config"), 0o000)
  try {
    return await read()
  } finally {
    chmodSync(repo.path(".git/config"), 0o644)
  }
}
const later = (seconds: number) => setSystemTime(new Date(Date.now() + seconds * 1_000))
const state = (repo: Repo, upstream?: string) => ({
  ...{ directory: repo.dir, branch: "main", head: repo.head(), changes: 0, unstaged: 0, watched: false },
  ...(upstream ? { upstream } : {}),
})
const { signal } = new AbortController()

test("the folder of LFS files is looked up again after git failed", async () => {
  const repo = createRepo()
  expect(await whileUnreadable(repo, () => lfsObjects(repo.dir))).toBeUndefined()
  expect(await lfsObjects(repo.dir)).toBe(repo.path(".git/lfs/objects"))
})

test("a folder git couldn't answer for is asked about again soon, one outside any repository isn't", async () => {
  const repo = createRepo()
  const outside = tempDir("outside")
  const check = async () => {
    const input = { directories: [repo.dir, outside], branches: 10, stashes: 10, fresh: true }
    const { repos } = (await host.rpc.gitHealth(input)) as { repos: RepoHealth[] }
    return repos.map((item) => item.directory)
  }
  expect(await whileUnreadable(repo, check)).toEqual([])
  // Not on the very next call, as every try can take until git's time runs out.
  expect(await check()).toEqual([])
  execFileSync("git", ["init", "-q", outside])
  later(30)
  expect(await check()).toEqual([repo.dir])
  later(5 * 60)
  expect(await check()).toEqual([repo.dir, outside])
})

test("the fork a branch tracks is read again after git failed, and the last answer stands meanwhile", async () => {
  const repo = createRepo()
  repo.git("config", "branch.main.remote", "https://github.com/octo/web.git")
  repo.git("config", "branch.main.merge", "refs/heads/topic")
  const input = state(repo)
  const read = async () => (await compareFork(input, undefined, signal)).tracking
  expect(await whileUnreadable(repo, read)).toBeUndefined()
  expect(await read()).toBe("octo/web:topic")
  later(6 * 60)
  expect(await whileUnreadable(repo, read)).toBe("octo/web:topic")
  repo.git("config", "branch.main.merge", "refs/heads/next")
  expect(await read()).toBe("octo/web:next")
})

test("where a branch pushes is read again after git was stopped partway", () => {
  const repo = createRepo()
  repo.git("remote", "add", "origin", "https://github.com/acme/web.git")
  repo.git("remote", "add", "fork", "https://github.com/octo/web.git")
  repo.git("update-ref", "refs/remotes/origin/main", "HEAD")
  repo.git("branch", "-q", "--set-upstream-to=origin/main")
  repo.git("config", "remote.pushDefault", "fork")
  const folder = tempDir("wrapper")
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim()
  const stopped = join(folder, "stopped")
  const wrapper = `#!/bin/sh
case "$*" in *"remote get-url"*) [ -e '${stopped}' ] || { touch '${stopped}'; kill -9 $$; };; esac
exec '${real}' "$@"
`
  writeFileSync(join(folder, "git"), wrapper, { mode: 0o755 })
  const script = join(folder, "read.ts")
  writeFileSync(
    script,
    `import { compareFork } from ${JSON.stringify(join(import.meta.dir, "../../../src/git/status"))}
const read = async () => (await compareFork(${JSON.stringify(state(repo, "origin/main"))}, undefined, new AbortController().signal)).pushes ?? null
console.log(JSON.stringify([await read(), await read()]))`,
  )
  const env = { ...process.env, PATH: `${folder}:${process.env.PATH}` }
  const output = execFileSync(process.execPath, [script], { env, encoding: "utf8" })
  expect(JSON.parse(output)).toEqual([null, "octo/web:main"])
})
