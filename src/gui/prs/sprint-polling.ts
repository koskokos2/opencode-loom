import type { Accessor, Setter } from "solid-js"
import { createEffect, onCleanup, untrack } from "solid-js"
import { prKey } from "../../pr-queue"
import type { Lane, Scheduler } from "../../requests"
import type { PullRequest, PullRequests } from "../../rpc/github-types"
import type { SprintPullRequest, SprintPullRequests } from "../../rpc/linear-types"
import type { createGitState } from "../git/git-state"
import type { createLinearAccount } from "../linear/linear-account"
import type { GuiStores, LoomClient } from "../plugin-context"
import { patchTickets } from "./panel-reads"
import type { PrLoads } from "./pr-loads"
import { PRS_REFRESH_MS } from "./refresh"

const PRS_STALE_MS = 60_000
// The server answers for this many PRs at a time.
const STATUS_IDS = 100

// How long the PRs tab must stay selected before it loads, so Tab cycling past it doesn't run gh.
const PRS_TAB_DELAY_MS = 300

export type SprintPollingDeps = {
  checkLinear: ReturnType<typeof createLinearAccount>["checkLinear"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitRpc: () => LoomClient | undefined
  hiddenTeamsKey: ReturnType<typeof createLinearAccount>["hiddenTeamsKey"]
  loadPrs: (lane?: Lane) => Promise<void>
  loads: PrLoads
  prs: Accessor<PullRequests | undefined>
  prsLoadedAt: Accessor<number>
  requests: Scheduler
  setLinearReady: ReturnType<typeof createLinearAccount>["setLinearReady"]
  setSprint: Setter<SprintPullRequests | undefined>
  setSprintLoadedAt: Setter<number>
  setSprintRefreshError: Setter<string | undefined>
  setSprintTriedAt: Setter<number>
  sprint: Accessor<SprintPullRequests | undefined>
  sprintTriedAt: Accessor<number>
  stores: GuiStores
}

export function createSprintPolling(deps: () => SprintPollingDeps) {
  const loadSprint = async (force = false, poll = false, lane: Lane = poll ? "background" : "interactive") => {
    const {
      gitDirectories,
      gitRpc,
      hiddenTeamsKey,
      loads,
      prs,
      requests,
      setLinearReady,
      setSprint,
      setSprintLoadedAt,
      setSprintRefreshError,
      setSprintTriedAt,
      sprint,
      stores,
    } = deps()
    const direct = gitRpc()
    if (!direct || loads.sprintLoading()) return
    const rpc = requests.wrap(direct, lane)
    clearTimeout(sprintPoll)
    const overlay = loads.panelReads.since()
    loads.repeat.delete("sprint")
    loads.setSprintLoad({ ...(poll ? {} : { list: "running" as const }), statuses: "waiting", count: 0 })
    if (!poll) {
      setSprintTriedAt(Date.now())
      statusAsked = new Set()
    }
    const teamsKey = hiddenTeamsKey()
    let refreshing = false
    const failed = (result: SprintPullRequests) => {
      if (result.status === "unavailable" && !result.refreshing) setLinearReady(false)
      // GitHub can fail while Linear is still loading; keep asking so the list fills in once both answer.
      refreshing = !!result.refreshing
      const linear = result.status === "unavailable" || result.status === "needs-auth"
      if (sprint()?.status === "ok" && !linear) {
        setSprintRefreshError(result.message?.split("\n")[0] ?? "")
        // The list kept on screen came from a refresh that is no longer being followed.
        setSprint((current) =>
          current?.status === "ok" ? { ...current, refreshing: false, progress: undefined } : current,
        )
        return
      }
      setSprintRefreshError(undefined)
      setSprint(result)
    }
    try {
      const result = await rpc.linearSprintPrs({
        directories: gitDirectories(),
        force,
        hiddenTeams: [...stores.sprintTeams.value.hidden],
        poll,
      })
      const listed = result.status === "ok" ? "done" : "failed"
      loads.setSprintLoad((load) => load && { ...load, ...(load.list ? { list: listed } : {}) })
      if (result.status !== "ok") return failed(result)
      // Review decisions and checks already known, from the last load or the other lists, show until fresh ones
      // arrive, so a refresh doesn't flicker.
      const known = new Map<string, PullRequest>()
      for (const pr of [...(prs()?.prs ?? []), ...(prs()?.requested ?? [])]) known.set(prKey(pr), pr)
      for (const ticket of sprint()?.tickets ?? []) for (const pr of ticket.prs) known.set(prKey(pr), pr)
      const keep = (pr: SprintPullRequest) => {
        const old = known.get(prKey(pr))
        return old ? { ...pr, review: old.review, checks: old.checks } : pr
      }
      setSprintRefreshError(result.refreshError?.split("\n")[0])
      setSprint({ ...result, tickets: patchTickets(result.tickets, (rows) => overlay(rows.map(keep))) })
      setSprintLoadedAt(result.at ?? Date.now())
      refreshing = !!result.refreshing
      const ids = [
        ...new Set(result.tickets.flatMap((ticket) => ticket.prs.flatMap((pr) => (pr.id ? [pr.id] : [])))),
      ].filter((id) => !statusAsked.has(id))
      if (ids.length === 0) return
      for (const id of ids) statusAsked.add(id)
      loads.setSprintLoad((load) => load && { ...load, statuses: "running", count: ids.length })
      for (let at = 0; at < ids.length; at += STATUS_IDS) {
        const batch = ids.slice(at, at + STATUS_IDS)
        const statuses = await rpc.githubPullRequestStatuses({ ids: batch }).catch(() => undefined)
        if (!statuses) continue
        setSprint((current) =>
          current?.status === "ok"
            ? {
                ...current,
                tickets: patchTickets(current.tickets, (rows) =>
                  overlay(
                    rows.map((pr) => {
                      const status = pr.id ? statuses.statuses[pr.id] : undefined
                      return status ? { ...pr, ...status } : pr
                    }),
                  ),
                ),
              }
            : current,
        )
      }
    } catch (cause) {
      failed({ status: "error", message: String(cause), cycles: [], tickets: [], folders: {} })
    } finally {
      loads.setSprintLoad(undefined)
      // Only now, as a poll that comes due during a load is dropped and statuses can take longer than the wait.
      if (refreshing && sprintWatchers > 0) pollLater()
      // Teams changed while this load ran: it's out of date already.
      if (hiddenTeamsKey() !== teamsKey) setSprintTriedAt(0)
      if (loads.repeat.has("sprint")) void loadSprint(false, false, "background")
    }
  }
  // While the server refreshes behind a result it already had, the list asks again every SPRINT_POLL_MS (without
  // starting another refresh) until it's done, but only while the Sprint list is on screen.
  const SPRINT_POLL_MS = 1_500
  let sprintPoll: ReturnType<typeof setTimeout> | undefined
  const sprintPollTimer = () => sprintPoll
  const pollLater = () => {
    clearTimeout(sprintPoll)
    sprintPoll = setTimeout(() => void loadSprint(false, true), SPRINT_POLL_MS)
  }
  let sprintWatchers = 0
  // PRs whose review decision and checks were asked for since the last full load; polls only ask for new ones.
  let statusAsked = new Set<string>()

  const watchPrLists = (showSprint: () => boolean) => {
    const { checkLinear, loadPrs, loads, prsLoadedAt, sprint, sprintTriedAt } = deps()
    const { sprintLoading } = loads
    const start = setTimeout(() => {
      if (Date.now() - prsLoadedAt() > PRS_STALE_MS) void loadPrs()
    }, PRS_TAB_DELAY_MS)
    const timer = setInterval(() => {
      if (document.hidden || !document.hasFocus()) return
      void loadPrs("background")
      if (showSprint()) void loadSprint(false, false, "background")
    }, PRS_REFRESH_MS)
    onCleanup(() => {
      clearTimeout(start)
      clearInterval(timer)
    })
    untrack(checkLinear)
    // Like the tab itself, the Sprint list loads only once it has stayed selected for a moment.
    createEffect(() => {
      if (!showSprint()) return
      sprintWatchers++
      // Coming back while the server was still filling the list in picks the polling up again.
      if (untrack(() => sprint()?.refreshing) && !untrack(sprintLoading)) {
        pollLater()
      }
      onCleanup(() => {
        sprintWatchers--
        if (sprintWatchers === 0) clearTimeout(sprintPoll)
      })
    })
    createEffect(() => {
      if (!showSprint() || sprintLoading()) return
      if (Date.now() - sprintTriedAt() <= PRS_STALE_MS) return
      const wait = setTimeout(() => void loadSprint(), PRS_TAB_DELAY_MS)
      onCleanup(() => clearTimeout(wait))
    })
  }
  return { loadSprint, sprintPollTimer, watchPrLists }
}
