import type { ServerRef } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import type { Lane, Scheduler } from "../../requests"
import { Loom } from "../../rpc"
import type { BranchPullRequest, BranchPullRequests, PullRequests } from "../../rpc/github-types"
import { GIT_DEBOUNCE_MS } from "../git-activity"
import type { createBaseState } from "../git/base-state"
import type { createGitState } from "../git/git-state"
import type { GuiContext, GuiStores } from "../plugin-context"
import { retryDelay } from "../plugin-context"
import type { LoadedPr, PrFact, PrReadiness } from "../pr-types"
import type { createPrDetails } from "./pr-details"

// Each branch PR load holds one of the window's few connections to the server for a GitHub round trip, so the first
// waits until OpenCode's own startup requests are done.
const BRANCH_PRS_STARTUP_MS = 3_000

// The folders' branch PRs: one batched GraphQL call costing a single rate-limit point, so it can refresh often.
const BRANCH_PRS_REFRESH_MS = 30_000

export type BranchPrsDeps = {
  baseState: ReturnType<typeof createBaseState>["baseState"]
  ctx: GuiContext
  gitDirectories: ReturnType<typeof createGitState>["gitDirectories"]
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  isDisposed: () => boolean
  isPr: ReturnType<typeof createPrDetails>["isPr"]
  loadPrs: (lane?: Lane) => Promise<void>
  prs: Accessor<PullRequests | undefined>
  requests: Scheduler
  saveSnapshot: () => void
  server: () => ServerRef | undefined
  snapshot: GuiStores["snapshot"]["value"]
  stores: GuiStores
}

export function createBranchPrs(deps: BranchPrsDeps) {
  const {
    baseState,
    ctx,
    gitDirectories,
    gitStates,
    isDisposed,
    isPr,
    loadPrs,
    prs,
    requests,
    saveSnapshot,
    server,
    snapshot,
    stores,
  } = deps

  // The plugin's own git check reports the branch together with the counts, so prefer it and fall back to
  // OpenCode's tracking until the first check returns or for folders it cannot read.
  const synced = new Set<string>()
  const branch = (directory: string) => {
    const state = gitStates()[directory]
    if (state) return state.branch
    const data = server()?.data
    if (!data) return undefined
    if (!synced.has(directory)) {
      synced.add(directory)
      void data.location.vcs.sync({ directory }).catch(() => synced.delete(directory))
    }
    return data.location.vcs.info({ directory })?.branch.current
  }

  const [branchPrs, setBranchPrs] = createSignal<Partial<Record<string, BranchPullRequest>>>(
    Object.fromEntries(snapshot.prs.map(({ directory, ...pr }) => [directory, pr])),
  )
  let branchPrsDisabled = false
  const branchPrsOff = () => branchPrsDisabled
  let branchPrsGen = 0
  // Until a load succeeds, a failed one retries with backoff rather than waiting for the next refresh.
  let branchPrsLoaded = false
  let branchPrsRetry = 0
  const branchPrsHoldUntil = Date.now() + BRANCH_PRS_STARTUP_MS
  let branchPrTimer: ReturnType<typeof setTimeout> | undefined
  // One load runs at a time; asks meanwhile share a single follow-up, forced if any of them was.
  let branchPrsRunning = false
  let branchPrsAgain: boolean | undefined
  const branchPairs = createMemo(() =>
    gitDirectories().flatMap((directory) => {
      const current = branch(directory)
      return current ? [{ directory, branch: current }] : []
    }),
  )
  const loadBranchPrs = async (force = false) => {
    const ref = server()
    const folders = branchPairs()
    if (!ref || folders.length === 0) return
    if (branchPrsDisabled && !force) return
    if (branchPrsRunning) {
      branchPrsAgain = !!branchPrsAgain || force
      return
    }
    branchPrsRunning = true
    const current = ++branchPrsGen
    try {
      const rpc = ref.client.rpc(Loom)
      const result = (await requests.schedule("background", () => rpc.githubBranchPullRequests({ folders }), {
        label: "githubBranchPullRequests",
      })) as BranchPullRequests
      if (current !== branchPrsGen) return
      branchPrsLoaded = true
      if (result.status === "missing" || result.status === "logged-out") {
        branchPrsDisabled = true
        setBranchPrs({})
        saveSnapshot()
        return
      }
      if (result.status === "ok") {
        branchPrsDisabled = false
        setBranchPrs(result.prs)
        saveSnapshot()
        // gh works, so the PRs tab's list is fetched now rather than when the tab first opens.
        if (prs() === undefined) void loadPrs("background")
      }
    } catch {
      if (isDisposed() || branchPrsLoaded || current !== branchPrsGen) return
      clearTimeout(branchPrTimer)
      branchPrTimer = setTimeout(() => void loadBranchPrs(force), retryDelay(branchPrsRetry++))
    } finally {
      branchPrsRunning = false
      const again = branchPrsAgain
      branchPrsAgain = undefined
      if (again !== undefined && !isDisposed()) void loadBranchPrs(again)
    }
  }
  const scheduleBranchPrs = (force = false) => {
    clearTimeout(branchPrTimer)
    const wait = Math.max(GIT_DEBOUNCE_MS, branchPrsHoldUntil - Date.now())
    branchPrTimer = setTimeout(() => void loadBranchPrs(force), wait)
  }
  createKeyed(
    () =>
      branchPairs()
        .map((item) => `${item.directory}\0${item.branch}`)
        .join("\n"),
    () => scheduleBranchPrs(),
  )
  const branchPrInterval = setInterval(() => {
    if (!document.hidden && document.hasFocus()) void loadBranchPrs()
  }, BRANCH_PRS_REFRESH_MS)
  onCleanup(() => {
    clearTimeout(branchPrTimer)
    clearInterval(branchPrInterval)
  })
  // Applies what the PR panel just loaded to the folders showing that PR, ahead of the sidebar's next refresh.
  const setBranchPrStatus = (target: LoadedPr, waiting: number) => {
    const { review, checks, mergeState, title } = target
    const state = target.state === "MERGED" ? "merged" : target.draft ? "draft" : "open"
    const approvals = target.reviewers.filter((reviewer) => reviewer.state === "approved").length
    const current = branchPrs()
    let next: typeof current | undefined
    for (const [dir, pr] of Object.entries(current)) {
      if (!pr || !isPr(pr, target)) continue
      if (target.state === "CLOSED") {
        next ??= { ...current }
        delete next[dir]
        continue
      }
      if (
        pr.title === title &&
        pr.state === state &&
        pr.waiting === waiting &&
        pr.review === review &&
        pr.checks === checks &&
        pr.mergeState === mergeState &&
        (pr.approvals ?? 0) === approvals
      )
        continue
      next ??= { ...current }
      next[dir] = { ...pr, state, waiting, review, checks, mergeState, approvals, title }
    }
    if (!next) return
    // Drops any sidebar load already in flight, which may have been answered before the panel's load.
    branchPrsGen++
    setBranchPrs(next)
    saveSnapshot()
  }
  const branchPr = (directory: string) => {
    const current = branchPrs()[directory]
    return current && current.branch === branch(directory) ? current : undefined
  }
  // The panel keys PRs by the repo name of whatever opened it, and a folder's remote URL may differ in case. Lists are
  // in write order, so the last match is the latest.
  const prEntries = <T extends { key: string }>(list: readonly T[], key: string) =>
    list.filter((entry) => entry.key.toLowerCase() === key.toLowerCase())
  const dropPrEntries = (list: { key: string }[], key: string) => {
    for (let index = list.length - 1; index >= 0; index--)
      if (list[index].key.toLowerCase() === key.toLowerCase()) list.splice(index, 1)
  }
  const prEntry = <T extends { key: string }>(list: readonly T[], repo: string, number: number) =>
    prEntries(list, `${repo}#${number}`).at(-1)
  const unreadOf = (repo: string, number: number) => prEntry(stores.convoUnread.value.list, repo, number)?.count ?? 0
  // Someone else commented after the PR panel last loaded this PR, or on a PR never loaded there.
  const commentedSince = (pr: BranchPullRequest) => {
    if (!pr.othersCommentedAt || !stores.convoLatest.ready()) return false
    const loaded = prEntry(stores.convoLatest.value.list, pr.repo, pr.number)?.at
    return loaded === undefined || pr.othersCommentedAt > loaded
  }
  // The one mark beside an open PR's icon, most urgent first: attention (changes requested, failing checks or
  // conflicts), unresolved (review threads waiting for you, or unread conversation comments on your own PR, since
  // reading them is only tracked here and nothing you do on GitHub clears them), running (checks in progress),
  // waiting (blocked though reviews are satisfied; GitHub reports BEHIND only when an up-to-date branch is required
  // and nothing else blocks), ready (mergeable with reviews satisfied), or none worth showing. Reviews are satisfied
  // when approved, or when the repo requires none and GitHub reports no review decision.
  const prReadiness = (pr: BranchPullRequest): PrReadiness | undefined => {
    if (pr.state !== "open") return undefined
    if (pr.review === "CHANGES_REQUESTED" || pr.checks === "FAILURE" || pr.checks === "ERROR") return "attention"
    if (pr.mergeState === "DIRTY") return "attention"
    if ((pr.waiting ?? 0) > 0) return "unresolved"
    if (!pr.byOthers && (unreadOf(pr.repo, pr.number) > 0 || commentedSince(pr))) return "unresolved"
    if (pr.checks === "PENDING" || pr.checks === "EXPECTED") return "running"
    const reviewed = pr.review !== "REVIEW_REQUIRED"
    if (pr.mergeState === "BEHIND" || (pr.mergeState === "BLOCKED" && reviewed)) return "waiting"
    if ((pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS") && reviewed) return "ready"
    return undefined
  }
  const prStateLabel = (pr: BranchPullRequest) =>
    ctx.t(pr.state === "draft" ? "prs.draft" : pr.state === "merged" ? "pr.merged" : "pr.open")
  // What GitHub reported about an open PR's review, checks and merging, one fact each, plus how far an unmerged PR's
  // folder is behind its base as of the last fetch.
  const prFacts = (pr: BranchPullRequest, directory?: string): PrFact[] => {
    const unread = pr.state === "merged" ? 0 : unreadOf(pr.repo, pr.number)
    const unreadFact: PrFact[] =
      unread > 0
        ? [{ label: ctx.plural("prs.unreadComments", unread), tone: "new" }]
        : pr.state !== "merged" && commentedSince(pr)
          ? [{ label: ctx.t("prs.newComments"), tone: "new" }]
          : []
    const base = pr.state !== "merged" && directory ? baseState(directory) : undefined
    const baseFact: PrFact[] = base?.count
      ? [{ label: ctx.t("git.baseBehind", { base: base.label, count: base.count }), tone: "neutral" }]
      : []
    if (pr.state !== "open") return [...baseFact, ...unreadFact]
    const facts: PrFact[] = []
    if (pr.review === "APPROVED") {
      const approvals = pr.approvals ?? 0
      facts.push({
        label: approvals > 1 ? ctx.t("prs.approvedCount", { count: approvals }) : ctx.t("prs.approved"),
        tone: "good",
      })
    }
    if (pr.review === "CHANGES_REQUESTED") facts.push({ label: ctx.t("prs.changes"), tone: "bad" })
    if (pr.review === "REVIEW_REQUIRED") facts.push({ label: ctx.t("prs.reviewRequired"), tone: "neutral" })
    if (pr.checks === "SUCCESS") facts.push({ label: ctx.t("prs.checksPassed"), tone: "good" })
    if (pr.checks === "FAILURE" || pr.checks === "ERROR") facts.push({ label: ctx.t("prs.checksFailed"), tone: "bad" })
    if (pr.checks === "PENDING" || pr.checks === "EXPECTED")
      facts.push({ label: ctx.t("prs.checksRunning"), tone: "wait" })
    if (pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS")
      facts.push({ label: ctx.t("pr.readyToMerge"), tone: "good" })
    if (pr.mergeState === "DIRTY") facts.push({ label: ctx.t("pr.conflicts"), tone: "bad" })
    if (pr.mergeState === "BEHIND") facts.push({ label: ctx.t("prs.behindBlocks"), tone: "neutral" })
    facts.push(...baseFact)
    // GitHub doesn't say which rule blocks, so the line shows only when no other fact accounts for it.
    const blockExplained =
      pr.review === "REVIEW_REQUIRED" ||
      pr.review === "CHANGES_REQUESTED" ||
      (!!pr.checks && pr.checks !== "SUCCESS") ||
      !!pr.waiting
    if (pr.mergeState === "BLOCKED" && !blockExplained) facts.push({ label: ctx.t("pr.blocked"), tone: "neutral" })
    if (pr.waiting) facts.push({ label: ctx.plural("prs.waitingForYou", pr.waiting), tone: "new" })
    return [...facts, ...unreadFact]
  }
  // One line for screen readers; the tooltip shows the same as a card.
  const prSummary = (pr: BranchPullRequest, directory?: string, showRepo?: boolean) =>
    [
      `${showRepo ? `${pr.repo.split("/").pop()} ` : ""}#${pr.number}`,
      prStateLabel(pr),
      ...prFacts(pr, directory).map((fact) => fact.label),
    ].join(" · ") + ` — ${pr.title}`
  // `showRepo` names the repository where no folder row next to the icon does.
  const PrTooltip = (props: { pr: BranchPullRequest; directory?: string; showRepo?: boolean }) => (
    <div class="wts-pr-tip">
      <div class="wts-pr-tip-head">
        <Show when={props.showRepo}>
          <span class="wts-pr-tip-repo">{props.pr.repo.split("/").pop()}</span>
        </Show>
        <span class="wts-pr-tip-num">#{props.pr.number}</span>
        <span class="wts-pr-tip-state" data-state={props.pr.state}>
          {prStateLabel(props.pr)}
        </span>
      </div>
      <div class="wts-pr-tip-title">{props.pr.title}</div>
      <Show when={prFacts(props.pr, props.directory).length > 0}>
        <div class="wts-pr-tip-facts">
          <For each={prFacts(props.pr, props.directory)}>
            {(fact) => (
              <span class="wts-pr-tip-fact" data-tone={fact.tone}>
                <span class="wts-pr-tip-glyph" aria-hidden="true">
                  <Show when={fact.tone !== "wait"} fallback={<span class="wts-spinner" />}>
                    {fact.tone === "good" ? "✓" : fact.tone === "bad" ? "✕" : "•"}
                  </Show>
                </span>
                {fact.label}
              </span>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
  return {
    branch,
    branchPr,
    branchPrs,
    branchPrsOff,
    dropPrEntries,
    loadBranchPrs,
    prEntries,
    prFacts,
    prReadiness,
    prSummary,
    PrTooltip,
    scheduleBranchPrs,
    setBranchPrStatus,
  }
}
