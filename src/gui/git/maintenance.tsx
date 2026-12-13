import { createEffect, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import type { PromptKey, PromptVars } from "../../prompts"
import type { RepoHealth } from "../../rpc/git-types"
import { GIT_FETCH_TICK_MS } from "../git-activity"
import { basename } from "../paths"
import type { GuiContext, GuiStores } from "../plugin-context"

const MAINTENANCE_REMIND_MS = 24 * 60 * 60_000

const MAINTENANCE_SHOWN_KEPT = 100

export type MaintenanceDeps = {
  checkRepoHealth: (fresh?: boolean) => Promise<void>
  ctx: GuiContext
  prompt: (key: PromptKey, vars?: PromptVars) => string
  sendToNewSession: (
    directory: string,
    quote: { text: string; comment: string; label: string; subject: string },
  ) => Promise<void>
  stores: GuiStores
}

export function createMaintenance(deps: MaintenanceDeps) {
  const { checkRepoHealth, ctx, prompt, sendToNewSession, stores } = deps

  // Repository maintenance: the server reads each repo's health when due; a repo with findings gets a reminder that
  // stays until acted on, shown again at most once a day after being closed, and never while muted.
  const [repoHealth, setRepoHealth] = createStore<Record<string, RepoHealth | undefined>>({})
  const maintenanceToasts = new Map<string, { dismiss(): void }>()
  const healthSummary = (health: RepoHealth) => {
    const text = health.issues
      .map((issue) =>
        issue.count === undefined
          ? ctx.t(`maintenance.issue.${issue.kind}`)
          : ctx.plural(`maintenance.issue.${issue.kind}`, issue.count),
      )
      .join(" · ")
    return text.charAt(0).toUpperCase() + text.slice(1)
  }
  const repoName = (repo: string) => repoHealth[repo]?.name ?? basename(repo.replace(/\/\.git\/?$/, ""))
  const closeMaintenanceToast = (repo: string) => {
    maintenanceToasts.get(repo)?.dismiss()
    maintenanceToasts.delete(repo)
  }
  const setMaintenanceMuted = (repo: string, muted: boolean) => {
    if (muted) closeMaintenanceToast(repo)
    stores.maintenanceMuted.update((draft) => {
      const at = draft.repos.indexOf(repo)
      if (at !== -1) draft.repos.splice(at, 1)
      if (muted) draft.repos.push(repo)
      return undefined
    })
  }
  const cleanUpRepo = (health: RepoHealth) => {
    closeMaintenanceToast(health.repo)
    void sendToNewSession(health.directory, {
      text: health.details,
      comment: prompt("git.maintenancePrompt", { repo: health.name }),
      label: ctx.t("maintenance.quoteLabel"),
      subject: `Git maintenance check for ${health.directory}`,
    })
  }
  const remindMaintenance = (health: RepoHealth) => {
    if (stores.maintenanceMuted.value.repos.includes(health.repo)) return
    const shown = stores.maintenanceShown.value.list.find((item) => item.repo === health.repo)?.at ?? 0
    if (Date.now() - shown < MAINTENANCE_REMIND_MS) return
    stores.maintenanceShown.update((draft) => {
      const at = draft.list.findIndex((item) => item.repo === health.repo)
      if (at !== -1) draft.list.splice(at, 1)
      draft.list.push({ repo: health.repo, at: Date.now() })
      if (draft.list.length > MAINTENANCE_SHOWN_KEPT) draft.list.splice(0, draft.list.length - MAINTENANCE_SHOWN_KEPT)
      return undefined
    })
    closeMaintenanceToast(health.repo)
    const handle = ctx.toast.show({
      title: ctx.t("maintenance.title", { name: health.name }),
      description: healthSummary(health),
      persistent: true,
      actions: [
        { label: ctx.t("maintenance.cleanUp"), run: () => cleanUpRepo(health) },
        { label: ctx.t("maintenance.mute"), run: () => setMaintenanceMuted(health.repo, true) },
      ],
    })
    maintenanceToasts.set(health.repo, handle)
  }
  const healthInterval = setInterval(() => void checkRepoHealth(), GIT_FETCH_TICK_MS)
  const onHealthFocus = () => void checkRepoHealth()
  window.addEventListener("focus", onHealthFocus)
  onCleanup(() => {
    clearInterval(healthInterval)
    window.removeEventListener("focus", onHealthFocus)
  })
  createEffect(
    on(
      () => [stores.maintenance.value.enabled, stores.maintenance.value.branches, stores.maintenance.value.stashes],
      ([enabled]) => {
        if (enabled) return void checkRepoHealth(true)
        for (const repo of [...maintenanceToasts.keys()]) closeMaintenanceToast(repo)
      },
      { defer: true },
    ),
  )
  return {
    cleanUpRepo,
    closeMaintenanceToast,
    healthSummary,
    remindMaintenance,
    repoHealth,
    repoName,
    setMaintenanceMuted,
    setRepoHealth,
  }
}
