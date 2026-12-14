import { mkdtemp, rmdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { git, fail, topLevel } from "./git-command"
import { capture } from "./run"
import { operationInProgress } from "./working-copy"
import type { GitResult } from "../rpc/git-types"

export const backupIds = async (directory: string) =>
  new Set((await capture(directory, ["stash", "list", "--format=%H"]))?.trim().split("\n"))

export async function revision(directory: string) {
  const [head, branch] = await Promise.all([
    capture(directory, ["rev-parse", "--verify", "HEAD"]),
    capture(directory, ["branch", "--show-current"]),
  ])
  return { head: head?.trim() ?? "", branch: branch?.trim() ?? "" }
}

async function blocked(directory: string, sha: string) {
  const [operation, status, head, base] = await Promise.all([
    operationInProgress(directory),
    capture(directory, [
      "--no-optional-locks",
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    ]),
    capture(directory, ["rev-parse", "HEAD"]),
    capture(directory, ["rev-parse", `${sha}^1`]),
  ])
  if (operation) return `A ${operation} is in progress.`
  if (!head || head !== base) return "This checkout is at a different commit."
  if (status !== "") return "This checkout isn't clean."
}

export async function inspectBackup(directory: string, sha: string) {
  const args = ["stash", "show", "--include-untracked", "--no-ext-diff", "--no-textconv", "--no-color"]
  const [files, diff, reason] = await Promise.all([
    git(directory, [...args, "--name-status", sha]),
    git(directory, [...args, "-p", sha]),
    blocked(directory, sha),
  ])
  if (files.code !== 0) throw new Error("Couldn't read the backup.")
  return {
    files: files.stdout.trimEnd().split("\n"),
    patch:
      diff.code === 0
        ? diff.stdout.slice(0, 250000) + (diff.stdout.length > 250000 ? "\n…" : "")
        : "Diff too large to display.",
    ...(reason ? { blocked: reason } : {}),
  }
}

export async function restoreBackup(directory: string, sha: string, separate: boolean): Promise<GitResult> {
  let target = await topLevel(directory)
  if (separate) {
    target = await mkdtemp(join(dirname(target), "loom-recovery-"))
    const added = await git(directory, ["worktree", "add", "--detach", target, `${sha}^1`])
    if (added.code !== 0) {
      await rmdir(target).catch(() => undefined)
      return fail(added, `Couldn't create the recovery worktree at ${target}.`)
    }
  }
  const reason = await blocked(target, sha)
  if (reason) return { ok: false, output: separate ? `${target}: ${reason}` : reason }
  const applied = await git(target, ["stash", "apply", "--index", sha])
  if (applied.code !== 0)
    return {
      ok: false,
      output: `Check ${target} for partial changes. The backup is still available.\n${fail(applied, "Couldn't restore the backup.").output}`,
    }
  return { ok: true, output: target }
}
