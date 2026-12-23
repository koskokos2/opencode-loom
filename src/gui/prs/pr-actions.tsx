import type { Accessor, Setter } from "solid-js"
import type { FailurePr } from "../../git-recovery"
import type { PrPreview } from "../../pr-panel/types"
import type { Lane, Scheduler } from "../../requests"
import type { BranchPullRequest, PullRequest, PullRequests } from "../../rpc/github-types"
import type { SprintPullRequests } from "../../rpc/linear-types"
import type { createChangesWiring } from "../changes/changes-wiring"
import type { createPopup } from "../dialog/popup"
import type { createGitState } from "../git/git-state"
import type { createPanels } from "../panels"
import type { GuiContext, LoomClient } from "../plugin-context"
import { SERVER } from "../plugin-context"
import type { LoadedPr, PrReadiness } from "../pr-types"
import type { createMoves } from "../sessions/moves"
import type { createBranchPrs } from "./branch-prs"
import type { createPrDetails } from "./pr-details"
import type { PrLoads } from "./pr-loads"
import { merges } from "./merge-tracking"
import type { LoadStep, PrsLoad } from "./refresh-rows"

export type PrActionsDeps = {
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  ctx: GuiContext
  currentDialog: ReturnType<typeof createPopup>["currentDialog"]
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitRpc: () => LoomClient | undefined
  isPr: ReturnType<typeof createPrDetails>["isPr"]
  loads: PrLoads
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  prChangesKey: ReturnType<typeof createChangesWiring>["prChangesKey"]
  prPanel: ReturnType<typeof createPanels>["prPanel"]
  prs: Accessor<PullRequests | undefined>
  requests: Scheduler
  savePrDetails: ReturnType<typeof createPrDetails>["savePrDetails"]
  scheduleBranchPrs: ReturnType<typeof createBranchPrs>["scheduleBranchPrs"]
  setPrs: Setter<PullRequests | undefined>
  setPrsLoadedAt: Setter<number>
  setPrsRefreshError: Setter<string | undefined>
  setPrTarget: ReturnType<typeof createPanels>["setPrTarget"]
  setSprint: Setter<SprintPullRequests | undefined>
  sprint: Accessor<SprintPullRequests | undefined>
  whenRouted: ReturnType<typeof createMoves>["whenRouted"]
}

/** What either list left out, said once when both say the same. */
const bothNotices = (...notices: (string | undefined)[]) =>
  [...new Set(notices.filter((text) => !!text))].join(" ") || undefined

export function createPrActions(deps: () => PrActionsDeps) {
  // Loads you asked for, such as opening the PRs tab, go ahead of the sidebar's own background reads.
  const loadPrs = async (lane: Lane = "interactive") => {
    const {
      gitDirectories,
      gitRpc,
      loads,
      prs,
      requests,
      scheduleBranchPrs,
      setPrs,
      setPrsLoadedAt,
      setPrsRefreshError,
    } = deps()
    const direct = gitRpc()
    if (!direct || loads.prsLoading()) return
    const rpc = requests.wrap(direct, lane)
    void merges(deps().ctx).refresh(rpc)
    loads.setPrsLoad({ mine: "running", requested: "running", statuses: "waiting", count: 0 })
    const step = (change: (load: PrsLoad) => Partial<PrsLoad>) =>
      loads.setPrsLoad((load) => load && { ...load, ...change(load) })
    const listed = (result: PullRequests | undefined): LoadStep => (result?.status === "ok" ? "done" : "failed")
    const failed = (result: PullRequests) => {
      if (prs()?.status === "ok" && result.status === "error") {
        setPrsRefreshError(result.message?.split("\n")[0] ?? "")
        return
      }
      setPrsRefreshError(undefined)
      setPrs(result)
    }
    try {
      const directories = gitDirectories()
      // Mine and Review requested load side by side, each list first and its review decisions and checks (GitHub's
      // slowest fields) after, so Mine's rows show as soon as their own search returns.
      const listOf = (only: "mine" | "requested") => rpc.githubPullRequestList({ directories, only })
      const mineList = listOf("mine")
      const requestedList = listOf("requested")
        .catch(() => undefined)
        .then((result) => {
          step(() => ({ requested: listed(result) }))
          return result
        })
      // Until the statuses arrive, a PR that was already listed keeps the ones it had, so a refresh doesn't flicker.
      const known = new Map(
        [...(prs()?.prs ?? []), ...(prs()?.requested ?? [])].map((pr) => [`${pr.repo}#${pr.number}`, pr]),
      )
      const keep = (list: PullRequest[]) =>
        list.map((pr) => {
          const old = known.get(`${pr.repo}#${pr.number}`)
          return old ? { ...pr, review: old.review, checks: old.checks, mergeState: old.mergeState } : pr
        })
      // Only your own PRs need the merge state, for the sidebar's mark; it slows GitHub's answer down.
      const fillStatuses = async (list: PullRequest[], merge = false) => {
        const ids = list.flatMap((pr) => (pr.id ? [pr.id] : []))
        if (ids.length === 0) return
        // `count` is the PRs whose statuses are still on their way.
        step((load) => ({ statuses: "running", count: load.count + ids.length }))
        // A server from before `merge` refuses it; review decisions and checks still come without it.
        const statuses = await rpc
          .githubPullRequestStatuses(merge ? { ids, merge } : { ids })
          .catch(() => (merge ? rpc.githubPullRequestStatuses({ ids }) : undefined))
          .catch(() => undefined)
        step((load) => {
          const count = load.count - ids.length
          return { count, statuses: count > 0 ? "running" : statuses ? "done" : "failed" }
        })
        if (!statuses) return
        const fill = (items: PullRequest[]) =>
          items.map((pr) => {
            const status = pr.id ? statuses.statuses[pr.id] : undefined
            return status ? { ...pr, ...status } : pr
          })
        setPrs((current) =>
          current?.status === "ok"
            ? { ...current, prs: fill(current.prs), requested: current.requested && fill(current.requested) }
            : current,
        )
      }

      const mine = await mineList.catch(() => undefined)
      if (mine) step(() => ({ mine: listed(mine) }))
      if (!mine) {
        // A server from before the split only offers the full list.
        const full = await rpc.githubPullRequests({ directories })
        if (full.status !== "ok") return failed(full)
        setPrsRefreshError(undefined)
        setPrs(full)
        setPrsLoadedAt(Date.now())
        scheduleBranchPrs(true)
        return
      }
      if (mine.status !== "ok") return failed(mine)
      const previous = prs()
      // Review requested keeps its last list, if any, until its own search returns.
      setPrs({
        ...mine,
        prs: keep(mine.prs),
        requested: previous?.status === "ok" ? previous.requested : undefined,
        notice: mine.notice ?? previous?.notice,
      })
      setPrsLoadedAt(Date.now())
      scheduleBranchPrs(true)
      const mineStatuses = fillStatuses(mine.prs, true)

      const requested = await requestedList
      const reason = requested?.message?.split("\n")[0]
      setPrsRefreshError(
        requested?.status === "ok" && requested.requested
          ? undefined
          : [deps().ctx.t("prs.step.requested"), reason].filter(Boolean).join(": "),
      )
      if (requested?.status === "ok" && requested.requested) {
        const waiting = keep(requested.requested)
        const notice = bothNotices(mine.notice, requested.notice)
        setPrs((current) => (current?.status === "ok" ? { ...current, requested: waiting, notice } : current))
        await Promise.all([mineStatuses, fillStatuses(waiting)])
      } else await mineStatuses
    } catch (cause) {
      failed({ status: "error", message: String(cause), repos: [], folders: {}, prs: [] })
    } finally {
      loads.setPrsLoad(undefined)
    }
  }
  const failurePr = (directory: string): FailurePr | undefined => {
    const { branchPr } = deps()
    const pr = branchPr(directory)
    return pr && pr.state !== "merged"
      ? {
          repo: pr.repo,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          branch: pr.branch,
          base: pr.base,
          headSha: pr.headSha,
        }
      : undefined
  }

  // Lists of other people's PRs know only the review decision, so their dot shows only that: red for changes
  // requested, green once approved.
  const reviewReadiness = (pr: BranchPullRequest): PrReadiness | undefined =>
    pr.state !== "open"
      ? undefined
      : pr.review === "CHANGES_REQUESTED"
        ? "attention"
        : pr.review === "APPROVED"
          ? "ready"
          : undefined
  // Opens a PR for review in `directory` without checking it out: the PR panel, with the PR's Changes tab beside it.
  const openPrPreview = async (
    directory: string,
    pr: Pick<PullRequest, "repo" | "number" | "title" | "url" | "branch" | "base" | "id">,
  ) => {
    const { currentDialog, newSession } = deps()
    currentDialog()?.close()
    const sessionID = await newSession(directory)
    if (!sessionID) return
    openPrWithChanges(sessionID, {
      repo: pr.repo,
      number: pr.number,
      branch: pr.branch,
      base: pr.base ?? "",
      title: pr.title,
      url: pr.url,
      ...(pr.id ? { id: pr.id } : {}),
    })
  }
  // The review starts on the PR; its Changes tab waits beside it.
  const openPrWithChanges = (sessionID: string, pr: PrPreview) => {
    const { ctx, prChangesKey, prPanel, savePrDetails, setPrTarget, whenRouted } = deps()
    setPrTarget(sessionID, { repo: pr.repo, number: pr.number })
    if (pr.base) savePrDetails(pr)
    if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
    whenRouted(sessionID, () => {
      const session = ctx.sessions.current()
      if (!session) return
      ctx.layout.open(prPanel.panelKey, session)
      ctx.layout.open(prChangesKey(session, pr), session, { tab: "append" })
    })
  }

  // Clicking a folder's PR icon opens the PR panel on the current session when it belongs to that folder,
  // otherwise starts (or reuses an empty) session in that folder.
  const openFolderPr = async (directory: string, pr: BranchPullRequest) => {
    const { ctx, newSession, prPanel, setPrTarget, whenRouted } = deps()
    const current = ctx.sessions.current()
    const sessionID = current?.directory === directory ? current.id : await newSession(directory)
    if (!sessionID) return
    setPrTarget(sessionID, { repo: pr.repo, number: pr.number })
    if (ctx.sessions.current()?.id !== sessionID) ctx.tabs.open({ server: SERVER, id: sessionID }, { focus: true })
    whenRouted(sessionID, () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(prPanel.panelKey, session)
    })
  }
  // Applies what the PR panel just loaded to the PRs tab's lists, ahead of their next refresh.
  const setListedPrStatus = (target: LoadedPr, waiting: number) => {
    merges(deps().ctx).observe(target)
    const { isPr, prs, setPrs, setSprint, sprint } = deps()
    const { review, checks, mergeState, draft, updated, title } = target
    const moreThreads = !!target.missing?.threads || undefined
    const closed = target.state === "CLOSED" || target.state === "MERGED"
    const stale = (pr: PullRequest) =>
      isPr(pr, target) &&
      (closed ||
        pr.review !== review ||
        pr.checks !== checks ||
        pr.mergeState !== mergeState ||
        pr.draft !== draft ||
        pr.waiting !== waiting ||
        pr.moreThreads !== moreThreads ||
        pr.updated !== updated ||
        pr.title !== title)
    const patch = <T extends PullRequest>(list: T[]) =>
      closed
        ? list.filter((pr) => !isPr(pr, target))
        : list.map((pr) =>
            stale(pr) ? { ...pr, review, checks, mergeState, draft, waiting, moreThreads, updated, title } : pr,
          )
    const listed = prs()
    if (listed?.status === "ok" && [...listed.prs, ...(listed.requested ?? [])].some(stale))
      setPrs({ ...listed, prs: patch(listed.prs), requested: listed.requested && patch(listed.requested) })
    const linked = sprint()
    if (linked?.status === "ok" && linked.tickets.some((ticket) => ticket.prs.some(stale)))
      setSprint({ ...linked, tickets: linked.tickets.map((ticket) => ({ ...ticket, prs: patch(ticket.prs) })) })
  }
  return { failurePr, loadPrs, openFolderPr, openPrPreview, openPrWithChanges, reviewReadiness, setListedPrStatus }
}
