import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createSignal, onCleanup } from "solid-js"
import type { DiffLine } from "../../diff/parse"
import type { PrCommentPosition } from "../../diff/pr-comment-position"
import type { FailureState } from "../../git-recovery"
import { UNCONFIRMED_POST, unconfirmed } from "../../github/unconfirmed"
import type { ChangedFile, GitResult } from "../../rpc/git-types"
import type { BranchPullRequest } from "../../rpc/github-types"
import { dropDiffCache } from "../caches"
import { type ChangesPanelDeps, fileList, PANEL_SOURCE } from "../deps"
import { failures } from "../../gui/git/failures"
import { basename } from "../file-tree"
import type { LineSelection } from "../line-selection"
import { NotSent } from "../not-sent"
import type { PrRef } from "../pr-ref"
import type { createFileActions } from "./actions"
import type { FailureNotice } from "./failure-notice"
import type { createFileList } from "./files"
import type { createLabels } from "./labels"
import type { createLoading } from "./loading"
import type { createCommentKeeper } from "./comment-keeper"
import { createQuotes } from "./quotes"
import type { createViewed } from "./viewed"

export type ExplainAndPatchDeps = {
  clearLineSelection: (path?: string) => void
  commentKeeper: ReturnType<typeof createCommentKeeper>
  commentOpen: Accessor<boolean>
  ctx: Context
  deps: ChangesPanelDeps
  failureStart: (directory?: string) => { directory: string; at: number; state: FailureState | undefined }
  fileAsk: Accessor<string | undefined>
  fileAskText: Accessor<string>
  showFailure: FailureNotice
  lineRangeOf: (sel: LineSelection) => { from: number; to: number; picked: DiffLine[]; label: string }
  listed: ReturnType<typeof createFileList>["listed"]
  load: (background?: boolean) => Promise<void>
  loadCommits: (options?: { poll?: boolean; fresh?: boolean }) => Promise<void>
  loadViewed: ReturnType<typeof createViewed>["loadViewed"]
  mutating: ReturnType<typeof createFileActions>["mutating"]
  prCommentTarget: ReturnType<typeof createViewed>["prCommentTarget"]
  preview: Accessor<BranchPullRequest | undefined>
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  pullRequest: () => BranchPullRequest | undefined
  range: Accessor<{ from: string; to: string } | undefined>
  remote: () => boolean
  retryFailed: ReturnType<typeof createLoading>["retryFailed"]
  selectionFor: (path: string) => LineSelection | undefined
  setBusy: Setter<boolean>
  setFileAsk: Setter<string | undefined>
  turnView: Accessor<boolean>
  viewedCommit: ReturnType<typeof createLabels>["viewedCommit"]
  workMode: Accessor<"unstaged" | "staged" | "all">
}

/** Where a patch was cut. The panel follows its session to another folder in place, also while a patch is checked. */
type PatchPlace = { sessionID: string; directory: string; mode: "unstaged" | "staged" | "all" }

export function createExplainAndPatch(input: ExplainAndPatchDeps) {
  const {
    clearLineSelection,
    commentKeeper,
    ctx,
    deps,
    failureStart,
    showFailure,
    listed,
    load,
    loadCommits,
    loadViewed,
    mutating,
    prCommentTarget,
    props,
    pullRequest,
    retryFailed,
    selectionFor,
    setBusy,
    workMode,
  } = input

  const [copiedPath, setCopiedPath] = createSignal<string>()
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(copyTimer))
  const copyPath = async (path: string) => {
    try {
      await ctx.system.copy(path)
      setCopiedPath(path)
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => setCopiedPath((current) => (current === path ? undefined : current)), 1500)
    } catch {
      // Ignore clipboard errors if the window lost focus.
    }
  }

  const copyFileList = async () => {
    const paths = listed().map((file) => file.path)
    if (paths.length === 0) return
    try {
      await ctx.system.copy(paths.join("\n"))
      ctx.toast.show({ title: ctx.plural("changes.copiedFiles", paths.length) })
    } catch {
      // Ignore clipboard errors if the window lost focus.
    }
  }
  const refreshAll = () => {
    retryFailed()
    if (props.pr) {
      // New PR details re-read its commits or files on their own when the PR moved on.
      deps.prDetails?.refresh(props.pr)
      void loadCommits({ fresh: true })
      void loadViewed(true)
      return
    }
    void load()
    void loadCommits({ fresh: true })
    void loadViewed(true)
    deps.changed(props.directory)
  }

  const { askAboutFile, canExplain, clearSent, explain, explainFile, sendSelection } = createQuotes(input)
  /** Comments on one file go out one after another, in the order they were written. */
  const posting = new Map<string, Promise<unknown>>()
  const inTurn = <T>(path: string, post: () => Promise<T>) => {
    const task = (posting.get(path) ?? Promise.resolve()).then(post, post)
    posting.set(path, task)
    return task.finally(() => posting.get(path) === task && posting.delete(path))
  }
  /** The last refusal over another GitHub account. A comment that was already waiting then is refused with it. */
  let accountRefused: { ok: false; output: string } | undefined
  const postPrComment = async (file: ChangedFile, text: string, position: PrCommentPosition) => {
    const rpc = deps.rpc()
    const target = prCommentTarget()
    if (!rpc || !target) return false
    const started = failureStart()
    const sel = selectionFor(file.path)
    const sent = commentKeeper.send(file.path, "pr", text, sel)
    let arrived = false
    const pr = pullRequest()
    const failed = (output: string) =>
      showFailure(ctx.t("changes.prPostFailed"), {
        ...started,
        action: `post the review comment below on ${file.path} in pull request ${target.repo}#${target.number}, at the lines given`,
        source: `${PANEL_SOURCE}: Comment on PR`,
        pr: {
          repo: target.repo,
          number: target.number,
          title: pr?.title,
          url: pr?.url,
          branch: pr?.branch,
          base: pr?.base,
          headSha: target.commitId,
        },
        command: `gh api repos/${target.repo}/pulls/${target.number}/comments -f body=<comment> -f commit_id=${target.commitId} -f path=${file.path} -F line=${position.line} -f side=${position.side}${position.startLine !== undefined && position.startLine !== position.line ? ` -F start_line=${position.startLine} -f start_side=${position.startSide ?? position.side}` : ""}`,
        details: [{ label: "Comment text", text }],
        output,
      })
    const unknown = (description: string) =>
      ctx.toast.show({ variant: "error", title: ctx.t("changes.prPostUnconfirmed"), description })
    try {
      const known = accountRefused
      const result = await inTurn(file.path, async () => {
        if (accountRefused && accountRefused !== known) return accountRefused
        const answer = await rpc.githubCommentLines({ ...target, path: file.path, ...position, body: text })
        if (!answer.ok && "account" in answer) accountRefused = { ok: false, output: answer.output }
        return answer
      })
      if (!result.ok) {
        if (unconfirmed(result.output)) unknown(result.output)
        else failed(result.output)
        return false
      }
      ctx.toast.show({
        variant: "success",
        title: ctx.t("changes.prPosted", { number: target.number }),
        ...(result.url ? { description: result.url } : {}),
      })
      clearSent(file.path, sel, "pr", text)
      arrived = true
    } catch (cause) {
      // Otherwise no answer came back, which says nothing about whether GitHub took it.
      if (cause instanceof NotSent) failed(ctx.t("changes.prPostUnsent"))
      else unknown(UNCONFIRMED_POST)
    } finally {
      sent(arrived)
    }
    return arrived
  }
  /** Why a patch cut from this diff can't be used, as the list's next poll may not have noticed an edit yet. */
  const outOfDate = async (
    rpc: NonNullable<ReturnType<ChangesPanelDeps["rpc"]>>,
    { directory, mode }: PatchPlace,
    file: ChangedFile,
    shown: string,
  ) => {
    try {
      const now = await rpc.gitFileDiff({
        directory,
        path: file.path,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
        mode,
        untracked: false,
      })
      if (now.patch === shown) return
      return { title: ctx.t("changes.diffMoved"), description: ctx.t("changes.diffMovedDetail") }
    } catch (cause) {
      return { title: ctx.t("changes.failed"), description: cause instanceof Error ? cause.message : String(cause) }
    }
  }

  const applyPartialPatch = async (
    file: ChangedFile,
    patch: string,
    target: "stage" | "unstage" | "discard",
    shown?: string,
    toastTitle?: string,
    undoTarget?: "stage" | "unstage",
    place: PatchPlace = { sessionID: props.sessionID, directory: props.directory, mode: workMode() },
  ) => {
    const rpc = deps.rpc()
    if (!rpc || mutating()) return
    const { directory } = place
    if (target === "discard") {
      const ok = await ctx.dialogs.confirm({
        title: toastTitle ?? ctx.t("changes.discardHunkTitle", { file: basename(file.path) }),
        description: ctx.t("changes.revertDescription"),
        confirm: ctx.t("changes.revert"),
        danger: true,
      })
      if (!ok || mutating()) return
    }
    setBusy(true)
    const stopped = shown === undefined ? undefined : await outOfDate(rpc, place, file, shown)
    if (stopped) {
      ctx.toast.show(stopped)
      return void (await load().finally(() => setBusy(false)))
    }
    if (target !== "discard") deps.indexActivity?.start(target)
    let ok = false
    const started = failureStart(directory)
    const failed = (output: string) =>
      showFailure(ctx.t("changes.failed"), {
        ...started,
        action:
          target === "discard"
            ? `discard the selected changes in ${file.path}, as the patch below shows them`
            : `${target} only the selected changes in ${file.path}, as the patch below shows them`,
        source: `${PANEL_SOURCE}: ${target === "stage" ? "Stage" : target === "unstage" ? "Unstage" : "Discard"} selected lines or hunk`,
        command:
          target === "stage"
            ? "git apply --cached --recount --whitespace=nowarn - (patch on stdin)"
            : target === "unstage"
              ? "git apply --cached -R --recount --whitespace=nowarn - (patch on stdin)"
              : "git apply -R --recount --whitespace=nowarn - (patch on stdin)",
        details: [
          ...(target === "discard"
            ? [{ label: "Confirmed by me", text: "yes, in the discard dialog; the rest of the file was to stay" }]
            : []),
          { label: "File, as the panel showed it", text: fileList([file]) },
          { label: "Patch", text: patch },
        ],
        output,
      })
    try {
      dropDiffCache(directory, [file.path])
      const result = (await rpc.gitApplyPatch({ directory, patch, target })) as GitResult
      ok = result.ok
      if (!result.ok) failed(result.output)
    } catch (cause) {
      failed(String(cause))
    } finally {
      // The diff on screen refetches after this, so its selection would name lines the patch already moved. A comment
      // being written follows its lines into the new diff.
      const here = props.sessionID === place.sessionID && props.directory === directory
      if (ok && here && !commentKeeper.writing(file.path)) clearLineSelection(file.path)
      failures(ctx).report(
        started.directory,
        target,
        ok
          ? undefined
          : {
              title: ctx.t(`git.title.${target}`),
              detail: ctx.t("changes.commit.review"),
              reveal: () => deps.reviewChanges(started.directory),
            },
      )
      try {
        await load()
      } finally {
        deps.indexActivity?.finish()
        setBusy(false)
      }
    }
    if (ok && target !== "discard" && toastTitle) {
      ctx.toast.show({
        title: toastTitle,
        ...(undoTarget
          ? {
              action: {
                label: ctx.t("changes.undo"),
                onClick: () => void applyPartialPatch(file, patch, undoTarget, undefined, undefined, undefined, place),
              },
            }
          : {}),
      })
    }
  }
  return {
    applyPartialPatch,
    askAboutFile,
    canExplain,
    copiedPath,
    copyFileList,
    copyPath,
    explain,
    explainFile,
    postPrComment,
    refreshAll,
    sendSelection,
  }
}
