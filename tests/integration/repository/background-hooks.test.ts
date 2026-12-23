import { beforeAll, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { createRepo } from "../../support/git-fixture"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import { git as runGit, type GitResult } from "../../support/seams"
import { installHook } from "../changes/helpers"

let host: PluginHost
beforeAll(async () => {
  host = await startPlugin()
})

const LASTS_SECONDS = 8
const ENDS_WITHIN_MS = 5_000

test("a switch ends with git, not with a program its hook left running", async () => {
  const repo = createRepo()
  repo.git("branch", "other")
  // The program goes on writing to git's output, and has to survive that.
  installHook(repo, "post-checkout", `(sleep 3; echo late; sleep 1; echo later; touch "${repo.path("done")}") &`)
  const started = performance.now()
  const result = (await host.rpc.gitSwitch({
    directory: repo.dir,
    runID: "switch",
    branch: "other",
    remote: false,
  })) as GitResult
  expect(performance.now() - started).toBeLessThan(2_900)
  expect(result.ok).toBe(true)
  expect(result.output).toContain("Switched to branch 'other'")
  // The folder is free again.
  expect(
    ((await host.rpc.gitSwitch({ directory: repo.dir, runID: "back", branch: "main", remote: false })) as GitResult).ok,
  ).toBe(true)
  while (!existsSync(repo.path("done")) && performance.now() - started < 12_000) await Bun.sleep(50)
  expect(existsSync(repo.path("done"))).toBe(true)
}, 15_000)

test("a commit ends with git, not with a program its hook left running", async () => {
  const repo = createRepo()
  installHook(repo, "post-commit", `sleep ${LASTS_SECONDS} &`)
  repo.write("a.txt", "a\n").git("add", "a.txt")
  const started = performance.now()
  expect(await host.rpc.gitCommit({ directory: repo.dir, message: "Commit" })).toMatchObject({
    ok: true,
    committed: true,
  })
  expect(performance.now() - started).toBeLessThan(ENDS_WITHIN_MS)
  expect(repo.git("log", "-1", "--format=%s")).toBe("Commit")
}, 15_000)

test("a hook's failure is still reported with its output", async () => {
  const repo = createRepo()
  installHook(repo, "pre-commit", `sleep ${LASTS_SECONDS} &\necho "lint failed" >&2\nexit 1`)
  repo.write("a.txt", "a\n").git("add", "a.txt")
  const result = (await host.rpc.gitCommit({ directory: repo.dir, message: "Commit" })) as GitResult
  expect(result).toMatchObject({ ok: false, committed: false })
  expect(result.output).toContain("lint failed")
}, 15_000)

test("long output arrives whole even when this process is held up while git exits", async () => {
  const text = "0123456789abcdef\n".repeat(60_000)
  const repo = createRepo({ files: { "long.txt": text } })
  const reading = runGit(repo.dir, ["show", "HEAD:long.txt"])
  await Bun.sleep(1)
  Bun.sleepSync(700)
  expect((await reading).stdout.length).toBe(text.length)
  expect(readFileSync(repo.path("long.txt"), "utf8")).toBe(text)
})
