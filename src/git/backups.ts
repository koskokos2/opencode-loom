import { mkdtemp, rmdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { git, fail, TIMEOUT_MS, topLevel } from "./git-command"
import { blockingChanges } from "./local-changes"
import { capture } from "./run"
import { appliedAnyway, applyStash } from "./stash-apply"
import { DISCARD_TIMEOUT_MS, operationInProgress } from "./working-copy"
import type { GitResult } from "../rpc/git-types"

export async function backupIds(directory: string) {
  const list = await capture(directory, ["stash", "list", "--format=%H"])
  if (list === undefined) throw new Error("Couldn't check Git backups. Try again.")
  return new Set(list.split("\n").filter(Boolean))
}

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
    blockingChanges(directory, "--ignore-submodules=none"),
    capture(directory, ["rev-parse", "HEAD"]),
    capture(directory, ["rev-parse", `${sha}^1`]),
  ])
  if (operation) return `A ${operation} is in progress.`
  if (!head || head !== base) return "This checkout is at a different commit."
  if (status?.length !== 0) return "This checkout isn't clean."
}

export async function inspectBackup(directory: string, sha: string) {
  // A working-tree edit can undo a staged edit. The net stash diff would hide both.
  const section = async (kind: "staged" | "unstaged" | "untracked", revisions: string[]) => {
    const command = kind === "untracked" ? ["stash", "show", "--only-untracked"] : ["diff"]
    const args = [...command, "--no-ext-diff", "--no-textconv", "--no-color"]
    const names = await git(directory, [...args, "--name-status", ...revisions])
    if (names.code !== 0) throw new Error("Couldn't read the backup.")
    const files = names.stdout.split("\n").filter(Boolean)
    const diff = files.length ? await git(directory, [...args, "-p", ...revisions]) : undefined
    return {
      kind,
      files,
      patch:
        !diff || diff.code !== 0
          ? "Diff too large to display."
          : diff.stdout.slice(0, 250000) + (diff.stdout.length > 250000 ? "\n…" : ""),
    }
  }
  const [staged, unstaged, untracked, reason] = await Promise.all([
    section("staged", [`${sha}^1`, `${sha}^2`, "--"]),
    section("unstaged", [`${sha}^2`, sha, "--"]),
    section("untracked", [sha]),
    blocked(directory, sha),
  ])
  return {
    sections: [staged, unstaged, untracked].filter((part) => part.files.length),
    ...(reason ? { blocked: reason } : {}),
  }
}

// A checkout runs the user's hooks, which can install dependencies, and a backup can be as large as the discard was.
export async function restoreBackup(
  directory: string,
  sha: string,
  separate: boolean,
  timeout = DISCARD_TIMEOUT_MS,
): Promise<GitResult> {
  let target = await topLevel(directory)
  if (separate) {
    target = await mkdtemp(join(dirname(target), "loom-recovery-"))
    const added = await git(directory, ["worktree", "add", "--detach", target, `${sha}^1`], undefined, timeout)
    // git also reports failure when only a post-checkout hook failed, with the worktree ready to use.
    const reason = added.timedOut === undefined ? await blocked(target, sha) : "Git ran out of time."
    if (reason) {
      await git(directory, ["worktree", "remove", "--force", target], undefined, Math.max(timeout, TIMEOUT_MS))
      await rmdir(target).catch(() => undefined)
      const unusable = `error: Couldn't use the new worktree. ${reason}`
      return added.code === 0 ? { ok: false, output: unusable } : fail(added, unusable)
    }
  } else {
    const reason = await blocked(target, sha)
    if (reason) return { ok: false, output: reason }
  }
  const applied = await git(target, applyStash(sha), undefined, timeout)
  if (applied.code !== 0 && !(await appliedAnyway(target, sha, `${applied.stdout}\n${applied.stderr}`, timeout)))
    return {
      ok: false,
      output: `Check ${target} for partial changes. The backup is still available.\n${fail(applied, "Couldn't restore the backup.").output}`,
    }
  return { ok: true, output: target }
}
