import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import type { PrCheck } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import type { Details, UpdateMethod } from "../types"
import type { createChecks } from "./checks"
import { clicked } from "./clicked"
import { type createFailure, lostReply } from "./failure"

export type BranchActionsDeps = {
  ctx: Context
  deps: PrPanelDeps
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  prName: (currentPr: Details) => string
  rerunnableRuns: ReturnType<typeof createChecks>["rerunnableRuns"]
  rerunning: Accessor<number | "all" | "failed" | undefined>
  setQuietUpdateOpen: Setter<boolean>
  setRerunning: Setter<number | "all" | "failed" | undefined>
  setUpdateMenuOpen: Setter<boolean>
  setUpdatingBranch: Setter<boolean>
  updateMethod: () => UpdateMethod
  updatingBranch: Accessor<boolean>
  watchRerun: ReturnType<typeof createChecks>["watchRerun"]
}

export function createBranchActions(input: BranchActionsDeps) {
  const {
    ctx,
    deps,
    failure,
    load,
    prName,
    rerunnableRuns,
    rerunning,
    setQuietUpdateOpen,
    setRerunning,
    setUpdateMenuOpen,
    setUpdatingBranch,
    updateMethod,
    updatingBranch,
    watchRerun,
  } = input

  const updateBranch = async (shown: Details, method = updateMethod()) => {
    const currentPr = clicked(shown)
    const rpc = deps.rpc()
    if (!rpc || !currentPr.id || !currentPr.headSha || updatingBranch()) return
    setUpdateMenuOpen(false)
    setQuietUpdateOpen(false)
    setUpdatingBranch(true)
    const fail = failure(ctx.t("pr.updateFailed"), currentPr, {
      action: `update ${prName(currentPr)}'s branch ${currentPr.branch} on GitHub with the latest ${currentPr.base}, by ${method === "rebase" ? "rebasing" : "merging"}, only if its head is still ${currentPr.headSha}`,
      source: "Loom's pull request panel: Update branch",
      command: `gh api graphql (updatePullRequestBranch mutation, id ${currentPr.id}, expectedHeadOid ${currentPr.headSha}, updateMethod ${method.toUpperCase()})`,
      details: [
        {
          label: "Merge state GitHub reported",
          text: `${currentPr.mergeState || "unknown"}${currentPr.behindBy !== undefined ? `, ${currentPr.behindBy} commits behind ${currentPr.base}` : ""}`,
        },
      ],
    })
    try {
      const result = await rpc.githubUpdateBranch({
        prId: currentPr.id,
        sha: currentPr.headSha,
        method,
      })
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      ctx.toast.show({ variant: "success", title: ctx.t("pr.updatedToast", { base: currentPr.base }) })
      await load()
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      setUpdatingBranch(false)
    }
  }

  const rerun = async (shown: Details, check: "failed" | "all" | PrCheck) => {
    const currentPr = clicked(shown)
    const what = typeof check === "string" ? check : clicked(check)
    const rpc = deps.rpc()
    if (!rpc || rerunning() !== undefined) return
    const job = typeof what === "string" ? undefined : what.jobId
    const runs = what === "failed" ? rerunnableRuns(true) : what === "all" ? rerunnableRuns(false) : []
    if (job === undefined && !runs.length) return
    if (what === "all") {
      const ok = await ctx.dialogs.confirm({
        title: ctx.t("pr.rerunAllTitle"),
        description: ctx.plural("pr.rerunAllDescription", runs.length),
        confirm: ctx.t("pr.rerunAll"),
      })
      if (!ok) return
    }
    setRerunning(typeof what === "string" ? what : job)
    const command =
      job !== undefined
        ? `gh run rerun --job ${job} --repo ${currentPr.repo}`
        : runs
            .map((id) => `gh run rerun ${id}${what === "failed" ? " --failed" : ""} --repo ${currentPr.repo}`)
            .join("\n")
    const fail = failure(ctx.t("pr.rerunFailed"), currentPr, {
      action:
        typeof what !== "string"
          ? `re-run the GitHub Actions job "${what.name}" on ${prName(currentPr)}`
          : `re-run ${what === "failed" ? "the failed jobs of" : "every job in"} ${runs.length} GitHub Actions workflow runs on ${prName(currentPr)}`,
      source: `Loom's pull request panel: ${job !== undefined ? "Re-run job" : what === "failed" ? "Re-run failed" : "Re-run all"}`,
      command,
    })
    try {
      const result = await rpc.githubRerunChecks(
        job !== undefined ? { repo: currentPr.repo, job } : { repo: currentPr.repo, runs, failed: what === "failed" },
      )
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      const refused = result.refused ?? []
      ctx.toast.show({
        variant: refused.length ? "default" : "success",
        title: ctx.t("pr.rerunStarted"),
        ...(result.output ? { description: result.output } : {}),
      })
      await watchRerun(
        currentPr,
        what,
        runs.filter((id) => !refused.includes(id)),
      )
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      setRerunning(undefined)
    }
  }
  return { rerun, updateBranch }
}
