import type { ServerRef, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX } from "solid-js"
import { createSignal, onCleanup, Show } from "solid-js"
import type { FailureReport, FailureState } from "../../git-recovery"
import { onPrBranch } from "../../pr-panel/pr-branch"
import type { PrPreview } from "../../pr-panel/types"
import type { BranchPullRequest, PullRequest, ReviewCheckout, ReviewPrItem } from "../../rpc/github-types"
import type { DialogTab } from "../dialog/dialog-types"
import type { createNewSessionFlow } from "../dialog/new-session"
import { createPrStep } from "../dialog/pr-step"
import { createReviewStep } from "../dialog/review-step"
import { relativeTime, serverError } from "../format"
import type { createGitState } from "../git/git-state"
import type { createMergeAndDiscard } from "../git/merge-discard"
import type { createRunGit } from "../git/run-git"
import { basename } from "../paths"
import type { GuiContext, GuiStores, LoomClient } from "../plugin-context"
import type { PrPick, PrReadiness, PrStepState, ReviewCandidate, ReviewStepState, ReviewTarget } from "../pr-types"
import type { createBranchPrs } from "../prs/branch-prs"
import type { ProjectRow, SessionRow } from "../session-types"
import type { createMoves } from "../sessions/moves"
import type { createActivity } from "../sidebar/activity"

const REVIEW_FOLDERS_KEPT = 50

const REVIEW_BASES_KEPT = 100

type Origins = Partial<Record<string, string>>

export type ReviewFlowDeps = {
  branchPr: ReturnType<typeof createBranchPrs>["branchPr"]
  confirmIfRunning: (directory: string, title: string) => Promise<boolean>
  ctx: GuiContext
  currentDialog: () => { close(): void } | undefined
  discardAll: ReturnType<typeof createMergeAndDiscard>["discardAll"]
  endPrStep: () => void
  endReviewStep: (target: ReviewTarget | undefined) => void
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  gitRpc: () => LoomClient | undefined
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  isMac: boolean
  labelNow: ReturnType<typeof createActivity>["labelNow"]
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  openDialog: (tab?: DialogTab) => void
  openPrPreview: (
    directory: string,
    pr: Pick<PullRequest, "repo" | "number" | "title" | "url" | "branch" | "base" | "id">,
  ) => Promise<void>
  openPrWithChanges: (sessionID: string, pr: PrPreview) => void
  prepareGit: (directory: string, steps: () => Promise<void>) => Promise<void>
  projects: Accessor<ProjectRow[]>
  prReadiness: ReturnType<typeof createBranchPrs>["prReadiness"]
  prSummary: ReturnType<typeof createBranchPrs>["prSummary"]
  PrTooltip: ReturnType<typeof createBranchPrs>["PrTooltip"]
  readGitBatches: ReturnType<typeof createGitState>["readGitBatches"]
  reviewReadiness: (pr: BranchPullRequest) => PrReadiness | undefined
  runGit: ReturnType<typeof createRunGit>["runGit"]
  running: ReturnType<typeof createActivity>["running"]
  runningInside: (directory: string) => boolean
  scheduleLoad: (withProjects: boolean) => void
  server: () => ServerRef | undefined
  sessions: Accessor<SessionRow[] | undefined>
  setAliasFolder: ReturnType<typeof createNewSessionFlow>["setAliasFolder"]
  setMoveStep: ReturnType<typeof createMoves>["setMoveStep"]
  stateSnapshot: (directory: string) => FailureState | undefined
  stores: GuiStores
  ui: Ui
  withSiblingWorktrees: ReturnType<typeof createGitState>["withSiblingWorktrees"]
}

export function createReviewFlow(deps: ReviewFlowDeps) {
  const {
    branchPr,
    confirmIfRunning,
    ctx,
    currentDialog,
    discardAll,
    endPrStep,
    endReviewStep,
    fixFailure,
    gitRpc,
    gitStates,
    isMac,
    labelNow,
    newSession,
    openDialog,
    openPrPreview,
    openPrWithChanges,
    prepareGit,
    projects,
    prReadiness,
    prSummary,
    PrTooltip,
    readGitBatches,
    reviewReadiness,
    runGit,
    running,
    runningInside,
    scheduleLoad,
    server,
    sessions,
    setAliasFolder,
    setMoveStep,
    stateSnapshot,
    stores,
    ui,
    withSiblingWorktrees,
  } = deps

  // Review PR: asks which PR, checks it out (a branch open in another worktree is refused on the server), then opens
  // a session with the PR panel and Changes on all its commits. `preset` skips the PR picker, for a pull request
  // already chosen elsewhere, and asks which folder to use instead.
  // A folder with uncommitted work can't take the checkout, so the PR goes into a new worktree of the same project,
  // next to that work. OpenCode creates and registers it, so it appears in the sidebar like any other worktree.
  const reviewProject = (source: string) => projects().find((item) => item.directories.includes(source))
  // Named after the repository folder so review worktrees stay recognizable outside OpenCode.
  const reviewWorktreeName = (source: string, pr: ReviewPrItem) =>
    `${basename(reviewProject(source)?.canonical ?? source)}-pr-${pr.number}`
  const reviewWorktree = async (source: string, pr: ReviewPrItem) => {
    const ref = server()
    const project = reviewProject(source)
    if (!ref || !project) {
      ctx.toast.show({ variant: "error", title: ctx.t("review.worktreeFailed") })
      return undefined
    }
    try {
      const created = await ref.client.worktree.create({
        projectID: project.id,
        from: source,
        name: reviewWorktreeName(source, pr),
      })
      scheduleLoad(true)
      return created.directory
    } catch (cause) {
      const message = serverError(cause).message
      const name = reviewWorktreeName(source, pr)
      const at = Date.now()
      const state = stateSnapshot(source)
      ctx.toast.show({
        variant: "error",
        title: ctx.t("review.worktreeFailed"),
        description: message,
        actions: [
          {
            label: ctx.t("git.fixInSession"),
            run: () =>
              void fixFailure({
                action: `create a new worktree named ${name} next to this folder, to check out pull request ${pr.repo}#${pr.number} for review`,
                source: "Loom's Review PR, in a new worktree",
                directory: source,
                at,
                state,
                pr: {
                  repo: pr.repo,
                  number: pr.number,
                  title: pr.title,
                  url: pr.url,
                  branch: pr.branch,
                  base: pr.base,
                },
                details: [
                  {
                    label: "How Loom runs it",
                    text: "asks OpenCode to create and register the worktree from this folder; the PR is checked out there afterwards",
                  },
                ],
                output: message,
              }),
          },
        ],
      })
      return undefined
    }
  }

  // "panel" opens the PR panel in the folder without touching git. "dirty" asks what to do with the folder's
  // uncommitted changes first; "discard" stashes them away, then checks out.
  // Held ⇧ or ⌥ in the pop-up: a PR that isn't checked out opens without checking it out.
  const [noCheckoutKey, setNoCheckoutKey] = createSignal(false)
  const wantsNoCheckout = (event?: MouseEvent) => !!event && (event.altKey || event.shiftKey || noCheckoutKey())
  // ⌥ held in the pop-up, which on the New tab asks for a model alias even when a choice has been remembered.
  const [askAliasKey, setAskAliasKey] = createSignal(false)
  // A fork's branch can share its name with the base repository's, and then the folder's origin helps tell them apart.
  const readOrigins = async (rpc: LoomClient, source: string, pr: ReviewPrItem): Promise<Origins> => {
    if (!pr.fork) return {}
    const directories = reviewProject(source)?.directories ?? [source]
    const found = await rpc.githubFolderRepos({ directories }).catch(() => undefined)
    return found?.repos ?? {}
  }
  // Every worktree of the project, with what the review would do there. A folder with uncommitted work can't take
  // the checkout; while the PR's branch is checked out somewhere, git won't check it out anywhere else.
  const reviewCandidates = (source: string, pr: ReviewPrItem, origins: Origins): ReviewCandidate[] => {
    const project = projects().find((item) => item.directories.includes(source))
    const directories = project ? project.directories : [source]
    const states = gitStates()
    const holder = directories.find((directory) => onPrBranch(pr, states[directory], origins[directory]))
    return directories.map((directory) => {
      const state = states[directory]
      const onBranch = directory === holder
      const changes = state?.changes ?? 0
      const busy = (sessions() ?? []).some((session) => session.directory === directory && running(session.id))
      const reason = onBranch
        ? undefined
        : holder
          ? ctx.t("review.reasonHeld", { folder: basename(holder) })
          : changes > 0
            ? ctx.plural("review.reasonDirty", changes)
            : undefined
      return { directory, branch: state?.branch, onBranch, changes, running: busy, reason }
    })
  }
  const reviewFolderOf = (source: string) => {
    const project = projects().find((item) => item.directories.includes(source))
    return project ? stores.reviewFolders.value.list.find((item) => item.project === project.id) : undefined
  }
  const rememberReviewFolder = (source: string, directory: string) => {
    const project = projects().find((item) => item.directories.includes(source))
    if (!project) return
    stores.reviewFolders.update((draft) => {
      const index = draft.list.findIndex((item) => item.project === project.id)
      if (index !== -1) draft.list.splice(index, 1)
      draft.list.push({ project: project.id, directory })
      if (draft.list.length > REVIEW_FOLDERS_KEPT) draft.list.splice(0, draft.list.length - REVIEW_FOLDERS_KEPT)
      return undefined
    })
  }

  // Asks where to review, as a step in the pop-up (opening it when needed). Every worktree is listed, plus a new
  // worktree, even for a lone folder; folders that can't take the checkout are disabled with the reason.
  const [reviewStep, setReviewStep] = createSignal<ReviewStepState>()
  // Set when the step opened the pop-up itself, so going back closes it rather than showing the tabs.
  const [reviewOpenedPopup, setReviewOpenedPopup] = createSignal(false)
  const backFromReviewStep = () => {
    if (reviewOpenedPopup()) return currentDialog()?.close()
    endReviewStep(undefined)
  }
  const pickReviewFolder = async (
    source: string,
    pr: ReviewPrItem,
    origins: Origins,
  ): Promise<ReviewTarget | undefined> => {
    const candidates = reviewCandidates(source, pr, origins)
    const usable = (item: ReviewCandidate) => !item.reason
    const holder = candidates.find((item) => item.onBranch)
    const sourceItem = candidates.find((item) => item.directory === source)
    const remembered = reviewFolderOf(source)?.directory
    const initial =
      holder?.directory ??
      candidates.find((item) => item.directory === remembered && usable(item))?.directory ??
      (sourceItem && usable(sourceItem) ? source : undefined) ??
      candidates.find(usable)?.directory ??
      (holder ? undefined : "new")
    endReviewStep(undefined)
    return new Promise((resolve) => {
      setMoveStep(undefined)
      setAliasFolder(undefined)
      setReviewOpenedPopup(!currentDialog() || prStepOpenedPopup())
      setReviewStep({ pr, candidates, worktreeName: reviewWorktreeName(source, pr), remembered, initial, resolve })
      if (!currentDialog()) openDialog()
    })
  }
  // A review started from a folder stays there without asking, except that git checks a branch out in one folder
  // at a time: when another folder has the PR's branch, the review opens there instead.
  const reviewHere = (source: string, pr: ReviewPrItem, noCheckout: boolean, origins: Origins): ReviewTarget => {
    const candidates = reviewCandidates(source, pr, origins)
    const holder = candidates.find((item) => item.onBranch)
    if (holder) {
      if (holder.directory !== source)
        ctx.toast.show({
          variant: "default",
          title: ctx.t("review.heldTitle", { number: pr.number, folder: basename(holder.directory) }),
          description: ctx.t("review.heldDescription", { source: basename(source) }),
        })
      return noCheckout || holder.changes > 0
        ? { kind: "open", directory: holder.directory }
        : { kind: "checkout", directory: holder.directory }
    }
    if (noCheckout) return { kind: "panel", directory: source }
    const changes = candidates.find((item) => item.directory === source)?.changes ?? 0
    return changes > 0 ? { kind: "dirty", directory: source, changes } : { kind: "checkout", directory: source }
  }
  // Uncommitted changes block the checkout. Resolves undefined when the user cancels or dismisses the dialog.
  const askDirtyReview = (directory: string, pr: ReviewPrItem, changes: number) =>
    new Promise<ReviewTarget | undefined>((resolve) => {
      let choice: ReviewTarget | undefined
      ctx.dialogs.open((modal) => {
        onCleanup(() => resolve(choice))
        const choose = (target: ReviewTarget) => {
          choice = target
          modal.close()
        }
        return (
          <ui.Dialog
            title={ctx.plural("review.dirtyAskTitle", changes, { folder: basename(directory) })}
            description={[
              ctx.t("review.dirtyAskDescription", { number: pr.number }),
              runningInside(directory) ? ctx.t("git.runningWarning") : "",
            ]
              .filter(Boolean)
              .join(" ")}
            closable={false}
            footer={
              <>
                <ui.Button variant="ghost" autofocus onClick={modal.close}>
                  {ctx.t("review.dirtyAskCancel")}
                </ui.Button>
                <ui.Button variant="neutral" onClick={() => choose({ kind: "panel", directory })}>
                  {ctx.t("review.dirtyAskNoCheckout")}
                </ui.Button>
                <ui.Button variant="danger" onClick={() => choose({ kind: "discard", directory })}>
                  {ctx.t("review.dirtyAskDiscard")}
                </ui.Button>
              </>
            }
          />
        )
      })
    })

  const NoCheckoutToggle = (props: { pressed: boolean; onToggle: () => void }) => (
    <button
      type="button"
      class="wts-review-mode"
      aria-pressed={props.pressed}
      title={ctx.t("review.noCheckoutToggleTitle")}
      onClick={props.onToggle}
    >
      {ctx.t("review.noCheckoutToggle")}
      <ui.Keybind keys={[isMac ? "⇧" : "Shift"]} />
    </button>
  )
  const PrMark = (props: { pr: BranchPullRequest; reviewOnly?: boolean }) => (
    <span class="wts-pr-mark">
      <ui.Icon
        name={props.pr.state === "merged" ? ctx.icons.prMerged : ctx.icons.pr}
        size="small"
        class="wts-git-icon"
      />
      <Show when={props.reviewOnly ? reviewReadiness(props.pr) : prReadiness(props.pr)}>
        {(readiness) => <span class="wts-pr-dot" data-readiness={readiness()} aria-hidden="true" />}
      </Show>
    </span>
  )
  const ReviewStep = createReviewStep({
    backFromReviewStep,
    branchPr,
    ctx,
    endReviewStep,
    noCheckoutKey,
    NoCheckoutToggle,
    PrMark,
    prSummary,
    PrTooltip,
    ui,
    wantsNoCheckout,
  })

  // Asks which pull request to review, as a step in the pop-up (opening it when needed). The search filters the repo's
  // open PRs on GitHub; a number or PR URL looks that PR up directly. A picked PR stays on screen, disabled, until
  // the folder step replaces it. ⇧/⌥ or the header toggle picks it to open without checkout.
  const [prStep, setPrStep] = createSignal<PrStepState>()
  // Set when the step opened the pop-up itself, so going back closes it, and so does going back from the folder step.
  const [prStepOpenedPopup, setPrStepOpenedPopup] = createSignal(false)
  const backFromPrStep = () => {
    if (prStepOpenedPopup()) return currentDialog()?.close()
    endPrStep()
  }
  const pickReviewPr = (folder: string, search: PrStepState["search"]) => {
    endPrStep()
    endReviewStep(undefined)
    return new Promise<PrPick | undefined>((resolve) => {
      setMoveStep(undefined)
      setAliasFolder(undefined)
      setPrStepOpenedPopup(!currentDialog())
      setPrStep({ folder, search, resolve })
      if (!currentDialog()) openDialog()
    })
  }

  // A list's empty, loading or error message with the actions that get past it; centered in the pop-up.
  const EmptyState = (props: { children: JSX.Element; actions?: JSX.Element }) => (
    <div class="wts-status wts-empty" role="status">
      <span class="wts-empty-message">{props.children}</span>
      <span class="wts-empty-actions">{props.actions}</span>
    </div>
  )

  const ClearSearch = (props: { set: (value: string) => void }) => (
    <ui.Button size="small" variant="ghost" onClick={() => props.set("")}>
      {ctx.t("dialog.clearSearch")}
    </ui.Button>
  )
  // Other people's PRs lead with the same mark as yours, its dot showing only the review decision. A closed PR,
  // which the sidebar never shows, gets the icon in grey.
  const ReviewPrMark = (props: {
    pr: { repo: string; number: number; title: string; url: string; branch: string; base?: string; draft: boolean }
    review?: string
    state?: "open" | "merged" | "closed"
  }) => {
    const listed = (): BranchPullRequest => ({
      repo: props.pr.repo,
      branch: props.pr.branch,
      base: props.pr.base ?? "",
      number: props.pr.number,
      title: props.pr.title,
      url: props.pr.url,
      state: props.state === "merged" ? "merged" : props.pr.draft ? "draft" : "open",
      review: props.review,
      byOthers: true,
    })
    return (
      <Show
        when={props.state !== "closed"}
        fallback={
          <span class="wts-pr-lead wts-branch-pr-closed" role="img" aria-label={ctx.t("review.closed")}>
            <PrMark pr={{ ...listed(), state: "open", review: "" }} reviewOnly />
          </span>
        }
      >
        <ui.Tooltip value={<PrTooltip pr={listed()} />}>
          <span class={`wts-pr-lead wts-branch-pr-${listed().state}`} role="img" aria-label={prSummary(listed())}>
            <PrMark pr={listed()} reviewOnly />
          </span>
        </ui.Tooltip>
      </Show>
    )
  }
  // GitHub's last update to the PR: pushes, comments, reviews and edits all count.
  const PrUpdated = (props: { updated: number }) => (
    <Show when={props.updated > 0}>
      <ui.Tooltip
        value={
          relativeTime(props.updated, labelNow()) === "now"
            ? ctx.t("prs.lastUpdatedNow")
            : ctx.t("prs.lastUpdated", { time: relativeTime(props.updated, labelNow()) })
        }
      >
        <span class="wts-muted wts-pr-time">{relativeTime(props.updated, labelNow())}</span>
      </ui.Tooltip>
    </Show>
  )
  const PrStep = createPrStep({
    backFromPrStep,
    ClearSearch,
    ctx,
    EmptyState,
    gitRpc,
    noCheckoutKey,
    NoCheckoutToggle,
    PrUpdated,
    ReviewPrMark,
    setPrStep,
    ui,
    wantsNoCheckout,
  })

  // A PR picked again while its review is still choosing a folder would check it out twice; once the checkout runs,
  // the folder's git guard takes over.
  const reviewStarting = new Set<string>()
  const reviewPr = async (source: string, preset?: ReviewPrItem) => {
    const key = preset ? `${preset.repo}#${preset.number}` : undefined
    if (key) {
      if (reviewStarting.has(key)) return
      reviewStarting.add(key)
    }
    try {
      await startReview(source, preset)
    } finally {
      if (key) reviewStarting.delete(key)
    }
  }
  const startReview = async (source: string, preset?: ReviewPrItem) => {
    const rpc = gitRpc()
    if (!rpc) return
    // Without a preset, the review started from a folder's menu, so that folder is where it goes.
    const picked: PrPick | undefined = preset
      ? { pr: preset, noCheckout: false }
      : await pickReviewPr(basename(source), (query) => rpc.githubSearchReviewPrs({ directory: source, query }))
    if (!picked) return
    const pr = picked.pr
    let target: ReviewTarget | undefined
    try {
      // Status checks are periodic, so refresh them before deciding which folders can take the checkout.
      const ref = server()
      const [origins] = await Promise.all([
        readOrigins(rpc, source, pr),
        ref && readGitBatches(ref, withSiblingWorktrees([source]), { fresh: true, urgent: true }),
      ])
      // Leaving the PR step during the refresh cancels the review.
      if (!preset && prStep()?.picked !== pr) return
      target = preset ? await pickReviewFolder(source, pr, origins) : reviewHere(source, pr, picked.noCheckout, origins)
    } finally {
      if (prStep()?.picked === pr) setPrStep(undefined)
    }
    if (!target) return
    currentDialog()?.close()
    if (target.kind === "dirty") target = await askDirtyReview(target.directory, pr, target.changes)
    if (!target) return
    if (target.kind === "panel") return void openPrPreview(target.directory, pr)
    let directory: string
    if (target.kind === "create") {
      const created = await reviewWorktree(source, pr)
      if (!created) return
      directory = created
    } else {
      directory = target.directory
      if (target.kind === "open") {
        rememberReviewFolder(source, directory)
        void openReview(directory, pr, { ok: true, output: "", branch: gitStates()[directory]?.branch ?? pr.branch })
        return
      }
      // The discard dialog already warned about a running session.
      if (target.kind === "discard") {
        rememberReviewFolder(source, directory)
        return void prepareGit(directory, async () => {
          if (
            await discardAll(directory, `Loom's Review PR, discarding changes before checking out #${pr.number}`, true)
          )
            runReviewCheckout(directory, pr)
        })
      }
      if (!(await confirmIfRunning(directory, ctx.t("git.title.review")))) return
    }
    rememberReviewFolder(source, directory)
    runReviewCheckout(directory, pr)
  }
  const runReviewCheckout = (directory: string, pr: ReviewPrItem) => {
    const folder = basename(directory)
    let checkout: ReviewCheckout | undefined
    runGit({
      action: "review",
      directory,
      target: `#${pr.number} ${pr.branch}`,
      start: async (client, runID) => {
        checkout = await client.githubReviewCheckout({
          directory,
          runID,
          repo: pr.repo,
          number: pr.number,
        })
        return { ok: checkout.ok, output: checkout.output }
      },
      summary: (done) => {
        if (done.ok) return ctx.t("review.done", { number: pr.number })
        if (checkout?.reason === "dirty") return ctx.t("review.dirtyTitle", { folder })
        if (checkout?.reason === "worktree") {
          return ctx.t("review.worktree", {
            branch: checkout.branch ?? pr.branch,
            folder: basename(checkout.worktree ?? ""),
          })
        }
        if (checkout?.reason === "mismatch") {
          return ctx.t("review.mismatch", { other: pr.repo, repo: checkout.output || folder })
        }
        return undefined
      },
      onDone: (done) => {
        if (done.ok && checkout) void openReview(directory, pr, checkout)
      },
      fix: {
        action: `check out pull request ${pr.repo}#${pr.number} in this folder to review it`,
        command: `gh pr checkout ${pr.number} --repo ${pr.repo} --branch ${pr.fork && pr.author ? `${pr.author}/${pr.branch}` : pr.branch}`,
        source: "Loom's Review PR",
        pr: { repo: pr.repo, number: pr.number, title: pr.title, url: pr.url, branch: pr.branch, base: pr.base },
        details: () => [
          {
            label: "Why Loom stopped",
            text:
              checkout?.reason === "dirty"
                ? "the folder has uncommitted changes (listed in the output)"
                : checkout?.reason === "worktree"
                  ? `branch ${checkout.branch ?? pr.branch} is checked out in another worktree: ${checkout.worktree ?? "unknown"}`
                  : checkout?.reason === "mismatch"
                    ? `this folder's origin is ${checkout.output || "not on GitHub"}, not ${pr.repo}`
                    : "",
          },
        ],
      },
    })
  }

  const openReview = async (directory: string, pr: ReviewPrItem, checkout: ReviewCheckout) => {
    const reviewBranch = checkout.branch ?? pr.branch
    const base = checkout.base ?? pr.base
    stores.reviewBases.update((draft) => {
      const index = draft.list.findIndex((item) => item.directory === directory && item.branch === reviewBranch)
      if (index !== -1) draft.list.splice(index, 1)
      draft.list.push({ directory, branch: reviewBranch, base })
      if (draft.list.length > REVIEW_BASES_KEPT) draft.list.splice(0, draft.list.length - REVIEW_BASES_KEPT)
      return undefined
    })
    // Changes picks its base from the checked-out branch, so that has to be known before it loads commits.
    const ref = server()
    if (ref) await readGitBatches(ref, [directory], { fresh: true, urgent: true })
    const sessionID = await newSession(directory)
    if (!sessionID) return
    openPrWithChanges(sessionID, {
      repo: pr.repo,
      number: pr.number,
      branch: pr.branch,
      base: pr.base,
      title: pr.title,
      url: pr.url,
    })
  }
  return {
    askAliasKey,
    backFromPrStep,
    backFromReviewStep,
    ClearSearch,
    EmptyState,
    openReview,
    PrMark,
    prStep,
    PrStep,
    prStepOpenedPopup,
    PrUpdated,
    reviewOpenedPopup,
    reviewPr,
    ReviewPrMark,
    reviewStep,
    ReviewStep,
    setAskAliasKey,
    setNoCheckoutKey,
    setPrStep,
    setPrStepOpenedPopup,
    setReviewOpenedPopup,
    setReviewStep,
  }
}
