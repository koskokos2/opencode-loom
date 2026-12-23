import { nameSome } from "../git/git-command"
import { exclude, holdNewFiles, leftBehind, localChanges } from "../git/local-changes"
import { stashRefusal } from "../git/ignored-files"
import { capture } from "../git/run"
import { appliedAnyway, applyStash } from "../git/stash-apply"
import { conflicts, hiddenEditsReason, needsWholeStash } from "../git/stash-checks"
import { operationInProgress } from "../git/working-copy"
import type { GitResult } from "../rpc/git-types"

type Stashed = {
  /** The stash commit. */
  saved: string
  /** Puts the changes back, staged and unstaged as they were. False when git couldn't. */
  reapply: () => Promise<boolean>
}

// Stashes all local changes, untracked included, under `message`. Stash positions are shared with other worktrees, so
// the stash is found by its unique message rather than as stash@{0}. `directory` is the checkout's top level: stashing
// deletes a folder whose files are all untracked, and git can't run in a folder that's gone.
// git can't stash some changes, such as a submodule's edits. Then nothing goes ahead: what was stashed is put back so
// the checkout is as it was, and the stash is only handed on as a backup if that fails.
export async function stashAll(
  directory: string,
  message: string,
  step: (...args: string[]) => Promise<GitResult>,
): Promise<Stashed | { error: string; stashBackup?: string }> {
  const operation = await operationInProgress(directory)
  if (operation) return { error: `error: Finish or abort the ${operation} first.` }
  const { paths: conflicted } = await conflicts(directory)
  if (conflicted.length > 0)
    return {
      error: `error: Resolve the conflicts in ${nameSome(conflicted)} first, or discard the folder's changes. Nothing was done.`,
    }
  const hidden = await hiddenEditsReason(directory, nameSome)
  if (hidden) return { error: `error: Nothing was done. ${hidden}` }
  const inTheWay = await stashRefusal(directory)
  if (inTheWay) return { error: `error: Nothing was done. ${inTheWay}` }
  const before = await localChanges(directory)
  const nested = before?.nested ?? []
  const unscoped = nested.length > 0 && (await needsWholeStash(directory))
  if (unscoped) return { error: `error: Nothing was done. ${unscoped("beside a nested repository")}` }
  const held = await holdNewFiles(directory)
  const only = nested.length > 0 ? ["--", ".", ...exclude(nested)] : []
  const stashed = await step(
    // With paths, git undoes the changes by applying a patch, which a setting to reject whitespace errors would stop.
    ...["-c", "apply.whitespace=nowarn", "stash", "push", "--include-untracked", "-m", message],
    ...only,
  )
  const list = await capture(directory, ["stash", "list", "--format=%H%x09%gs"])
  const saved = list
    ?.split("\n")
    .find((line) => line.endsWith(`: ${message}`))
    ?.split("\t")[0]
  // git saves the stash before removing files, so a run stopped partway can leave both the stash and some files.
  if (!stashed.ok) {
    await held.release(true)
    return saved
      ? {
          error: `error: Couldn't finish stashing local changes, so nothing else was done. Stash ${saved} (${message}) holds them; check the folder for any left behind.`,
          stashBackup: saved,
        }
      : { error: "" }
  }
  if (list === undefined)
    return {
      error: `error: Couldn't read the stash list, so nothing else was done. Local changes are in the stash named "${message}"; git stash list shows it.`,
    }
  const reapply = async (stash: string) => {
    const applied = await step(...applyStash(stash))
    if (!applied.ok && !(await appliedAnyway(directory, stash, applied.output))) return false
    await held.release(true)
    return true
  }
  const after = await localChanges(directory)
  const left = after && leftBehind(before, after).left
  if (saved && left?.length === 0) return { saved, reapply: () => reapply(saved) }
  const unstashable = `error: git can't stash ${left?.length ? nameSome(left) : "every change"}, so nothing else was done.`
  if (!saved) {
    await held.release(true)
    return { error: unstashable }
  }
  if (await reapply(saved)) return { error: `${unstashable} Local changes are back in place.` }
  return {
    error: `${unstashable} Couldn't put the other local changes back; stash ${saved} (${message}) holds them.`,
    stashBackup: saved,
  }
}

export const newestStash = async (directory: string) => {
  const newest = await capture(directory, ["stash", "list", "-1", "--format=%H%x09%gs"])
  const [hash, name = ""] = (newest ?? "").trim().split("\t")
  return { hash, name }
}
