import { randomUUID } from "node:crypto"
import { localChanges } from "../git/local-changes"
import { capture } from "../git/run"
import { checkMergeCheckout, operationInProgress } from "../git/working-copy"
import type { GitResult } from "../rpc/git-types"
import type { Stream } from "./repo-operations"
import { stashAll } from "./stash"

/** Merges or rebases onto `origin/<base>` in `directory`, a checkout's top level, setting local changes aside meanwhile. */
export async function mergeBase(
  stream: Stream,
  directory: string,
  runID: string,
  branch: string,
  base: string,
  allowStash: boolean,
  rebase: boolean,
): Promise<GitResult> {
  const ref = `refs/remotes/origin/${base}`
  const read = (...args: string[]) => capture(directory, args)
  const fail = (reason: string) => ({ ok: false, output: `error: ${reason}` })
  if ((await read("symbolic-ref", "-q", "HEAD"))?.trim() !== `refs/heads/${branch}`)
    return fail("The checked-out branch changed. Reopen the folder menu.")
  if (base === "HEAD" || (await read("check-ref-format", ref)) === undefined) return fail("Invalid base branch.")
  const target = (await read("show-ref", "--verify", "--hash", ref))?.trim()
  if (!target) return fail(`Couldn't find origin/${base}.`)
  const missing = await read("rev-list", "--count", `HEAD..${target}`, "--")
  if (!missing) return fail("Couldn't compare branches.")
  if (missing.trim() === "0") return { ok: true, output: "Already up to date." }
  const status = await localChanges(directory)
  if (!status) return fail("Couldn't read git status.")
  const dirty = status.lines.length > 0
  const verb = rebase ? "rebase" : "merge"
  if (dirty && !allowStash) return fail(`Local changes appeared. Reopen the menu to stash, ${verb} and reapply.`)
  const message = rebase
    ? `Loom rebase ${branch} onto ${base} (${randomUUID()})`
    : `Loom merge ${base} into ${branch} (${randomUUID()})`
  let kept: { saved: string; reapply: () => Promise<boolean> } | undefined
  let output = ""
  const step = async (...args: string[]) => {
    const result = await stream(directory, runID, "git", args)
    output += result.output + "\n"
    return result
  }
  // Checked before stashing, so a refusal leaves local edits where they are.
  const check = await checkMergeCheckout(directory, target, rebase)
  if (!check.ok) return { ok: false, mergeStep: "merge", output: check.output }
  const before = (await read("rev-parse", "--verify", "HEAD"))?.trim()
  if (dirty) {
    const stashed = await stashAll(directory, message, step)
    if ("error" in stashed)
      return {
        ok: false,
        output: output + stashed.error,
        ...(stashed.stashBackup && { stashBackup: stashed.stashBackup }),
      }
    kept = stashed
  }
  const saved = kept?.saved
  const { ok: merged } = rebase
    ? // A user's rebase.updateRefs would also move other branches stacked on this one.
      await step("-c", "rebase.updateRefs=false", "rebase", "--no-autostash", target)
    : await step(
        "merge",
        branch === base ? "--ff" : "--no-ff",
        "--no-edit",
        "--no-autostash",
        "--no-overwrite-ignore",
        "-m",
        `Merge origin/${base} into ${branch}`,
        target,
      )
  if (!merged) {
    if (!kept) return { ok: false, mergeStep: "merge", output }
    // One that stopped before it started, like a rebase a hook refused, puts the edits back where they were.
    const head = (await read("rev-parse", "--verify", "HEAD"))?.trim()
    const untouched = !!before && head === before && !(await operationInProgress(directory))
    if (untouched && (await kept.reapply()))
      return { ok: false, mergeStep: "merge", output: `${output}Local changes are back in place.` }
    return {
      ok: false,
      mergeStep: "merge",
      output: `${output}\nLocal edits remain in stash ${saved} (${message}).`,
      stashBackup: saved,
    }
  }
  if (kept) {
    if (!(await kept.reapply()))
      return {
        ok: false,
        output: `${output}error: ${rebase ? `Rebased onto ${base}` : `Merged ${base}`}, but couldn't reapply local edits. Stash ${saved} (${message}) is preserved.`,
        mergeStep: "reapply",
        stashBackup: saved,
      }
    // Stash positions are shared with other worktrees; Git cannot drop one conditionally by object ID.
    return {
      ok: true,
      output: `${output}Reapplied local changes. Backup kept in stash ${saved} (${message}).`,
      stashBackup: saved,
    }
  }
  return { ok: true, output }
}
