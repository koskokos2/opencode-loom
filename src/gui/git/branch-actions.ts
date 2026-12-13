import type { Accessor } from "solid-js"
import { type FailurePr, PUSH_COMMAND } from "../../git-recovery"
import type { GitBranch, GitResult } from "../../rpc/git-types"
import { basename, isInside } from "../paths"
import type { GuiContext, LoomClient } from "../plugin-context"
import type { createBranchPrs } from "../prs/branch-prs"
import type { ProjectRow, SessionRow } from "../session-types"
import type { createActivity } from "../sidebar/activity"
import type { createBaseState } from "./base-state"
import type { createGitState } from "./git-state"
import type { createGitSummary } from "./git-summary"
import type { createRunGit } from "./run-git"

export type BranchActionsDeps = {
  branch: ReturnType<typeof createBranchPrs>["branch"]
  commitBase: ReturnType<typeof createBaseState>["commitBase"]
  ctx: GuiContext
  failurePr: (directory: string) => FailurePr | undefined
  gitRpc: () => LoomClient | undefined
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  prepareGit: ReturnType<typeof createGitSummary>["prepareGit"]
  projects: Accessor<ProjectRow[]>
  runGit: ReturnType<typeof createRunGit>
  running: ReturnType<typeof createActivity>["running"]
  scheduleBranchPrs: ReturnType<typeof createBranchPrs>["scheduleBranchPrs"]
  sessions: Accessor<SessionRow[] | undefined>
}

export function createBranchActions(deps: BranchActionsDeps) {
  const {
    branch,
    commitBase,
    ctx,
    failurePr,
    gitRpc,
    gitStates,
    prepareGit,
    projects,
    runGit,
    running,
    scheduleBranchPrs,
    sessions,
  } = deps

  // Includes sessions opened in a folder under the worktree, since git actions change their files too, but not ones
  // in another worktree placed inside it, which git actions here leave alone.
  const runningInside = (directory: string) => {
    const nested = projects()
      .flatMap((project) => project.directories)
      .filter((other) => other !== directory && isInside(directory, other))
    return (sessions() ?? []).some(
      (session) =>
        isInside(directory, session.directory) &&
        !nested.some((other) => isInside(other, session.directory)) &&
        running(session.id),
    )
  }
  const confirmIfRunning = async (directory: string, title: string) => {
    if (!runningInside(directory)) return true
    return ctx.dialogs.confirm({
      title,
      description: ctx.t("git.runningWarning"),
      confirm: ctx.t("git.continue"),
    })
  }

  const pull = (directory: string) =>
    prepareGit(directory, async () => {
      if (!(await confirmIfRunning(directory, ctx.t("git.title.pull")))) return
      runPull(directory)
    })

  // A pull that local changes would block offers to stash them, pull, then reapply them; only a stashed pull that
  // still fails goes to Fix in new session.
  const runPull = (directory: string, stash = false) => {
    const target = branch(directory)
    runGit({
      action: "pull",
      directory,
      start: (rpc, runID) => rpc.gitPull({ directory, runID, ...(stash && { stash: true }) }) as Promise<GitResult>,
      retry: stash
        ? undefined
        : {
            label: ctx.t("git.stashPull"),
            when: (done) =>
              /would be overwritten by (?:merge|checkout)|commit your changes or stash them|commit or stash them|cannot pull with rebase/i.test(
                done.output,
              ),
            run: () => runPull(directory, true),
          },
      fix: {
        action: target ? `pull ${target} into this folder` : "pull into this folder",
        command: "git pull --progress",
        source: stash ? "Loom's Pull, retried as Stash, pull and reapply" : "Loom's Pull",
        pr: failurePr(directory),
        details: stash
          ? [
              {
                label: "How Loom ran it",
                text: "stashed all local changes including untracked files, pulled, then reapplied the stash with --index",
              },
            ]
          : undefined,
      },
    })
  }

  const push = (directory: string) => {
    const target = branch(directory)
    runGit({
      action: "push",
      directory,
      start: (rpc, runID) => rpc.gitPush({ directory, runID }) as Promise<GitResult>,
      // A fork checkout counts ↑ against the PR's latest commit, which only the PR refresh brings in.
      onDone: (done) => {
        if (done.ok && gitStates()[directory]?.tracking) scheduleBranchPrs(true)
      },
      fix: {
        action: target ? `push ${target}` : "push the checked-out branch",
        command: PUSH_COMMAND,
        source: "Loom's Push",
        pr: failurePr(directory),
      },
    })
  }

  const switchBranch = (directory: string) => prepareGit(directory, () => pickAndSwitch(directory))
  const checkoutBranch = (directory: string, name: string) =>
    prepareGit(directory, () => checkoutNamed(directory, name))

  const pickAndSwitch = async (directory: string) => {
    const rpc = gitRpc()
    if (!rpc) return
    let list: { current?: string; defaultBranch?: string; home?: string; branches: GitBranch[] }
    try {
      list = (await rpc.gitBranches({ directory })) as {
        current?: string
        defaultBranch?: string
        home?: string
        branches: GitBranch[]
      }
    } catch {
      ctx.toast.show({
        variant: "error",
        title: ctx.t("git.branchesFailed"),
      })
      return
    }
    const branches = list.branches.filter((branch) => branch.remote || branch.name !== list.current)
    // The folder's base leads the list unless it's already checked out: a linked worktree's own branch, else where
    // its work goes (its PR's target, else the repo's default), as the local branch when there is one, else origin's.
    const baseName =
      list.home ??
      commitBase(directory) ??
      list.defaultBranch ??
      ["main", "master"].find((name) =>
        list.branches.some((branch) => branch.name === name || branch.name === `origin/${name}`),
      )
    const base =
      baseName && baseName !== list.current
        ? (branches.find((branch) => !branch.remote && branch.name === baseName) ??
          branches.find((branch) => branch.remote && branch.name === `origin/${baseName}`))
        : undefined
    const choice = await ctx.dialogs.select<GitBranch>({
      title: ctx.t("git.switchTitle", { folder: basename(directory) }),
      placeholder: ctx.t("git.switchPlaceholder"),
      options: (base ? [base, ...branches.filter((branch) => branch !== base)] : branches).map((branch) => ({
        title: branch.name,
        value: branch,
        group: ctx.t(branch.remote ? "git.remoteBranches" : "git.localBranches"),
        description:
          [
            branch === base ? ctx.t("git.baseBranch") : undefined,
            branch.worktree ? ctx.t("git.openIn", { folder: basename(branch.worktree) }) : undefined,
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
      })),
    })
    if (!choice) return
    if (choice.worktree) {
      await ctx.dialogs.alert({
        title: ctx.t("git.switchTitle", { folder: basename(directory) }),
        description: ctx.t("git.branchInUse", {
          branch: choice.name,
          folder: choice.worktree,
        }),
      })
      return
    }
    const target = choice.remote ? choice.name.slice(choice.name.indexOf("/") + 1) : choice.name
    if (!(await confirmIfRunning(directory, ctx.t("git.title.switch")))) return
    runSwitch(directory, target, choice)
  }

  // A switch that local changes would overwrite offers to stash them, switch, then reapply them on the new branch.
  const runSwitch = (directory: string, target: string, choice: GitBranch, stash = false) =>
    runGit({
      action: "switch",
      directory,
      target,
      start: (rpc, runID) =>
        rpc.gitSwitch({
          directory,
          runID,
          branch: choice.name,
          remote: choice.remote,
          ...(stash && { stash: true }),
        }) as Promise<GitResult>,
      retry: stash
        ? undefined
        : {
            label: ctx.t("git.stashSwitch"),
            when: (done) => /would be overwritten by checkout|commit your changes or stash them/i.test(done.output),
            run: () => runSwitch(directory, target, choice, true),
          },
      fix: {
        action: `switch this folder to branch ${target}`,
        command: choice.remote
          ? `git switch --track ${choice.name} (or git switch ${target} if that local branch exists)`
          : `git switch ${choice.name}`,
        source: stash ? "Loom's Switch branch, retried as Stash, switch and reapply" : "Loom's Switch branch",
        details: [
          { label: "Chosen branch", text: choice.remote ? `${choice.name} (remote)` : `${choice.name} (local)` },
          ...(stash
            ? [
                {
                  label: "How Loom ran it",
                  text: "stashed all local changes including untracked files, switched, then reapplied the stash with --index",
                },
              ]
            : []),
        ],
      },
    })

  const checkoutNamed = async (directory: string, name: string) => {
    const rpc = gitRpc()
    if (!rpc) return
    let list: { current?: string; branches: GitBranch[] }
    try {
      list = (await rpc.gitBranches({ directory })) as { current?: string; branches: GitBranch[] }
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("git.branchesFailed") })
      return
    }
    const match =
      list.branches.find((item) => !item.remote && item.name === name) ??
      list.branches.find((item) => item.remote && item.name === `origin/${name}`) ??
      list.branches.find((item) => item.remote && item.name.slice(item.name.indexOf("/") + 1) === name)
    if (!match) {
      await pickAndSwitch(directory)
      return
    }
    if (match.worktree) {
      await ctx.dialogs.alert({
        title: ctx.t("git.switchTitle", { folder: basename(directory) }),
        description: ctx.t("git.branchInUse", { branch: match.name, folder: match.worktree }),
      })
      return
    }
    if (!(await confirmIfRunning(directory, ctx.t("git.title.switch")))) return
    runSwitch(directory, name, match)
  }
  return { checkoutBranch, confirmIfRunning, pull, push, runningInside, switchBranch }
}
