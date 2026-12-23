import { loomRpc } from "../../rpc-client"
import type { ServerRef } from "@opencode/plugin/gui"
import { type FailureReport, failureReportText } from "../../git-recovery"
import type { PromptKey, PromptVars } from "../../prompts"
import type { Scheduler } from "../../requests"
import type { GuiContext, GuiStores } from "../plugin-context"
import type { createSessionStart } from "../session-start"
import type { createSessionList } from "../sessions/session-list"
import { folderBatches } from "./folder-batches"
import type { createGitState } from "./git-state"
import type { createMaintenance } from "./maintenance"
import type { createWorktreeRemoval } from "./worktree-removal"

export type RepoHealthDeps = {
  closeMaintenanceToast: ReturnType<typeof createMaintenance>["closeMaintenanceToast"]
  ctx: GuiContext
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  isDisposed: ReturnType<typeof createSessionList>["isDisposed"]
  prompt: (key: PromptKey, vars?: PromptVars) => string
  remindMaintenance: ReturnType<typeof createMaintenance>["remindMaintenance"]
  requests: Scheduler
  sendToNewSession: ReturnType<typeof createSessionStart>["sendToNewSession"]
  server: () => ServerRef | undefined
  setRepoHealth: ReturnType<typeof createMaintenance>["setRepoHealth"]
  stores: GuiStores
  toFailureState: ReturnType<typeof createWorktreeRemoval>["toFailureState"]
}

export function createRepoHealth(deps: RepoHealthDeps) {
  const {
    closeMaintenanceToast,
    ctx,
    gitDirectories,
    gitStates,
    isDisposed,
    prompt,
    remindMaintenance,
    requests,
    sendToNewSession,
    server,
    setRepoHealth,
    stores,
    toFailureState,
  } = deps
  // What the sidebar last read of the folder, kept with a failure so the agent can tell what changed since.
  const stateSnapshot = (directory: string) => {
    const state = gitStates()[directory]
    return state ? toFailureState(state) : undefined
  }
  // Sends a failed action to the agent in a fresh session: the report quoted, with the generic recovery prompt
  // unless `comment` replaces it. The session starts in the folder the action ran in, or `in`.
  const fixFailure = (report: FailureReport, options: { comment?: string; in?: string } = {}) =>
    sendToNewSession(options.in ?? report.directory, {
      text: failureReportText(report),
      comment: options.comment ?? prompt("fix.actionPrompt", { action: report.action }),
      label: report.source.replace(/^Loom's /, ""),
      subject: `Failed: ${report.action}, in ${report.directory}`,
    })
  let healthChecking = false
  let healthAgain: boolean | undefined
  // Background checks run only in the focused window, like fetches; the server decides which repos are due.
  const checkRepoHealth = async (fresh = false) => {
    const ref = server()
    const settings = stores.maintenance.value
    const directories = gitDirectories()
    if (!ref || isDisposed() || !settings.enabled || directories.length === 0 || document.hidden) return
    if (!fresh && !document.hasFocus()) return
    if (healthChecking) {
      healthAgain = healthAgain || fresh
      return
    }
    healthChecking = true
    try {
      const rpc = loomRpc(ref.client)
      for (const batch of folderBatches(directories)) {
        const { repos } = await requests.schedule(
          fresh ? "interactive" : "maintenance",
          () =>
            rpc.gitHealth(
              {
                directories: batch,
                branches: settings.branches,
                stashes: settings.stashes,
                ...(fresh ? { fresh: true } : {}),
              },
              { signal: ctx.signal },
            ),
          { label: "gitHealth", signal: ctx.signal },
        )
        if (isDisposed() || !stores.maintenance.value.enabled) return
        for (const health of repos) {
          if (health.issues.length === 0) {
            setRepoHealth(health.repo, undefined)
            closeMaintenanceToast(health.repo)
            continue
          }
          setRepoHealth(health.repo, health)
          remindMaintenance(health)
        }
      }
    } catch {
      // The server part may still be loading; the next tick retries.
    } finally {
      healthChecking = false
      if (healthAgain !== undefined && !isDisposed()) {
        const again = healthAgain
        healthAgain = undefined
        void checkRepoHealth(again)
      }
    }
  }
  return { checkRepoHealth, fixFailure, stateSnapshot }
}
