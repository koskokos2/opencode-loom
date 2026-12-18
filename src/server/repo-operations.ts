import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { realpath } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { resumeFetching } from "../git/fetch"
import { noteWarnings } from "../git/health"
import { capture, GIT_ENV, NETWORK_TIMEOUT_MS } from "../git/run"
import { checkMergeCheckout, operationInProgress } from "../git/working-copy"
import { repoOf, reviewBranchName } from "../github/repos"
import { reviewPullRequest } from "../github/review-search"
import type { ReviewCheckout } from "../rpc/github-types"
import type { GitResult } from "../rpc/git-types"
import type { Server } from "./context"

const samePath = async (a: string, b: string) => {
  const [left, right] = await Promise.all([realpath(a).catch(() => a), realpath(b).catch(() => b)])
  return left === right
}

/** Git actions that stream their output to a run's progress dialog, one at a time per folder. */
export function createRepoOperations({ busy, events, activity }: Server) {
  const emit = (runID: string, text: string) => void events.emit("output", { runID, text })

  // Runs a command in `directory`, streaming its output to the run's progress dialog.
  const stream = (directory: string, runID: string, command: "git" | "gh", args: string[]) =>
    new Promise<GitResult>((resolve) => {
      let output = ""
      const child =
        command === "git"
          ? spawn("git", ["-C", directory, ...args], { env: GIT_ENV, windowsHide: true })
          : spawn("gh", args, {
              cwd: directory,
              env: { ...GIT_ENV, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
              windowsHide: true,
            })
      const timer = setTimeout(() => child.kill(), NETWORK_TIMEOUT_MS)
      const onData = (chunk: Buffer) => {
        const text = chunk.toString()
        output += text
        emit(runID, text)
      }
      child.stdout.on("data", onData)
      child.stderr.on("data", onData)
      const finish = (ok: boolean, extra?: string) => {
        clearTimeout(timer)
        if (command === "git") void noteWarnings(directory, output)
        resolve({ ok, output: extra ? `${output}${extra}` : output })
      }
      child.on("error", (error) =>
        finish(
          false,
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? `\n${command} is not installed or not on the PATH.`
            : `\n${error.message}`,
        ),
      )
      child.on("close", (code, signal) => finish(code === 0, signal ? `\nStopped (${signal}).` : undefined))
    })

  const run = async (
    directory: string,
    runID: string,
    args: string[],
    action: "pull" | "push" | "switch" = "pull",
  ): Promise<GitResult> => {
    if (!isAbsolute(directory)) return { ok: false, output: "Not an absolute path." }
    if (busy.has(directory)) return { ok: false, output: "Another git action is still running here." }
    busy.add(directory)
    try {
      return await activity.record(directory, action, () => stream(directory, runID, "git", args))
    } finally {
      busy.delete(directory)
    }
  }

  // Stashes all local changes, untracked included, under `message` and returns the stash commit. Stash positions are
  // shared with other worktrees, so the stash is found by its unique message rather than as stash@{0}.
  // git can't stash some changes, such as a nested repository or a submodule's edits. Then nothing goes ahead: what was
  // stashed is put back so the folder is as it was, and the stash is only handed on as a backup if that fails.
  const stashAll = async (
    directory: string,
    message: string,
    step: (...args: string[]) => Promise<boolean>,
  ): Promise<string | { error: string; stashBackup?: string }> => {
    const read = (...args: string[]) => capture(directory, args)
    const operation = await operationInProgress(directory)
    if (operation) return { error: `error: Finish or abort the ${operation} first.` }
    if (!(await step("stash", "push", "--include-untracked", "-m", message))) return { error: "" }
    const list = await read("stash", "list", "--format=%H%x09%gs")
    const saved = list
      ?.split("\n")
      .find((line) => line.endsWith(`: ${message}`))
      ?.split("\t")[0]
    const left = await read("status", "--porcelain", "--untracked-files=normal")
    if (saved && left === "") return saved
    const paths = (left ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.slice(3))
    const unstashable = `error: git can't stash ${paths.length > 0 ? paths.join(", ") : "every change"}, so nothing else was done.`
    if (!saved) return { error: unstashable }
    if (await step("stash", "apply", "--index", saved))
      return { error: `${unstashable} Local changes are back in place.` }
    return {
      error: `${unstashable} Couldn't put the other local changes back; stash ${saved} (${message}) holds them.`,
      stashBackup: saved,
    }
  }

  const switchArgs = async (directory: string, branch: string, remote: boolean) => {
    if (!remote) return ["switch", branch]
    // A remote branch switches to its local counterpart, creating a tracking branch the first time.
    const local = branch.slice(branch.indexOf("/") + 1)
    const exists = await capture(directory, ["show-ref", "--verify", "--quiet", `refs/heads/${local}`])
    return exists === undefined ? ["switch", "--track", branch] : ["switch", local]
  }

  const switchStashed = async (directory: string, runID: string, branch: string, remote: boolean) => {
    const args = await switchArgs(directory, branch, remote)
    const status = await capture(directory, ["status", "--porcelain", "--untracked-files=normal"])
    if (status === undefined) return { ok: false, output: "error: Couldn't read git status." }
    if (!status) return stream(directory, runID, "git", args)
    const message = `Loom switch to ${args.at(-1)} (${randomUUID()})`
    let output = ""
    const step = async (...stepArgs: string[]) => {
      const result = await stream(directory, runID, "git", stepArgs)
      output += result.output + "\n"
      return result.ok
    }
    const saved = await stashAll(directory, message, step)
    if (typeof saved !== "string")
      return { ok: false, output: output + saved.error, ...(saved.stashBackup && { stashBackup: saved.stashBackup }) }
    if (!(await step(...args))) {
      // Still on the original branch, so the changes go back where they came from.
      if (await step("stash", "apply", "--index", saved)) return { ok: false, output }
      return {
        ok: false,
        output: `${output}error: Couldn't switch or restore local changes. Stash ${saved} (${message}) is preserved.`,
        stashBackup: saved,
      }
    }
    if (!(await step("stash", "apply", "--index", saved)))
      return {
        ok: false,
        output: `${output}error: Switched, but couldn't reapply local changes. Stash ${saved} (${message}) is preserved.`,
        mergeStep: "reapply" as const,
        stashBackup: saved,
      }
    return {
      ok: true,
      output: `${output}Reapplied local changes. Backup kept in stash ${saved} (${message}).`,
      stashBackup: saved,
    }
  }

  const pullStashed = async (directory: string, runID: string): Promise<GitResult> => {
    const status = await capture(directory, ["status", "--porcelain", "--untracked-files=normal"])
    if (status === undefined) return { ok: false, output: "error: Couldn't read git status." }
    if (!status) return stream(directory, runID, "git", ["pull", "--progress"])
    const before = (await capture(directory, ["rev-parse", "--verify", "HEAD"]))?.trim()
    if (!before) return { ok: false, output: "error: Couldn't read HEAD." }
    const message = `Loom pull (${randomUUID()})`
    let output = ""
    const step = async (...args: string[]) => {
      const result = await stream(directory, runID, "git", args)
      output += result.output + "\n"
      return result.ok
    }
    const saved = await stashAll(directory, message, step)
    if (typeof saved !== "string")
      return { ok: false, output: output + saved.error, ...(saved.stashBackup && { stashBackup: saved.stashBackup }) }
    if (!(await step("pull", "--progress"))) {
      // A pull that stopped before touching the branch, like a failed fetch, puts the changes back where they were.
      const head = (await capture(directory, ["rev-parse", "--verify", "HEAD"]))?.trim()
      if (head === before && !(await operationInProgress(directory))) {
        if (await step("stash", "apply", "--index", saved)) return { ok: false, output }
        return {
          ok: false,
          output: `${output}error: Couldn't pull or restore local changes. Stash ${saved} (${message}) is preserved.`,
          stashBackup: saved,
        }
      }
      return {
        ok: false,
        output: `${output}\nLocal edits remain in stash ${saved} (${message}).`,
        mergeStep: "merge",
        stashBackup: saved,
      }
    }
    if (!(await step("stash", "apply", "--index", saved)))
      return {
        ok: false,
        output: `${output}error: Pulled, but couldn't reapply local changes. Stash ${saved} (${message}) is preserved.`,
        mergeStep: "reapply",
        stashBackup: saved,
      }
    return {
      ok: true,
      output: `${output}Reapplied local changes. Backup kept in stash ${saved} (${message}).`,
      stashBackup: saved,
    }
  }

  const mergeBase = async (
    directory: string,
    runID: string,
    branch: string,
    base: string,
    allowStash: boolean,
    rebase: boolean,
  ): Promise<GitResult> => {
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
    const status = await read("status", "--porcelain", "--untracked-files=normal")
    if (status === undefined) return fail("Couldn't read git status.")
    const verb = rebase ? "rebase" : "merge"
    if (status && !allowStash) return fail(`Local changes appeared. Reopen the menu to stash, ${verb} and reapply.`)
    const message = rebase
      ? `Loom rebase ${branch} onto ${base} (${randomUUID()})`
      : `Loom merge ${base} into ${branch} (${randomUUID()})`
    let saved: string | undefined
    let output = ""
    const step = async (...args: string[]) => {
      const result = await stream(directory, runID, "git", args)
      output += result.output + "\n"
      return result.ok
    }
    if (status) {
      const stashed = await stashAll(directory, message, step)
      if (typeof stashed !== "string")
        return {
          ok: false,
          output: output + stashed.error,
          ...(stashed.stashBackup && { stashBackup: stashed.stashBackup }),
        }
      saved = stashed
    }
    const check = await checkMergeCheckout(directory, target)
    const backup = saved ? `\nLocal edits remain in stash ${saved} (${message}).` : ""
    const stopped = { ok: false, mergeStep: "merge", ...(saved && { stashBackup: saved }) } as const
    if (!check.ok) return { ...stopped, output: output + check.output + backup }
    const merged = rebase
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
    if (!merged) return { ...stopped, output: output + backup }
    if (saved) {
      if (!(await step("stash", "apply", "--index", saved)))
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

  // Checks a PR out in a clean folder for review: refuses uncommitted changes and branches open in other
  // worktrees, checks out with `gh` (which handles forks and unfetched branches), then fetches the PR's base so the
  // Changes panel can compare against it.
  const reviewCheckout = async (
    directory: string,
    runID: string,
    repo: string,
    number: number,
  ): Promise<ReviewCheckout> => {
    const origin = await repoOf(directory, true)
    if (!origin || origin.toLowerCase() !== repo.toLowerCase()) {
      return { ok: false, reason: "mismatch", output: origin ?? "" }
    }
    const status = await capture(directory, ["status", "--porcelain", "--untracked-files=normal"])
    if (status === undefined) return { ok: false, reason: "error", output: "Couldn't read git status." }
    if (status.trim()) return { ok: false, reason: "dirty", output: status.trim() }

    const info = await reviewPullRequest(repo, number)
    if (!info.ok) return { ok: false, reason: "error", output: info.message }
    const pr = info.pr
    const branch = reviewBranchName(pr.branch, info.headOwner)
    // for-each-ref also matches refs below the pattern (`a` lists `a/b`), so keep only the exact branch.
    const ref = `refs/heads/${branch}`
    const worktree = (await capture(directory, ["for-each-ref", "--format=%(refname)%00%(worktreepath)", ref]))
      ?.split("\n")
      .map((line) => line.split("\0"))
      .find(([name]) => name === ref)?.[1]
    if (worktree && !(await samePath(worktree, directory))) {
      return { ok: false, reason: "worktree", output: "", branch, worktree }
    }

    // A network lookup may outlive a remote change or a new local edit.
    const [current, changes] = await Promise.all([
      repoOf(directory, true),
      capture(directory, ["status", "--porcelain", "--untracked-files=normal"]),
    ])
    if (current?.toLowerCase() !== repo.toLowerCase()) return { ok: false, reason: "mismatch", output: current ?? "" }
    if (changes === undefined) return { ok: false, reason: "error", output: "Couldn't read git status." }
    if (changes.trim()) return { ok: false, reason: "dirty", output: changes.trim() }
    if (await operationInProgress(directory))
      return { ok: false, reason: "error", output: "Finish the current Git operation before checking out a review." }
    const checkout = await stream(directory, runID, "gh", [
      "pr",
      "checkout",
      String(number),
      "--repo",
      repo,
      "--branch",
      branch,
    ])
    if (!checkout.ok) return { ok: false, reason: "error", output: checkout.output, branch }
    // A missing or protected base only costs the precise comparison, so a failed fetch doesn't fail the review.
    const fetched = await stream(directory, runID, "git", [
      "fetch",
      "--quiet",
      "origin",
      `+refs/heads/${pr.base}:refs/remotes/origin/${pr.base}`,
    ])
    // Only the base was fetched, so the next background fetch still runs on schedule.
    if (fetched.ok) await resumeFetching(directory, false)
    return { ok: true, output: checkout.output, branch, base: pr.base }
  }

  return { run, switchArgs, switchStashed, pullStashed, mergeBase, reviewCheckout }
}
export type RepoOperations = ReturnType<typeof createRepoOperations>
