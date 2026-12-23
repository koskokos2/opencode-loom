import type { FailurePr, FailureReport, FailureState } from "../../git-recovery"
import type { GitResult } from "../../rpc/git-types"
import { basename } from "../paths"
import type { GuiContext, LoomClient } from "../plugin-context"
import type { createBaseState } from "./base-state"
import type { createRunGit } from "./run-git"
import { createGitActivity } from "./activity"
import { failures } from "./failures"

export type MergeAndDiscardDeps = {
  baseState: ReturnType<typeof createBaseState>["baseState"]
  confirmIfRunning: (directory: string, title: string) => Promise<boolean>
  ctx: GuiContext
  failurePr: (directory: string) => FailurePr | undefined
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  freshGitState: ReturnType<typeof createBaseState>["freshGitState"]
  gitRpc: () => LoomClient | undefined
  prepareGit: (directory: string, steps: () => Promise<void>) => Promise<void>
  runGit: ReturnType<typeof createRunGit>["runGit"]
  runningInside: (directory: string) => boolean
  stateSnapshot: (directory: string) => FailureState | undefined
  terminalText: (raw: string) => string
}

export function createMergeAndDiscard(deps: MergeAndDiscardDeps) {
  const {
    baseState,
    confirmIfRunning,
    ctx,
    failurePr,
    fixFailure,
    freshGitState,
    gitRpc,
    prepareGit,
    runGit,
    runningInside,
    stateSnapshot,
    terminalText,
  } = deps
  const { gitActivity, inspect } = createGitActivity(deps)
  const mergeBase = (directory: string, expected: { branch: string; base: string }, rebase = false) =>
    prepareGit(directory, async () => {
      const state = baseState(directory)
      if (!state?.count || state.base !== expected.base || state.branch !== expected.branch) return
      const { base, branch, label } = state
      const action = rebase ? "rebase" : "merge"
      if (!(await confirmIfRunning(directory, ctx.t(`git.title.${action}`)))) return
      // The user may have edited files since the sidebar's last status check.
      const fresh = await freshGitState(directory)
      if (fresh?.branch !== branch || fresh.base !== base || !baseState(directory)?.count) return
      const changes = fresh.changes
      // Rebasing commits already on the upstream means the next push has to replace them. A base branch tracking
      // its own origin only replays commits that aren't pushed yet. A fork checkout's commits came from the fork.
      const pushedTo = !rebase || fresh.upstream === `origin/${base}` ? undefined : (fresh.upstream ?? fresh.tracking)
      if (pushedTo || changes) {
        const ok = await ctx.dialogs.confirm({
          title: ctx.t(rebase ? "git.rebaseBase" : "git.mergeBase", { base: label }),
          description: [
            pushedTo ? ctx.t("git.rebasePushedWarning", { branch, upstream: pushedTo }) : "",
            changes ? ctx.t(rebase ? "git.stashRebaseWarning" : "git.stashWarning", { base: label, branch }) : "",
          ]
            .filter(Boolean)
            .join(" "),
          confirm: changes ? ctx.t(rebase ? "git.stashRebase" : "git.stashMerge") : ctx.t("git.rebaseConfirm"),
        })
        if (!ok) return
      }
      runGit({
        action,
        directory,
        target: label,
        start: (rpc, runID) => rpc.gitMergeBase({ directory, runID, branch, base, stash: changes > 0, rebase }),
        fix: {
          action: rebase ? `rebase ${branch} onto origin/${base}` : `merge origin/${base} into ${branch}`,
          command: rebase
            ? `git -c rebase.updateRefs=false rebase --no-autostash origin/${base}`
            : `git merge ${branch === base ? "--ff" : "--no-ff"} --no-edit --no-autostash --no-overwrite-ignore -m "Merge origin/${base} into ${branch}" origin/${base}`,
          source: rebase ? "Loom's Rebase onto base branch" : "Loom's Merge base branch",
          pr: failurePr(directory),
          details: [
            ...(changes
              ? [
                  {
                    label: "How Loom ran it",
                    text: `stashed all ${changes} local changes including untracked files, ran the ${action}, then reapplied the stash with --index`,
                  },
                ]
              : []),
            ...(pushedTo
              ? [
                  {
                    label: "Note",
                    text: `${branch} was already pushed to ${pushedTo}; I accepted that the next push has to be a force push`,
                  },
                ]
              : []),
          ],
        },
      })
    })
  const copyText = (text: string, title: string) =>
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(
        () => ctx.toast.show({ variant: "success", title }),
        () => ctx.toast.show({ variant: "error", title: ctx.t("folder.copyFailed") }),
      )
  const discardChanges = (directory: string) =>
    prepareGit(directory, async () => {
      const folder = basename(directory)
      const fresh = await freshGitState(directory)
      if (!fresh) return
      if (!fresh.changes)
        return void ctx.toast.show({ variant: "default", title: ctx.t("folder.discardNone", { folder }) })
      const ok = await ctx.dialogs.confirm({
        title: ctx.plural("folder.discardTitle", fresh.changes, { folder }),
        description: [ctx.t("folder.discardDescription"), runningInside(directory) ? ctx.t("git.runningWarning") : ""]
          .filter(Boolean)
          .join(" "),
        confirm: ctx.t("folder.discard"),
        danger: true,
      })
      if (!ok) return
      await discardAll(directory)
    })
  // Stashes everything uncommitted in the folder, reporting how it went. True when nothing was left behind. A checkout
  // leaves nested repositories alone, so with `nestedStay` they don't count.
  const discardAll = async (directory: string, source = "Loom's Discard changes", nestedStay = false) => {
    const rpc = gitRpc()
    if (!rpc) return false
    const folder = basename(directory)
    const at = Date.now()
    const state = stateSnapshot(directory)
    const result = (await rpc.gitDiscardAll({ directory }).catch((cause: unknown) => ({
      ok: false,
      output: cause instanceof Error ? cause.message : String(cause),
    }))) as GitResult
    const backup = result.stashBackup
    const remaining = result.remaining?.filter((path) => !nestedStay || !path.endsWith("/")) ?? []
    const left = remaining.length
      ? ctx.t("folder.discardRemaining", {
          paths: [...remaining.slice(0, 3), ...(remaining.length > 3 ? ["…"] : [])].join(", "),
        })
      : ""
    const fixAction = {
      label: ctx.t("git.fixInSession"),
      run: () =>
        void fixFailure({
          action: "move every uncommitted change in this folder into a named stash, leaving it at its last commit",
          source,
          directory,
          at,
          state,
          details: [
            { label: "Paths left in place", text: remaining.join("\n") },
            { label: "Stash Loom made", text: result.stashBackup ?? "" },
          ],
          command: `git stash push --include-untracked -m "Loom discard in ${folder} (…)" -- . (ignored files stay; nested repositories are left out)`,
          output: terminalText(result.output),
        }),
    }
    failures(ctx).report(
      directory,
      "discard",
      result.ok && !left
        ? undefined
        : {
            title: ctx.t("folder.discardFailed", { folder }),
            detail: ctx.t("git.details"),
            reveal: () =>
              ctx.toast.show({
                variant: "error",
                title: ctx.t("folder.discardFailed", { folder }),
                description: left || terminalText(result.output),
                actions: [fixAction],
              }),
          },
    )
    // git stashes nothing, and reports success, when the changes it counted are all outside this folder or are
    // things it can't stash, like nested repositories.
    if (result.ok && !/^Saved working directory/m.test(result.output)) {
      if (nestedStay && !left) return true
      ctx.toast.show(
        left
          ? {
              variant: "error",
              title: ctx.t("folder.discardFailed", { folder }),
              description: left,
              actions: [fixAction],
            }
          : { variant: "default", title: ctx.t("folder.discardNone", { folder }) },
      )
    } else if (result.ok)
      ctx.toast.show({
        variant: "success",
        title: ctx.t("folder.discarded", { folder }),
        actions: backup
          ? [
              { label: ctx.t("activity.view"), run: () => gitActivity(directory) },
              { label: ctx.t("activity.restore"), run: () => inspect(directory, backup) },
            ]
          : undefined,
        description: [
          result.stashBackup ? ctx.t("folder.discardedBackup", { stash: result.stashBackup.slice(0, 7) }) : "",
          left,
        ]
          .filter(Boolean)
          .join(" "),
      })
    else
      ctx.toast.show({
        variant: "error",
        title: ctx.t("folder.discardFailed", { folder }),
        description: terminalText(result.output),
        actions: backup
          ? [{ label: ctx.t("activity.inspect"), run: () => inspect(directory, backup) }, fixAction]
          : [fixAction],
      })
    return result.ok && !left
  }
  return { copyText, discardAll, discardChanges, mergeBase, gitActivity }
}
