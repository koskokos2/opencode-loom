import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { discardAll, restoreBackup } from "../../support/seams"
import { createRepo, openRepo } from "../../support/git-fixture"
import { installHook } from "./helpers"

const discarded = async () => {
  const repo = createRepo()
  repo.write("README.md", "old work\n")
  const { stashBackup = "" } = await discardAll(repo.dir, "Loom discard")
  return { repo, sha: stashBackup }
}

test("a new worktree that can't be prepared in time is removed again", async () => {
  const { repo, sha } = await discarded()
  const log = repo.path(".git/created")
  installHook(repo, "post-checkout", `pwd >"${log}"\nexec sleep 5`)
  const result = await restoreBackup(repo.dir, sha, true, 1000)
  expect(result.ok).toBe(false)
  expect(result.output).toContain("timed out")
  expect(repo.git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1)
  const created = (await Bun.file(log).text()).trim()
  expect(created).toContain("loom-recovery-")
  expect(existsSync(created)).toBe(false)
})

test("a new worktree a hook changed is removed again", async () => {
  const { repo, sha } = await discarded()
  installHook(repo, "post-checkout", "echo generated >README.md")
  expect(await restoreBackup(repo.dir, sha, true)).toEqual({
    ok: false,
    output: "error: Couldn't use the new worktree. This checkout isn't clean.",
  })
  expect(repo.git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1)
})

test("a failing post-checkout hook doesn't stop the restore", async () => {
  const { repo, sha } = await discarded()
  installHook(repo, "post-checkout", 'echo "git-lfs was not found" >&2\nexit 2')
  const result = await restoreBackup(repo.dir, sha, true)
  expect(result.ok).toBe(true)
  expect(openRepo(result.output).read("README.md")).toBe("old work\n")
})
