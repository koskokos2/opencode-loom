import { putLru } from "../../lru"
import { unconfirmed } from "../../github/unconfirmed"
import { markDiff } from "../../pr-panel/revisions"
import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { batch, createEffect, createMemo, createSignal, on, untrack } from "solid-js"
import type { Lane } from "../../requests"
import type { BranchCommits, ChangedFile } from "../../rpc/git-types"
import type { BranchPullRequest } from "../../rpc/github-types"
import { DIR_CACHE_MAX, viewedMemory, type ViewedRead, viewedReads, viewedSeeded, viewedWrites } from "../caches"
import type { ChangesPanelDeps } from "../deps"
import { VIEWED_STALE_MS } from "../layout"
import type { ViewedState } from "../modes"
import type { createFileList } from "./files"

// Marks GitHub accepted from this window, by `repo#number@head` and path, numbered in the order they landed. A read
// that started before a mark landed can't have seen it, so the mark wins over what that read says.
let viewedWriteCount = 0

export type ViewedDeps = {
  commits: Accessor<BranchCommits | undefined>
  commitView: Accessor<string | undefined>
  ctx: Context
  deps: ChangesPanelDeps
  /** Why the shown comparison couldn't be loaded. */
  diffError?: Accessor<string | undefined>
  /** Whether the shown comparison's files are listed. Left out, its commits stand in for them. */
  diffLoaded?: Accessor<boolean>
  listedPaths: ReturnType<typeof createFileList>["listedPaths"]
  /** Loads the shown session's collapsed files, unless they already are. */
  loadCollapsed: () => void
  moveOnFrom: (path: string) => void
  preview: Accessor<BranchPullRequest | undefined>
  pullRequest: () => BranchPullRequest | undefined
  read: <T>(lane: Lane, label: string, task: () => Promise<T>, signal?: AbortSignal) => Promise<T>
  remote: () => boolean
  remoteFiles: { loaded: boolean; files: ChangedFile[]; headSha?: string; truncated: boolean }
  setCollapsedFiles: ReturnType<typeof createFileList>["setCollapsedFiles"]
  spotKey: () => string
  visible: () => boolean
}

/** Notes which of the PR's commits were looked at here. Ignoring whitespace only rules out comments. */
export function markShownDiff(
  input: Pick<
    ViewedDeps,
    | "commits"
    | "commitView"
    | "diffError"
    | "diffLoaded"
    | "preview"
    | "pullRequest"
    | "remote"
    | "remoteFiles"
    | "visible"
  >,
) {
  const pr = input.pullRequest()
  const remote = input.remote()
  if (!pr?.headSha || !input.visible() || (!remote && input.commitView() !== "all")) return
  const { number, headSha, baseSha } = pr
  const list = input.commits()
  const exact = !!baseSha && list?.head === headSha && list.baseSha === baseSha && (input.diffLoaded?.() ?? true)
  const shown = remote ? input.remoteFiles.headSha : exact ? headSha : undefined
  if (shown) markDiff({ number, headSha: shown }, "shown")
  // Only a PR's own tab is asked for these commits. The folder's branch can be on others.
  if (input.preview()) markDiff({ number, headSha }, input.diffError?.() ? "failed" : "loading")
}

export function createViewed(input: ViewedDeps) {
  const {
    commits,
    commitView,
    ctx,
    deps,
    listedPaths,
    loadCollapsed,
    moveOnFrom,
    preview,
    pullRequest,
    read,
    remote,
    remoteFiles,
    setCollapsedFiles,
    spotKey,
    visible,
  } = input

  // PR line comments are offered only when "all commits" is exactly the PR's diff on GitHub: the local branch is at
  // the PR's head and was measured from GitHub's base. Comments are posted against that head commit.
  // When a PR exists but the checkout doesn't match it, the button stays visible but disabled with the reason, so
  // it doesn't vanish without explanation (for example after the author pushes).
  const prCommentState = createMemo(() => {
    if (deps.inspectOnly) return undefined
    const pr = pullRequest()
    // GitHub's own patches are its PR diff, at the commit they were read at.
    if (remote()) {
      const head = remoteFiles.headSha
      if (!pr || !head) return undefined
      const stale = !!pr.headSha && pr.headSha !== head
      const reason = stale ? ctx.t("changes.prCommentPreviewStale", { number: pr.number }) : undefined
      return { repo: pr.repo, number: pr.number, commitId: head, reason }
    }
    const list = commits()
    if (commitView() !== "all" || !pr?.headSha || !pr.baseSha || !list?.head) return undefined
    const previewing = !!preview()
    const reason =
      list.head !== pr.headSha
        ? ctx.t(previewing ? "changes.prCommentPreviewStale" : "changes.prCommentBehind", { number: pr.number })
        : list.baseSha !== pr.baseSha
          ? ctx.t(previewing ? "changes.prCommentPreviewBase" : "changes.prCommentBase")
          : deps.prefs.ignoreWhitespace()
            ? ctx.t("changes.prCommentWhitespace")
            : undefined
    return { repo: pr.repo, number: pr.number, commitId: pr.headSha, reason }
  })
  const prCommentTarget = () => {
    const state = prCommentState()
    return state && !state.reason ? state : undefined
  }
  createEffect(() => markShownDiff(input))

  // Files marked viewed on the PR, in the same view Comment on PR uses. GitHub un-marks a file itself when a later
  // push changes it (DISMISSED), so this only reads and writes the state. It's re-read when the PR's head commit
  // changes, when the panel comes on screen (at most every VIEWED_STALE_MS) and on Refresh; there's no polling.
  const [viewed, setViewed] = createSignal<Partial<Record<string, ViewedState>>>({})
  const viewedTarget = () => {
    const state = prCommentState()
    const id = pullRequest()?.id
    return state && id ? { ...state, prId: id, key: `${state.repo}#${state.number}@${state.commitId}` } : undefined
  }
  // Rapid toggles of one file go out one request at a time, always for the latest choice, so GitHub ends on what
  // the checkbox shows; `confirmed` is what GitHub last reported or accepted.
  const confirmed = new Map<string, ViewedState | undefined>()
  const wanted = new Map<string, boolean>()
  /** Both go by PR as well as path, as the panel can move to another PR while a request runs. */
  const jobOf = (prId: string, path: string) => `${prId}\n${path}`
  let marksOf: string | undefined
  let viewedFor: string | undefined
  let viewedLoadedAt = 0
  const showViewed = (files: Partial<Record<string, ViewedState>>) => {
    setViewed(files)
    const key = untrack(viewedTarget)?.key
    if (key && key === viewedFor) putLru(viewedMemory, key, { files, at: viewedLoadedAt }, DIR_CACHE_MAX)
  }
  // As on GitHub, viewed files start collapsed; after that, collapsing follows only your own toggles.
  const collapseViewed = (key: string, files: Partial<Record<string, ViewedState>>) => {
    const seedKey = `${untrack(spotKey)}\n${key}`
    if (viewedSeeded.has(seedKey)) return
    viewedSeeded.add(seedKey)
    loadCollapsed()
    // A file opened from a review thread stays open.
    const opened = untrack(() => deps.revealTarget?.()?.path)
    batch(() => {
      for (const [path, state] of Object.entries(files))
        if (state === "VIEWED" && path !== opened) setCollapsedFiles(path, true)
    })
  }
  const loadViewed = async (force = false) => {
    const target = viewedTarget()
    const rpc = deps.rpc()
    if (!target || !rpc) return
    if (!force && target.key === viewedFor && Date.now() - viewedLoadedAt < VIEWED_STALE_MS)
      return collapseViewed(target.key, untrack(viewed))
    // Off screen, the marks remembered for the PR stay up and GitHub is asked once the panel shows.
    if (!force && !untrack(visible)) return
    const result = await viewedReads
      .run(
        target.key,
        () => {
          const writes = viewedWriteCount
          return read("interactive", "githubViewedFiles", () =>
            rpc.githubViewedFiles({ repo: target.repo, number: target.number }),
          ).then((answer) => ({ ...(answer as Omit<ViewedRead, "writes">), writes }))
        },
        { fresh: force },
      )
      .catch(() => undefined)
    if (!result?.ok || viewedTarget()?.key !== target.key) return
    viewedFor = target.key
    viewedLoadedAt = Date.now()
    // A file with toggles still on their way keeps the state you chose rather than what GitHub had a moment ago.
    const current = viewed()
    const merged = { ...result.files }
    for (const [path, write] of viewedWrites.get(target.key) ?? [])
      if (write.at > result.writes) merged[path] = write.state
    for (const [path, state] of Object.entries(current))
      if (state && wanted.has(jobOf(target.prId, path))) merged[path] = state
    showViewed(merged)
    // A file collapsed because it was viewed opens again when a push changed it, so the change isn't missed.
    for (const [path, state] of Object.entries(merged))
      if (state === "DISMISSED" && current[path] === "VIEWED") setCollapsedFiles(path, false)
    collapseViewed(target.key, result.files)
  }
  createEffect(
    on(
      () => viewedTarget()?.key,
      (key) => {
        const known = key ? viewedMemory.get(key) : undefined
        // New commits keep the marks on screen until they're read again; another PR has its own.
        const prId = untrack(viewedTarget)?.prId
        if (prId !== marksOf) setViewed({})
        marksOf = prId
        if (known) {
          setViewed(known.files)
          viewedFor = key
          viewedLoadedAt = known.at
        }
        if (key) return void loadViewed()
        viewedFor = undefined
        setViewed({})
      },
    ),
  )
  // Another session on the same PR keeps the target, but has its own collapsed files.
  createEffect(on([visible, spotKey], ([shown]) => shown && void loadViewed()))
  const viewedState = (path: string) => (viewedTarget() ? viewed()[path] : undefined)
  const viewedDisabledReason = () => viewedTarget()?.reason
  const toggleViewed = async (path: string) => {
    const target = viewedTarget()
    const rpc = deps.rpc()
    if (!target || target.reason || !rpc) return
    const before = viewed()[path]
    const next = before !== "VIEWED"
    showViewed({ ...viewed(), [path]: next ? "VIEWED" : "UNVIEWED" })
    if (next) moveOnFrom(path)
    setCollapsedFiles(path, next)
    const job = jobOf(target.prId, path)
    const syncing = wanted.has(job)
    wanted.set(job, next)
    if (syncing) return
    // While nothing is in flight for this file, what it showed is what GitHub has.
    confirmed.set(job, before)
    let sending = next
    let unknown = false
    try {
      while ((confirmed.get(job) === "VIEWED") !== (sending = wanted.get(job) ?? sending)) {
        const result = await rpc.githubSetViewed({ prId: target.prId, path, viewed: sending })
        if (!result.ok) throw new Error(result.output)
        const state = sending ? "VIEWED" : "UNVIEWED"
        confirmed.set(job, state)
        const writes = viewedWrites.get(target.key) ?? new Map<string, { state: ViewedState; at: number }>()
        writes.set(path, { state, at: ++viewedWriteCount })
        putLru(viewedWrites, target.key, writes, DIR_CACHE_MAX)
      }
    } catch (cause) {
      const state = confirmed.get(job)
      if (viewedTarget()?.prId === target.prId) {
        showViewed({ ...viewed(), [path]: state ?? "UNVIEWED" })
        setCollapsedFiles(path, state === "VIEWED")
      } else {
        // Its PR is read again when the panel comes back to it.
        viewedMemory.delete(target.key)
      }
      const output = cause instanceof Error ? cause.message : String(cause)
      unknown = unconfirmed(output)
      ctx.toast.show(
        unknown
          ? { title: output }
          : {
              variant: "error",
              title: ctx.t(sending ? "changes.viewedFailed" : "changes.unviewedFailed"),
              description: output,
            },
      )
    } finally {
      wanted.delete(job)
      confirmed.delete(job)
    }
    if (unknown) void loadViewed(true)
  }
  // Counts the listed files of this view that GitHub lists for the PR.
  const viewedCount = createMemo(() => {
    if (!viewedTarget()) return undefined
    const map = viewed()
    const known = listedPaths().filter((path) => map[path] !== undefined)
    if (known.length === 0) return undefined
    return { viewed: known.filter((path) => map[path] === "VIEWED").length, total: known.length }
  })
  return { loadViewed, prCommentState, prCommentTarget, toggleViewed, viewedCount, viewedDisabledReason, viewedState }
}
