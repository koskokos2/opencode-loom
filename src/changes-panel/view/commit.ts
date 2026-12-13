import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createMemo, createSignal, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { commitHookFailed, type FailureReport, plainGitOutput, PUSH_COMMAND } from "../../git-recovery"
import { isMacPlatform, keysLabel, submitKeys } from "../../key-hint"
import type { ChangedFile, CommitResult, DraftCommitResult } from "../../rpc/git-types"
import { commitDrafts } from "../caches"
import { type ChangesPanelDeps, fileList, PANEL_SOURCE } from "../deps"
import type { CommitPlace } from "../modes"
import type { PrRef } from "../pr-ref"
import type { createLoading } from "./loading"

export type CommitDeps = {
  changes: { loaded: boolean; branch?: string; files: ChangedFile[]; total: number }
  commitInput: () => HTMLTextAreaElement | undefined
  ctx: Context
  deps: ChangesPanelDeps
  filesVersion: Accessor<number>
  load: ReturnType<typeof createLoading>["load"]
  loadCommits: ReturnType<typeof createLoading>["loadCommits"]
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
}

export function createCommit(input: CommitDeps) {
  const { changes, commitInput, ctx, deps, filesVersion, load, loadCommits, props } = input
  const [query, setQuery] = createSignal("")
  const [folded, setFolded] = createStore<Record<string, boolean>>({})
  const [busy, setBusy] = createSignal(false)
  const [commitMsg, setCommitMsg] = createSignal("")
  const [polishingCommit, setPolishingCommit] = createSignal<CommitPlace>()
  const [drafting, setDrafting] = createSignal(false)
  const [committing, setCommitting] = createSignal<false | "commit" | "push">(false)

  const updateCommitMsg = (value: string) => {
    setCommitMsg(value)
    if (value) commitDrafts.set(props.directory, value)
    else commitDrafts.delete(props.directory)
  }
  const stagedCount = createMemo(() => {
    void filesVersion()
    return untrack(() => changes.files.filter((file) => !!file.staged).length)
  })
  const unstagedFiles = createMemo(() => {
    void filesVersion()
    return untrack(() => changes.files.filter((file) => file.unstaged))
  })
  const canCommit = () =>
    stagedCount() > 0 && commitMsg().trim().length > 0 && !committing() && !busy() && !polishingCommit()
  const isMac = isMacPlatform(ctx.desktop?.os)
  const enterKeys = submitKeys(isMac)
  const shiftEnterKeys = submitKeys(isMac, true)
  const modEnter = keysLabel(enterKeys, isMac)
  const modShiftEnter = keysLabel(shiftEnterKeys, isMac)
  const commitDisabledReason = () => {
    if (polishingCommit()) return ctx.t("polish.pending")
    if (stagedCount() === 0) return ctx.t("changes.commit.needStage")
    if (!commitMsg().trim()) return ctx.t("changes.commit.needMessage")
    return undefined
  }

  // When an action started and the folder's state just before, for the report if it fails.
  const failureStart = () => ({
    directory: props.directory,
    at: Date.now(),
    state: deps.snapshot(props.directory),
  })
  const fixActions = (report: FailureReport) => [
    { label: ctx.t("git.fixInSession"), run: () => deps.fixFailure(report) },
  ]

  const draftCommitMessage = async () => {
    const rpc = deps.rpc()
    if (!rpc || drafting() || committing() || polishingCommit()) return
    setDrafting(true)
    try {
      const instructions = deps.commitInstructions()
      const res = (await rpc.gitDraftCommit({
        directory: props.directory,
        ...(instructions ? { instructions } : {}),
      })) as DraftCommitResult
      if (!res.ok) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.commit.draftFailed"),
          description: res.output,
        })
        return
      }
      updateCommitMsg(res.message)
      queueMicrotask(() => {
        const textarea = commitInput()
        textarea?.focus()
        if (textarea) textarea.selectionStart = textarea.selectionEnd = res.message.length
      })
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: ctx.t("changes.commit.draftFailed"),
        description: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setDrafting(false)
    }
  }

  const submitCommit = async (push: boolean) => {
    const rpc = deps.rpc()
    const message = commitMsg().trim()
    if (!rpc || !canCommit()) return
    const directory = props.directory
    const branch = changes.branch
    const started = failureStart()
    const staged = changes.files.filter((file) => file.staged)
    const commitFailed = (output: string): FailureReport => ({
      ...started,
      action: `commit the ${stagedCount()} staged files${branch ? ` on ${branch}` : ""} with the commit message below${push ? ", then push" : ""}`,
      source: `${PANEL_SOURCE}: ${push ? "Commit & Push" : "Commit"}`,
      command: `git commit -m <the message below>${push ? `, then ${PUSH_COMMAND}` : ""}`,
      details: [
        ...(commitHookFailed(output) ? [{ label: "Diagnosis", text: "a Git hook rejected the commit" }] : []),
        { label: "Commit message", text: message },
        { label: "Staged files", text: fileList(staged) },
      ],
      output,
    })
    setCommitting(push ? "push" : "commit")
    try {
      const res = (await rpc.gitCommit({ directory, message, push })) as CommitResult
      if (res.committed) {
        updateCommitMsg("")
        await load()
        void loadCommits({ fresh: true })
        if (res.pushed) deps.pushed?.()
      }
      if (res.ok) {
        ctx.toast.show({
          title: ctx.t(res.pushed ? "changes.commit.committedAndPushed" : "changes.commit.committed"),
        })
      } else if (res.committed) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.commit.pushFailed"),
          description: plainGitOutput(res.output),
          actions: fixActions({
            ...started,
            action: branch ? `push ${branch}` : "push the checked-out branch",
            source: `${PANEL_SOURCE}: Commit & Push`,
            command: PUSH_COMMAND,
            details: [
              {
                label: "Already done",
                text: "the commit succeeded locally, so the Git state above, read before it, is one commit behind; only the push after it failed",
              },
              { label: "Commit message", text: message },
            ],
            output: res.output,
          }),
        })
      } else {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.commit.failed"),
          description: plainGitOutput(res.output),
          actions: fixActions(commitFailed(res.output)),
        })
      }
    } catch (cause) {
      const output = cause instanceof Error ? cause.message : String(cause)
      ctx.toast.show({
        variant: "error",
        title: ctx.t("changes.commit.failed"),
        description: output,
        actions: fixActions(commitFailed(output)),
      })
    } finally {
      setCommitting(false)
    }
  }
  return {
    busy,
    canCommit,
    commitDisabledReason,
    commitMsg,
    committing,
    draftCommitMessage,
    drafting,
    enterKeys,
    failureStart,
    fixActions,
    folded,
    isMac,
    modEnter,
    modShiftEnter,
    polishingCommit,
    query,
    setBusy,
    setCommitMsg,
    setFolded,
    setPolishingCommit,
    setQuery,
    shiftEnterKeys,
    stagedCount,
    submitCommit,
    unstagedFiles,
    updateCommitMsg,
  }
}
