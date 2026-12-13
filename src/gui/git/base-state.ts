import type { Accessor } from "solid-js"
import { createEffect, on } from "solid-js"
import { GIT_STATUS_PRIORITY, type GitCheck, type GitState } from "../../rpc/git-types"
import type { BranchPullRequest } from "../../rpc/github-types"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"

export type BaseStateDeps = {
  applyGit: (seq: number, directories: string[], states: GitState[], checks?: GitCheck[]) => void
  branch: (directory: string) => string | undefined
  branchPr: (directory: string) => BranchPullRequest | undefined
  branchPrs: Accessor<Partial<Record<string, BranchPullRequest>>>
  ctx: GuiContext
  gitDirectories: Accessor<string[]>
  gitRpc: () => LoomClient | undefined
  gitStates: Accessor<Partial<Record<string, GitState>>>
  nextGitSeq: () => number
  refreshGitFor: (directories: string[]) => Promise<void>
  stores: GuiStores
}

export function createBaseState(deps: BaseStateDeps) {
  const {
    applyGit,
    branch,
    branchPr,
    branchPrs,
    ctx,
    gitDirectories,
    gitRpc,
    gitStates,
    nextGitSeq,
    refreshGitFor,
    stores,
  } = deps

  // The branch Changes compares a folder's commits with: the base of the PR open for the checked-out branch (it can
  // be retargeted), else the base recorded when Review PR checked the branch out (a fork's local branch name matches
  // no PR), else the repo's default branch.
  const commitBase = (directory: string) => {
    const current = branch(directory)
    if (!current) return undefined
    const pr = branchPrs()[directory]
    if (pr && pr.branch === current && pr.state !== "merged" && pr.base) return pr.base
    return stores.reviewBases.value.list.find((item) => item.directory === directory && item.branch === current)?.base
  }

  // The latest commit of the PR open for a fork checkout's branch: the server counts ahead and behind against it,
  // since git status can't.
  const forkHead = (directory: string) => {
    const pr = branchPr(directory)
    if (!gitStates()[directory]?.tracking || !pr?.headSha || pr.state === "merged") return undefined
    return pr.headSha
  }

  function baseHints(directories: string[]) {
    return directories.flatMap((directory) => {
      const base = commitBase(directory)
      const head = forkHead(directory)
      const current = branch(directory)
      return (base || head) && current
        ? [{ directory, branch: current, ...(base ? { base } : {}), ...(head ? { head } : {}) }]
        : []
    })
  }
  createEffect(
    on(
      () => baseHints(gitDirectories()),
      (hints, previous = []) => {
        const old = new Map(previous.map((hint) => [hint.directory, hint]))
        const changed = new Set<string>()
        for (const { directory, branch: hintBranch, base, head } of hints) {
          const hint = old.get(directory)
          if (hint?.branch !== hintBranch || hint.base !== base || hint.head !== head) changed.add(directory)
          old.delete(directory)
        }
        for (const directory of old.keys()) changed.add(directory)
        if (changed.size > 0) void refreshGitFor([...changed])
      },
      { defer: true },
    ),
  )

  const baseState = (directory: string) => {
    const state = gitStates()[directory]
    const preferred = commitBase(directory)
    if (
      state?.branch &&
      state.base &&
      state.baseBehind !== undefined &&
      (state.branch === state.base || branchPr(directory)?.state !== "merged") &&
      (!preferred || preferred === state.base)
    )
      return {
        branch: state.branch,
        base: state.base,
        label: state.branch === state.base ? `origin/${state.base}` : state.base,
        count: state.baseBehind,
      }
  }
  // Reads the folder's status now rather than trusting the sidebar's last periodic check; undefined after a failure,
  // which is reported.
  const freshGitState = async (directory: string) => {
    const rpc = gitRpc()
    if (!rpc) return undefined
    try {
      const seq = nextGitSeq()
      const { states, checks } = (await rpc.gitState({
        directories: [directory],
        bases: baseHints([directory]),
        priorities: { [directory]: GIT_STATUS_PRIORITY.current },
        fresh: true,
      })) as {
        states: GitState[]
        checks?: GitCheck[]
      }
      applyGit(seq, [directory], states, checks)
      return states[0]
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("git.statusFailed") })
      return undefined
    }
  }
  return { baseHints, baseState, commitBase, freshGitState }
}
