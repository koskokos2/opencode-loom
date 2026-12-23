import { afterEach, beforeAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tempDir } from "../../support/workspace"
import type { GitCheck, GitInfo, GitResult, GitState } from "../../support/seams"
import { startPlugin } from "../../support/plugin-host"

let rpc: Awaited<ReturnType<typeof startPlugin>>["rpc"]
let events: Awaited<ReturnType<typeof startPlugin>>["events"]
const fixtures: string[] = []
type StateResult = { states: GitState[]; checks: GitCheck[] }
beforeAll(async () => {
  ;({ rpc, events } = await startPlugin())
})
afterEach(() => {
  events.length = 0
  for (const directory of fixtures.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fixture(format = "sha1") {
  const directory = tempDir("merge")
  fixtures.push(directory)
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", directory, ...args], { env: process.env, encoding: "utf8" }).trim()
  const write = (file: string, text: string) => writeFileSync(join(directory, file), text)
  const read = (file: string) => readFileSync(join(directory, file), "utf8")
  git("init", "-q", "-b", "main", `--object-format=${format}`, "--template=")
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.invalid")
  git("config", "commit.gpgsign", "false")
  git("config", "core.hooksPath", join(directory, ".git", "no-hooks"))
  write(".gitignore", "settings.local\n")
  git("add", ".gitignore")
  git("commit", "-qm", "Initial")
  git("branch", "feature")
  write("settings.local", "base")
  git("add", "-f", "settings.local")
  git("commit", "-qm", "Track settings")
  git("update-ref", "refs/remotes/origin/main", "HEAD")
  git("switch", "-q", "feature")
  const merge = (stash = false, rebase = false) =>
    rpc.gitMergeBase({ directory, branch: "feature", base: "main", runID: "test", stash, rebase }) as Promise<GitResult>
  return { directory, git, write, read, merge }
}

test("Git diagnostics identify the executable and report a check even when status fails", async () => {
  const { directory, git } = fixture()
  const missing = join(directory, "missing")
  const context = { signal: new AbortController().signal }
  git("config", "--local", "core.fsmonitor", "false")

  const info = (await rpc.gitInfo({}, context)) as GitInfo
  expect(info.version).toBe(git("--version").replace(/^git version /, ""))
  expect(execFileSync(info.executable!, ["--version"], { encoding: "utf8" }).trim()).toBe(git("--version"))

  const result = (await rpc.gitState(
    { directories: [directory, missing], requestID: "diagnostics" },
    context,
  )) as StateResult
  expect(result.states.map((state) => state.directory)).toEqual([directory])
  expect(result.checks.map((check) => check.directory)).toEqual([directory, missing])
  expect(result.checks[0].watcher).toMatchObject({ config: "off", scope: "local" })
  expect(result.checks[1].watcher).toBeUndefined()
  for (const check of result.checks) {
    expect(check.durationMs).toBeGreaterThanOrEqual(0)
    expect(check.checkedAt).toBeGreaterThan(0)
    expect(events).toContainEqual({
      event: "gitStateChecked",
      data: {
        requestID: "diagnostics",
        directory: check.directory,
        check,
        ...(check.watcher ? { state: result.states[0] } : {}),
      },
    })
  }
})

test("a merge refuses to overwrite an ignored file", async () => {
  const { git, write, read, merge } = fixture()
  write("settings.local", "local only")
  const before = git("rev-parse", "HEAD")
  const result = await merge()
  expect(result.ok).toBe(false)
  expect(result.output).toContain("settings.local")
  expect(read("settings.local")).toBe("local only")
  expect(git("rev-parse", "HEAD")).toBe(before)
})

test("a merge refused before it starts leaves local edits in the folder", async () => {
  const { git, write, read, merge } = fixture()
  write("settings.local", "local only")
  write(".gitignore", "settings.local\n*.log\n")
  write("new", "local work")
  const result = await merge(true)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("Merge would overwrite ignored local files")
  expect(result.stashBackup).toBeUndefined()
  expect(read("new")).toBe("local work")
  expect(read(".gitignore")).toBe("settings.local\n*.log\n")
  expect(git("stash", "list")).toBe("")
})

test("a rebase a hook refuses puts the stashed edits back", async () => {
  const { directory, git, write, read, merge } = fixture()
  git("commit", "-q", "--allow-empty", "-m", "Feature work")
  mkdirSync(join(directory, ".git", "no-hooks"))
  writeFileSync(join(directory, ".git", "no-hooks", "pre-rebase"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  write("new", "local work")
  const result = await merge(true, true)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("Local changes are back in place.")
  expect(result.stashBackup).toBeUndefined()
  expect(read("new")).toBe("local work")
})

test("a merge refuses to replace a directory containing ignored files", async () => {
  const { directory, read, write, merge } = fixture()
  mkdirSync(join(directory, "settings.local"))
  write("settings.local/private", "keep")
  expect((await merge()).ok).toBe(false)
  expect(read("settings.local/private")).toBe("keep")
})

test("a merge conflict leaves the working changes in the named stash", async () => {
  const { git, write, merge } = fixture()
  write("settings.local", "feature")
  git("add", "-f", "settings.local")
  git("commit", "-qm", "Feature settings")
  write("new", "local work")
  const result = await merge(true)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("Local edits remain in stash")
  expect(git("show", "stash@{0}^3:new")).toBe("local work")
  expect(git("ls-files", "--unmerged")).toContain("settings.local")
})

test("reapplication uses the named backup even when another stash becomes the newest", async () => {
  const { directory, git, write, read, merge } = fixture()
  write("other", "earlier work")
  git("stash", "push", "-u", "-m", "earlier stash")
  const earlier = git("rev-parse", "refs/stash")
  const hooks = join(directory, ".git", "test-hooks")
  mkdirSync(hooks)
  writeFileSync(join(hooks, "post-merge"), `#!/bin/sh\ngit stash store -m concurrent ${earlier}\n`, { mode: 0o755 })
  git("config", "core.hooksPath", hooks)
  write("edited", "staged")
  git("add", "edited")
  write("edited", "unstaged")
  write("new", "untracked")
  const result = await merge(true)
  expect(result.ok).toBe(true)
  expect(read("edited")).toBe("unstaged")
  expect(read("new")).toBe("untracked")
  expect(git("show", ":edited")).toBe("staged")
  expect(git("stash", "list", "--format=%H").split("\n")).toEqual([earlier, result.stashBackup!, earlier])
})

test("a SHA-256 feature branch reports its distance from the base and can merge it", async () => {
  const { directory, merge } = fixture("sha256")
  const status = async () =>
    ((await rpc.gitState({ directories: [directory] }, { signal: new AbortController().signal })) as StateResult)
      .states[0]
  expect(await status()).toMatchObject({ base: "main", baseBehind: 1, head: expect.stringMatching(/^[0-9a-f]{64}$/) })
  expect((await merge()).ok).toBe(true)
  expect((await status()).baseBehind).toBe(0)
})

test.each(["main", "master"])("a local %s reports and fast-forwards to its newer remote tip", async (branch) => {
  const { directory, git } = fixture()
  git("branch", "-D", "main")
  git("branch", "-m", branch)
  const target = git("rev-parse", "refs/remotes/origin/main")
  git("update-ref", `refs/remotes/origin/${branch}`, target)
  git("symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${branch}`)
  const status = async () =>
    ((await rpc.gitState({ directories: [directory] }, { signal: new AbortController().signal })) as StateResult)
      .states[0]
  expect(await status()).toMatchObject({ branch, base: branch, baseBehind: 1 })
  const result = (await rpc.gitMergeBase({
    directory,
    branch,
    base: branch,
    runID: "test",
    stash: false,
  })) as GitResult
  expect(result.ok).toBe(true)
  expect(git("rev-parse", "HEAD")).toBe(target)
  expect((await status()).baseBehind).toBe(0)
})
