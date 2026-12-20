import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { createSignal, onCleanup } from "solid-js"
import type { DiffLine } from "../../diff/parse"
import type { PrCommentPosition } from "../../diff/pr-comment-position"
import type { FailureState } from "../../git-recovery"
import type { ChangedFile, GitResult } from "../../rpc/git-types"
import type { BranchPullRequest } from "../../rpc/github-types"
import { dropDiffCache } from "../caches"
import { type ChangesPanelDeps, fileList, PANEL_SOURCE } from "../deps"
import { failures } from "../../gui/git/failures"
import { basename } from "../file-tree"
import type { LineSelection } from "../line-selection"
import type { PrRef } from "../pr-ref"
import type { createFileActions } from "./actions"
import type { FailureNotice } from "./failure-notice"
import type { createFileList } from "./files"
import type { createLabels } from "./labels"
import type { createViewed } from "./viewed"

export type ExplainAndPatchDeps = {
  clearLineSelection: (path?: string) => void
  ctx: Context
  deps: ChangesPanelDeps
  failureStart: () => { directory: string; at: number; state: FailureState | undefined }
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
  selectionFor: (path: string) => LineSelection | undefined
  setBusy: Setter<boolean>
  setCommentOpen: Setter<boolean>
  setFileAsk: Setter<string | undefined>
  setLineSelection: Setter<LineSelection | undefined>
  turnView: Accessor<boolean>
  viewedCommit: ReturnType<typeof createLabels>["viewedCommit"]
  workMode: Accessor<"unstaged" | "staged" | "all">
}

export function createExplainAndPatch(input: ExplainAndPatchDeps) {
  const {
    clearLineSelection,
    ctx,
    deps,
    failureStart,
    fileAskText,
    showFailure,
    lineRangeOf,
    listed,
    load,
    loadCommits,
    loadViewed,
    mutating,
    prCommentTarget,
    preview,
    props,
    pullRequest,
    range,
    remote,
    selectionFor,
    setBusy,
    setCommentOpen,
    setFileAsk,
    setLineSelection,
    turnView,
    viewedCommit,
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

  const composer = () => ctx.screen.current()?.composer
  const canExplain = () => !!composer()?.delivery() && !!composer()?.quotable()
  const explainScope = (file: ChangedFile) => {
    if (turnView()) return `Last agent turn's changes · ${file.path}`
    const pr = preview()
    if (remote() && pr) return `Pull request ${pr.repo}#${pr.number}, as GitHub's diff shows it · ${file.path}`
    const currentRange = range()
    if (currentRange) {
      const commit = viewedCommit()
      const label = commit
        ? `Commit ${commit.sha.slice(0, 8)} (${commit.subject})`
        : pr
          ? `Pull request ${pr.repo}#${pr.number} as on GitHub, in ${props.directory}`
          : "Branch commits"
      return `${label} · ${file.path} (git diff ${currentRange.from}..${currentRange.to} -- ${file.path})`
    }
    const currentMode = workMode()
    if (currentMode === "staged") return `Staged changes · ${file.path} (git diff --cached -- ${file.path})`
    if (currentMode === "all") return `Uncommitted changes · ${file.path} (git diff HEAD -- ${file.path})`
    return file.unstaged === "?"
      ? `New untracked file · ${file.path}`
      : `Unstaged changes · ${file.path} (git diff -- ${file.path})`
  }
  const quoteSelection = (file: ChangedFile, sel: LineSelection) => {
    const { picked, label } = lineRangeOf(sel)
    const snippet = picked
      .map((line) => {
        const num = line.kind === "del" ? line.old : line.new
        const mark = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
        return `${num ?? ""} ${mark}${line.text}`
      })
      .join("\n")
    return {
      label,
      text: `${explainScope(file)} (${label})\n\n\`\`\`diff\n${snippet}\n\`\`\``,
      source: {
        label: `${basename(file.path)}:${label}`,
        icon: "file-document" as const,
        subject: `${file.path}:${label}`,
      },
    }
  }
  const sendSelection = (file: ChangedFile, comment: string, send: boolean, wholeFile = false) => {
    const target = composer()
    if (!target) return
    deps.exitFullWidth?.(props.sessionID)
    const sel = wholeFile ? undefined : selectionFor(file.path)
    const commentID = `${ctx.id}:comment-${Date.now()}`
    if (sel) {
      const quoted = quoteSelection(file, sel)
      target.attach({
        type: "quote",
        commentID,
        text: quoted.text,
        comment,
        source: quoted.source,
      })
      setLineSelection(undefined)
      setCommentOpen(false)
      if (send) target.send(commentID)
      else {
        target.focus()
        ctx.toast.show({ title: ctx.t("changes.attached", { target: quoted.source.label }) })
      }
    } else {
      target.attach({
        type: "quote",
        commentID,
        text: explainScope(file),
        comment,
        source: { label: basename(file.path), icon: "file-document", subject: file.path },
      })
      if (send) target.send(commentID)
      else {
        target.focus()
        ctx.toast.show({ title: ctx.t("changes.attached", { target: basename(file.path) }) })
      }
    }
  }
  const postPrComment = async (file: ChangedFile, text: string, position: PrCommentPosition) => {
    const rpc = deps.rpc()
    const target = prCommentTarget()
    if (!rpc || !target) return false
    const started = failureStart()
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
    try {
      const result = await rpc.githubCommentLines({
        ...target,
        path: file.path,
        ...position,
        body: text,
      })
      if (!result.ok) {
        failed(result.output)
        return false
      }
      ctx.toast.show({
        variant: "success",
        title: ctx.t("changes.prPosted", { number: target.number }),
        ...(result.url ? { description: result.url } : {}),
      })
      setLineSelection(undefined)
      setCommentOpen(false)
      return true
    } catch (cause) {
      failed(String(cause))
      return false
    }
  }
  const explain = (file: ChangedFile) => sendSelection(file, deps.prompt("changes.explainPrompt"), true)
  const explainFile = (file: ChangedFile) => sendSelection(file, deps.prompt("changes.explainPrompt"), true, true)
  const askAboutFile = (file: ChangedFile) => {
    const question = fileAskText().trim()
    if (!question) return
    setFileAsk(undefined)
    sendSelection(file, question, true, true)
  }

  const applyPartialPatch = async (
    file: ChangedFile,
    patch: string,
    target: "stage" | "unstage" | "discard",
    toastTitle?: string,
    undoTarget?: "stage" | "unstage",
  ) => {
    const rpc = deps.rpc()
    if (!rpc || mutating()) return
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
    if (target !== "discard") deps.indexActivity?.start(target)
    let ok = false
    const started = failureStart()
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
      dropDiffCache(props.directory, [file.path])
      const result = (await rpc.gitApplyPatch({ directory: props.directory, patch, target })) as GitResult
      ok = result.ok
      if (!result.ok) failed(result.output)
    } catch (cause) {
      failed(String(cause))
    } finally {
      // The diff on screen refetches after this, so its selection would name lines the patch already moved.
      if (ok) clearLineSelection(file.path)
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
                onClick: () => void applyPartialPatch(file, patch, undoTarget),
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
