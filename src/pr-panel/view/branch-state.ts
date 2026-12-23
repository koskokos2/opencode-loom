import type { Context } from "@opencode/plugin/gui"
import { readRevision } from "../revisions"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, untrack } from "solid-js"
import type { PrCheck, PrConversationComment, ReviewThread } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import { followsOther, inRepo, onPrBranch } from "../pr-branch"
import type { Details, LoadError, PrPreview, PrTarget, ThreadGroup } from "../types"

// Merge states where GitHub has already checked everything else, so a behind branch would have shown as BEHIND had the
// repo required it to be up to date. BLOCKED and the rest can hide that requirement.
const MERGE_ALLOWED_STATES = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"])

export type BranchStateDeps = {
  activeTab: Accessor<"checks" | "threads" | "conversation" | "description">
  blockersOpen: Accessor<boolean>
  closedOrMerged: () => boolean
  composingConvo: Accessor<boolean>
  conversation: Accessor<PrConversationComment[]>
  ctx: Context
  deps: PrPanelDeps
  failingChecks: Accessor<PrCheck[]>
  loadError: Accessor<LoadError | undefined>
  pr: () => Details | undefined
  props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }
  shownGroups: Accessor<ReadonlySet<ThreadGroup> | undefined>
  showPassedChecks: Accessor<boolean>
  updateScrollEdges: (el?: HTMLDivElement) => void
  visibleThreads: () => ReviewThread[]
}

export function createBranchState(input: BranchStateDeps) {
  const {
    activeTab,
    blockersOpen,
    closedOrMerged,
    composingConvo,
    conversation,
    ctx,
    deps,
    failingChecks,
    loadError,
    pr,
    props,
    shownGroups,
    showPassedChecks,
    updateScrollEdges,
    visibleThreads,
  } = input

  // The GitHub repos of the folder's remotes, such as a fork's `upstream`: none without one, absent until read.
  const [folderRepo, setFolderRepo] = createSignal<{ directory: string; origin?: string; repos: readonly string[] }>()
  createEffect(() => {
    const rpc = deps.rpc()
    const directory = props.directory
    if (!rpc || untrack(folderRepo)?.directory === directory) return
    void rpc
      .githubFolderRepos({ directories: [directory] })
      .then((result) => {
        const { repos, remotes } = result as {
          repos: Partial<Record<string, string>>
          remotes?: Partial<Record<string, string[]>>
        }
        const origin = repos[directory]
        if (props.directory === directory)
          setFolderRepo({
            directory,
            ...(origin ? { origin } : {}),
            repos: [...(origin ? [origin] : []), ...(remotes?.[directory] ?? [])],
          })
      })
      .catch(() => undefined)
  })
  // The folder can't check out this PR's branch, so commit comparisons don't apply; also true until the folder's repo
  // is known, so a checkout isn't offered only to fail.
  const otherRepo = () => {
    const known = folderRepo()
    const value = pr()
    if (known?.directory !== props.directory) return true
    if (known.repos.length === 0 || !value) return false
    return !known.repos.some((repo) => inRepo(value, repo))
  }

  const wrongBranch = () => {
    const current = deps.branchOf(props.directory)
    const value = pr()
    if (!current || !value?.branch) return undefined
    const known = folderRepo()
    // Which branch of that name it is shows once the folder's repo is known.
    if (known?.directory !== props.directory && current === value.branch) return undefined
    const git = { ...deps.gitStateOf(props.directory), branch: current }
    return onPrBranch(value, git, known?.origin) ? undefined : current
  }

  const snapshotOf = (value: Details): PrPreview => ({
    repo: value.repo,
    number: value.number,
    branch: value.branch,
    base: value.base,
    title: value.title,
    url: value.url,
    ...(value.id ? { id: value.id } : {}),
    ...(value.headSha ? { headSha: value.headSha } : {}),
    ...(value.baseSha ? { baseSha: value.baseSha } : {}),
  })
  createEffect(() => {
    const value = pr()
    if (value) {
      readRevision(value)
      untrack(() => deps.refreshDetails?.(snapshotOf(value)))
    }
  })

  // A branch whose remote is a URL (as `gh pr checkout` sets up for forks) has no upstream, so git status reports no
  // ahead/behind; those are counted against the PR's head commit instead.
  const compareKey = () => {
    const value = pr()
    const state = deps.gitStateOf(props.directory)
    if (!value?.headSha || !state?.head || state.upstream || state.head === value.headSha || otherRepo())
      return undefined
    return `${props.directory}\n${state.head}\n${value.headSha}`
  }
  const [headDistance, setHeadDistance] = createSignal<{ key: string; ahead?: number; behind?: number }>()
  createEffect(() => {
    const key = compareKey()
    const rpc = deps.rpc()
    const sha = pr()?.headSha
    if (!key || !rpc || !sha || untrack(headDistance)?.key === key) return
    void rpc
      .gitCompare({ directory: props.directory, sha })
      .then((result) => {
        if (compareKey() === key) setHeadDistance({ key, ...(result as { ahead?: number; behind?: number }) })
      })
      .catch(() => undefined)
  })

  // The folder is on the PR's branch but not at its latest commit on GitHub, and isn't merely ahead with unpushed
  // work: there are commits to pull. The count comes from the last fetch; before one, it's known only that some exist.
  const unpulled = () => {
    const value = pr()
    const state = deps.gitStateOf(props.directory)
    if (!value?.headSha || !state?.head || otherRepo() || wrongBranch() || closedOrMerged()) return undefined
    if (state.head === value.headSha || followsOther(value, state.upstream)) return undefined
    let counts: { ahead?: number; behind?: number } = state
    if (!state.upstream) {
      const compared = headDistance()
      if (compared?.key !== compareKey()) return undefined
      counts = compared ?? {}
    }
    if ((counts.ahead ?? 0) > 0 && !counts.behind) return undefined
    return { count: counts.behind ?? 0 }
  }

  const behindBase = () => pr()?.mergeState === "BEHIND" && !closedOrMerged() && pr()?.mergeable !== "CONFLICTING"

  // Behind its base without that blocking the merge: busy bases make this the usual state, so it gets a quiet header
  // control instead of a blocker row.
  const behindQuietly = () =>
    !behindBase() && (pr()?.behindBy ?? 0) > 0 && !closedOrMerged() && pr()?.mergeable !== "CONFLICTING"
  const behindLabel = (currentPr: Details) =>
    ctx.plural(
      MERGE_ALLOWED_STATES.has(currentPr.mergeState) ? "pr.behindNotRequired" : "pr.behindCount",
      currentPr.behindBy ?? 0,
      { base: currentPr.base },
    )

  const blockerSummary = createMemo(() => {
    const currentPr = pr()
    if (!currentPr) return [] as { label: string; severe: boolean }[]
    const items: { label: string; severe: boolean }[] = []
    if (loadError()) items.push({ label: ctx.t("pr.blocker.error"), severe: true })
    if (wrongBranch()) items.push({ label: ctx.t("pr.blocker.branch"), severe: false })
    if (unpulled()) items.push({ label: ctx.t("pr.blocker.unpulled"), severe: false })
    if (behindBase()) items.push({ label: ctx.t("pr.blocker.behind"), severe: false })
    if (currentPr.mergeable === "CONFLICTING" && !closedOrMerged())
      items.push({ label: ctx.t("pr.blocker.conflicts"), severe: true })
    if (failingChecks().length > 0 && !closedOrMerged())
      items.push({ label: ctx.plural("pr.blocker.checks", failingChecks().length), severe: true })
    if (currentPr.draft && !closedOrMerged()) items.push({ label: ctx.t("pr.blocker.draft"), severe: false })
    return items
  })
  const showThreadBar = () => (pr()?.threads.length ?? 0) > 0

  createEffect(() => {
    void activeTab()
    void blockersOpen()
    void showPassedChecks()
    void shownGroups()
    void composingConvo()
    void visibleThreads().length
    void conversation().length
    queueMicrotask(() => updateScrollEdges())
  })
  return {
    behindBase,
    behindLabel,
    behindQuietly,
    blockerSummary,
    otherRepo,
    showThreadBar,
    snapshotOf,
    unpulled,
    wrongBranch,
  }
}
