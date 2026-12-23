import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, realpath } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { afterExit } from "../git/after-exit"
import { fetchPullRequest } from "../git/commits"
import { resumeFetching } from "../git/fetch"
import { keepFetchHead } from "../git/fetch-head"
import { topLevel } from "../git/git-command"
import { checkoutRefusal } from "../git/ignored-files"
import { noteWarnings } from "../git/health"
import { withHookTrace } from "../git/hook-trace"
import { blockingChanges, localChanges } from "../git/local-changes"
import { defaultBranchPush } from "../git/push-target"
import { retryRefClash } from "../git/ref-clash"
import { capture, GIT_ENV, NETWORK_TIMEOUT_MS } from "../git/run"
import { operationInProgress } from "../git/working-copy"
import { remoteFor, repoOf, reviewBranchName } from "../github/repos"
import { reviewPullRequest } from "../github/review-search"
import type { ReviewCheckout } from "../rpc/github-types"
import type { GitResult } from "../rpc/git-types"
import type { Server } from "./context"
import { mergeBase } from "./merge-base"
import { preparePull } from "./pull"
import { newestStash, stashAll } from "./stash"

const withoutHooks = () => {
  const count = Number(process.env.GIT_CONFIG_COUNT) || 0
  return {
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "core.hooksPath",
    [`GIT_CONFIG_VALUE_${count}`]: "/dev/null",
  }
}

export type Stream = (
  directory: string,
  runID: string,
  command: "git" | "gh",
  args: string[],
  variables?: Record<string, string>,
) => Promise<GitResult>

const samePath = async (a: string, b: string) => {
  const [left, right] = await Promise.all([realpath(a).catch(() => a), realpath(b).catch(() => b)])
  return left === right
}

const retryingFetches =
  (run: Stream, emit: (runID: string, text: string) => void): Stream =>
  (directory, runID, command, args, variables) => {
    const task = () => run(directory, runID, command, args, variables)
    if (command === "git" && args[0] !== "fetch" && args[0] !== "pull") return task()
    const notice = "\nGit's branch records are locked or just changed, often by another fetch. Trying again.\n"
    return retryRefClash(
      task,
      ({ ok }) => !ok,
      () => emit(runID, notice),
    )
  }

/** Git actions that stream their output to a run's progress dialog, one at a time per folder. */
export function createRepoOperations({ busy, events, activity }: Server) {
  const emit = (runID: string, text: string) => void events.emit("output", { runID, text })

  // Runs a command in `directory`, streaming its output to the run's progress dialog.
  const runOnce: Stream = (directory, runID, command, args, variables = {}) =>
    new Promise<GitResult>((resolve) => {
      let output = ""
      let done = false
      const child =
        command === "git"
          ? spawn("git", ["-C", directory, ...args], { env: { ...GIT_ENV, ...variables }, windowsHide: true })
          : spawn("gh", args, {
              cwd: directory,
              env: { ...GIT_ENV, ...variables, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
              windowsHide: true,
            })
      const timer = setTimeout(() => child.kill(), NETWORK_TIMEOUT_MS)
      const onData = (chunk: Buffer) => {
        if (done) return
        const text = chunk.toString()
        output += text
        emit(runID, text)
      }
      child.stdout.on("data", onData)
      child.stderr.on("data", onData)
      const finish = (ok: boolean, extra?: string) => {
        if (done) return
        done = true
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
      const ended = (code: number | null, signal: NodeJS.Signals | null) =>
        finish(code === 0, signal ? `\nStopped (${signal}).` : undefined)
      child.on("close", ended)
      afterExit(child, ended)
    })

  const stream = retryingFetches(runOnce, emit)

  const currentBranch = async (directory: string) => (await capture(directory, ["branch", "--show-current"]))?.trim()

  // git reports failure when a post-checkout hook fails, such as Git LFS's without git-lfs, though it has switched by
  // then. Only the checked-out branch tells the two apart.
  const switchBranch = async (directory: string, runID: string, args: string[]): Promise<GitResult> => {
    const name = args.at(-1) ?? ""
    const target = args.includes("--track") ? name.slice(name.indexOf("/") + 1) : name
    const before = await currentBranch(directory)
    const result = await stream(directory, runID, "git", args)
    if (result.ok || before === target || (await currentBranch(directory)) !== target) return result
    const warning = `\nwarning: Switched to ${target}, but its post-checkout hook failed.`
    emit(runID, warning)
    return { ok: true, output: result.output + warning }
  }

  // With rebase.autoStash or merge.autoStash, git also reports success when the edits it had set aside conflict with
  // what came in. It leaves conflict markers in the files and keeps the edits in a new stash, which shows it whatever
  // words that git version uses.
  const pull = async (directory: string, runID: string): Promise<GitResult> => {
    const ready = await preparePull(stream, directory, runID)
    if ("stopped" in ready) return ready.stopped
    const before = await newestStash(directory)
    const pulled = await ready.finish()
    const result = { ...pulled, output: ready.fetched + pulled.output }
    if (!result.ok) return result
    const { hash: saved, name } = await newestStash(directory)
    const own = /autostash/i.test(name) || result.output.includes(`autostash: ${saved.slice(0, 7)}`)
    if (!saved || saved === before.hash || !own) return result
    return {
      ok: false,
      output: `${result.output}\nerror: Pulled, but couldn't reapply local changes. Stash ${saved} is preserved.`,
      mergeStep: "reapply",
      stashBackup: saved,
    }
  }

  const switchRefusal = (directory: string, args: string[]) => {
    const name = args.at(-1) ?? ""
    const revisions = args.includes("--track") ? [`refs/remotes/${name}`] : [`refs/heads/${name}`]
    return checkoutRefusal(directory, revisions, name)
  }

  const checkedSwitch = async (directory: string, runID: string, args: string[]): Promise<GitResult> => {
    const refused = await switchRefusal(directory, args)
    return refused ? { ok: false, output: refused } : switchBranch(directory, runID, args)
  }

  const push = async (directory: string, runID: string, args: string[]): Promise<GitResult> => {
    const refused = await defaultBranchPush(directory)
    return refused ? { ok: false, output: refused } : stream(directory, runID, "git", args)
  }

  // Stashing deletes the folder itself when everything in it is untracked, so steps that stash run from the top level.
  // The session stays in the folder, and its backup is looked up from there.
  const fromTop = async (folder: string, task: (top: string) => Promise<GitResult>) => {
    const result = await task(await topLevel(folder))
    if (result.stashBackup) await mkdir(folder, { recursive: true }).catch(() => undefined)
    return result
  }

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
      return await activity.record(directory, action, () =>
        action === "switch"
          ? checkedSwitch(directory, runID, args)
          : action === "pull"
            ? pull(directory, runID)
            : push(directory, runID, args),
      )
    } finally {
      busy.delete(directory)
    }
  }

  const switchArgs = async (directory: string, branch: string, remote: boolean) => {
    if (!remote) return ["switch", branch]
    // A remote branch switches to its local counterpart, creating a tracking branch the first time.
    const local = branch.slice(branch.indexOf("/") + 1)
    const exists = await capture(directory, ["show-ref", "--verify", "--quiet", `refs/heads/${local}`])
    return exists === undefined ? ["switch", "--track", branch] : ["switch", local]
  }

  const switchStashed = async (
    directory: string,
    runID: string,
    branch: string,
    remote: boolean,
  ): Promise<GitResult> => {
    const args = await switchArgs(directory, branch, remote)
    const status = await localChanges(directory)
    if (!status) return { ok: false, output: "error: Couldn't read git status." }
    if (status.lines.length === 0) return checkedSwitch(directory, runID, args)
    const refused = await switchRefusal(directory, args)
    if (refused) return { ok: false, output: refused }
    const message = `Loom switch to ${args.at(-1)} (${randomUUID()})`
    let output = ""
    const step = async (...stepArgs: string[]) => {
      const result = await stream(directory, runID, "git", stepArgs)
      output += result.output + "\n"
      return result
    }
    const stashed = await stashAll(directory, message, step)
    if ("error" in stashed)
      return {
        ok: false,
        output: output + stashed.error,
        ...(stashed.stashBackup && { stashBackup: stashed.stashBackup }),
      }
    const { saved, reapply } = stashed
    const switched = await switchBranch(directory, runID, args)
    output += switched.output + "\n"
    if (!switched.ok) {
      // Still on the original branch, so the changes go back where they came from.
      if (await reapply()) return { ok: false, output }
      return {
        ok: false,
        output: `${output}error: Couldn't switch or restore local changes. Stash ${saved} (${message}) is preserved.`,
        stashBackup: saved,
      }
    }
    if (!(await reapply()))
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
    const status = await localChanges(directory)
    if (!status) return { ok: false, output: "error: Couldn't read git status." }
    if (status.lines.length === 0) return pull(directory, runID)
    const before = (await capture(directory, ["rev-parse", "--verify", "HEAD"]))?.trim()
    if (!before) return { ok: false, output: "error: Couldn't read HEAD." }
    const ready = await preparePull(stream, directory, runID)
    if ("stopped" in ready) return ready.stopped
    const finish = async () => {
      const pulled = await ready.finish()
      output += pulled.output + "\n"
      return pulled
    }
    let output = ready.fetched
    if (ready.current) return { ok: (await finish()).ok, output }
    const message = `Loom pull (${randomUUID()})`
    const step = async (...args: string[]) => {
      const result = await stream(directory, runID, "git", args)
      output += result.output + "\n"
      return result
    }
    const stashed = await stashAll(directory, message, step)
    if ("error" in stashed)
      return {
        ok: false,
        output: output + stashed.error,
        ...(stashed.stashBackup && { stashBackup: stashed.stashBackup }),
      }
    const { saved, reapply } = stashed
    if (!(await finish()).ok) {
      // A pull that stopped before touching the branch, like a failed fetch, puts the changes back where they were.
      const head = (await capture(directory, ["rev-parse", "--verify", "HEAD"]))?.trim()
      if (head === before && !(await operationInProgress(directory))) {
        if (await reapply()) return { ok: false, output }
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
    if (!(await reapply()))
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

  // Checks a PR out in a clean folder for review: refuses uncommitted changes and branches open in other
  // worktrees, checks out with `gh` (which finds the remotes of the PR's repo and its fork, and tracks a new branch on
  // whichever has it), then fetches the PR's base so the Changes panel can compare against it.
  const reviewCheckout = async (
    directory: string,
    runID: string,
    repo: string,
    number: number,
  ): Promise<ReviewCheckout> => {
    const mismatch = async (): Promise<ReviewCheckout> => ({
      ok: false,
      reason: "mismatch",
      output: (await repoOf(directory, true)) ?? "",
    })
    const source = await remoteFor(directory, repo)
    if (!source) return mismatch()
    const status = await blockingChanges(directory)
    if (!status) return { ok: false, reason: "error", output: "Couldn't read git status." }
    if (status.length > 0) return { ok: false, reason: "dirty", output: status.join("\n").trim() }

    // Without the PR's commits, there's nothing to compare ignored files with. gh needs them too, so this mostly moves
    // its download to the time GitHub takes to describe the PR.
    const [info, head] = await Promise.all([
      reviewPullRequest(repo, number),
      fetchPullRequest(directory, { number, remote: source.name }),
    ])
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
    const [remote, changes] = await Promise.all([remoteFor(directory, repo), blockingChanges(directory)])
    if (!remote) return mismatch()
    if (!changes) return { ok: false, reason: "error", output: "Couldn't read git status." }
    if (changes.length > 0) return { ok: false, reason: "dirty", output: changes.join("\n").trim() }
    if (await operationInProgress(directory))
      return { ok: false, reason: "error", output: "Finish the current Git operation before checking out a review." }
    const revisions = [ref, ...(head.ok ? [head.head] : [])]
    const refused = await checkoutRefusal(directory, revisions, `#${number}`, "check it out again")
    if (refused) return { ok: false, reason: "error", output: refused, branch }
    const gh = (variables?: Record<string, string>) =>
      stream(directory, runID, "gh", ["pr", "checkout", String(number), "--repo", repo, "--branch", branch], variables)
    const first = await withHookTrace(gh)
    let checkout = first.result
    // gh stops at the first git command that fails. When that was only a post-checkout hook, such as Git LFS's without
    // git-lfs, the branch is checked out but may be behind the PR or have nowhere to push to, so gh finishes without it.
    if (!checkout.ok && first.failed("post-checkout") && (await currentBranch(directory)) === branch) {
      const finished = await gh(withoutHooks())
      if (finished.ok) {
        const warning = `\nwarning: Switched to ${branch}, but its post-checkout hook failed.`
        emit(runID, warning)
        checkout = { ok: true, output: checkout.output + finished.output + warning }
      }
    }
    if (!checkout.ok) return { ok: false, reason: "error", output: checkout.output, branch }
    // A missing or protected base only costs the precise comparison, so a failed fetch doesn't fail the review.
    const fetched = await stream(directory, runID, "git", [
      "fetch",
      "--quiet",
      ...(await keepFetchHead(directory)),
      remote.name,
      `+refs/heads/${pr.base}:refs/remotes/${remote.name}/${pr.base}`,
    ])
    // Only the base was fetched, so the next background fetch still runs on schedule.
    if (fetched.ok) await resumeFetching(directory, false)
    return { ok: true, output: checkout.output, branch, base: pr.base }
  }

  return {
    run,
    switchArgs,
    switchStashed: (folder: string, runID: string, branch: string, remote: boolean) =>
      fromTop(folder, (top) => switchStashed(top, runID, branch, remote)),
    pullStashed: (folder: string, runID: string) => fromTop(folder, (top) => pullStashed(top, runID)),
    mergeBase: (folder: string, runID: string, branch: string, base: string, stash: boolean, rebase: boolean) =>
      fromTop(folder, (top) => mergeBase(stream, top, runID, branch, base, stash, rebase)),
    reviewCheckout,
  }
}
export type RepoOperations = ReturnType<typeof createRepoOperations>
