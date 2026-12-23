import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { failures } from "../../gui/git/failures"
import { createStore } from "solid-js/store"
import { commitHookFailed, PUSH_COMMAND } from "../../git-recovery"
import { isMacPlatform, keysLabel, submitKeys } from "../../key-hint"
import type { ChangedFile } from "../../rpc/git-types"
import { commitDrafts } from "../caches"
import { type ChangesPanelDeps, fileList, PANEL_SOURCE } from "../deps"
import { busyElsewhere } from "../dom"
import type { CommitPlace } from "../modes"
import type { PrRef } from "../pr-ref"
import { createDrafts, noteCommit, useDraft } from "./drafts"
import { createFailureNotice } from "./failure-notice"
import type { createLoading } from "./loading"

export type CommitDeps = {
  changes: { loaded: boolean; branch?: string; files: ChangedFile[]; total: number }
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
  const { changes, ctx, deps, filesVersion, load, loadCommits, props } = input
  // Both the dock and the file list can be mounted. The visible one may
  // change while a draft is being generated.
  const inputs = new Set<HTMLTextAreaElement>()
  const setCommitInput = (element: HTMLTextAreaElement) => {
    inputs.add(element)
    onCleanup(() => inputs.delete(element))
  }
  const [query, setQuery] = createSignal("")
  const [folded, setFolded] = createStore<Partial<Record<string, boolean>>>({})
  const [busy, setBusy] = createSignal(false)
  const [commitMsg, setCommitMsg] = createSignal("")
  const [polishingCommit, setPolishingCommit] = createSignal<CommitPlace>()
  const [drafting, setDrafting] = createSignal(false)
  const [committing, setCommitting] = createSignal<false | "commit" | "push">(false)

  // The panel can be closed, and drawn again for the same folder, while a draft or a commit is still on its way.
  let closed = false
  onCleanup(() => (closed = true))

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
  const failureStart = (directory = props.directory) => ({
    directory,
    at: Date.now(),
    state: deps.snapshot(directory),
  })
  const showFailure = createFailureNotice({ ctx, deps })
  const { report } = failures(ctx)

  const { committedSince, offerDraft } = createDrafts({
    ctx,
    deps,
    directory: () => props.directory,
    use: updateCommitMsg,
  })
  /** The commit being made, and whether it went through. */
  let commitRunning: Promise<boolean> | undefined
  const draftCommitMessage = async (shipping = false) => {
    const rpc = deps.rpc()
    if (!rpc || drafting() || committing() || polishingCommit()) return false
    setDrafting(true)
    const directory = props.directory
    const previous = commitMsg()
    const isCommitted = committedSince(directory)
    const failed = () =>
      report(directory, "draft", {
        title: ctx.t("changes.commit.draftFailed"),
        detail: ctx.t("changes.retryDraft"),
        reveal: () => deps.reviewChanges(directory, true),
      })
    try {
      const instructions = deps.commitInstructions()
      const res = await rpc.gitDraftCommit({
        directory,
        ...(shipping ? { shipping: true } : {}),
        ...(instructions ? { instructions } : {}),
      })
      if (res.ok && (!shipping || res.snapshot)) report(directory, "draft")
      else failed()
      // One still being made decides whether there's anything left to describe.
      await commitRunning
      const committed = res.ok ? await isCommitted() : undefined
      const outdated = "outdated" in res && res.outdated === true
      if (committed || outdated) {
        if (shipping || committed !== "here")
          ctx.toast.show({
            title: shipping ? "Commit & Push stopped" : "Draft left out",
            description: `A commit was made in this folder while the message was drafted.${shipping ? "" : " Draft again for what's staged now."}`,
          })
        return false
      }
      // The panel moved to another folder meanwhile; the message waits in the folder it describes.
      if (res.ok && props.directory !== directory) {
        if ((commitDrafts.get(directory) ?? "") === previous) useDraft(directory, res.message)
        else offerDraft(directory, res.message)
        return false
      }
      if (!res.ok || (shipping && !res.snapshot)) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.commit.draftFailed"),
          description: res.output || ctx.t("changes.commit.snapshotRequired"),
        })
        return false
      }
      if ((closed ? (commitDrafts.get(directory) ?? "") : commitMsg()) !== previous) {
        offerDraft(directory, res.message)
        return false
      }
      updateCommitMsg(res.message)
      if (closed) useDraft(directory, res.message)
      queueMicrotask(() => {
        const textarea = [...inputs].find((field) => field.isConnected && field.offsetWidth > 0)
        if (!textarea || busyElsewhere(textarea)) return
        textarea.focus()
        textarea.selectionStart = textarea.selectionEnd = res.message.length
      })
      return res.snapshot
    } catch (cause) {
      failed()
      ctx.toast.show({
        variant: "error",
        title: ctx.t("changes.commit.draftFailed"),
        description: cause instanceof Error ? cause.message : String(cause),
      })
      return false
    } finally {
      setDrafting(false)
    }
  }

  createEffect(() => {
    const req = deps.workingTarget?.()
    if (!props.pr && req?.sessionID === props.sessionID && req.draft?.()) untrack(() => void draftCommitMessage())
  })
  createEffect(() => {
    const late = deps.late?.()
    if (late?.kind !== "lateMessage") return
    const take = () => {
      if (untrack(commitMsg).trim() === late.typed.trim()) updateCommitMsg(late.message)
      // A message that was committed clears the box, and comes without a draft.
      else if (late.message)
        offerDraft(
          untrack(() => props.directory),
          late.message,
        )
    }
    if (late.message && untrack(committing)) void commitRunning?.then((made) => made || take())
    else take()
  })
  const submitCommit = (push: boolean, snapshot?: string, restart?: () => void) => {
    const running = commit(push, snapshot, restart)
    commitRunning = running
    return running
  }
  const commit = async (push: boolean, snapshot?: string, restart?: () => void) => {
    const rpc = deps.rpc()
    const message = commitMsg().trim()
    let made = false
    if (!rpc || !canCommit()) return made
    const directory = props.directory
    const branch = changes.branch
    const started = failureStart()
    const staged = changes.files.filter((file) => file.staged)
    const showCommitFailure = (output: string) => {
      const hookFailed = commitHookFailed(output)
      const reveal = showFailure(
        ctx.t("changes.commit.failed"),
        {
          ...started,
          action: `commit the ${staged.length} staged files${branch ? ` on ${branch}` : ""} with the commit message below${push ? ", then push" : ""}`,
          source: `${PANEL_SOURCE}: ${push ? "Commit & Push" : "Commit"}`,
          command: `git commit -m <the message below>${push ? `, then ${PUSH_COMMAND}` : ""}`,
          details: [
            ...(hookFailed ? [{ label: "Diagnosis", text: "a Git hook rejected the commit" }] : []),
            { label: "Commit message", text: message },
            { label: "Staged files", text: fileList(staged) },
          ],
          output,
        },
        hookFailed ? ctx.t("changes.commit.hookFailed") : undefined,
      )
      report(directory, "commit", { title: ctx.t("changes.commit.failed"), detail: ctx.t("git.details"), reveal })
    }
    setCommitting(push ? "push" : "commit")
    try {
      const res = await rpc.gitCommit({ directory, message, push, ...(snapshot ? { snapshot } : {}) })
      if ("unconfirmed" in res && res.unconfirmed) {
        ctx.toast.show({ title: "Commit · Result unknown", description: res.output })
        await load()
        void loadCommits({ fresh: true })
        return made
      }
      if ("changed" in res && res.changed) {
        const review = () => deps.reviewChanges(directory)
        report(directory, "commit", {
          title: ctx.t("changes.commit.changed"),
          detail: ctx.t("changes.commit.review"),
          reveal: review,
        })
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.commit.changed"),
          description: res.output,
          actions: [
            { label: ctx.t("changes.commit.review"), run: review },
            ...(restart
              ? [
                  {
                    label: ctx.t("changes.commit.restart"),
                    run: () => {
                      if (props.directory === directory) restart()
                    },
                  },
                ]
              : []),
          ],
        })
        return made
      }
      if (res.committed) {
        made = true
        noteCommit(directory)
        report(directory, "commit")
        if (res.pushed) report(directory, "push")
        if (props.directory === directory && !closed) updateCommitMsg("")
        else if (commitDrafts.get(directory)?.trim() === message) useDraft(directory, "")
        await load()
        void loadCommits({ fresh: true })
        if (res.pushed) deps.pushed?.()
      }
      if (res.ok) {
        ctx.toast.show({
          title: ctx.t(res.pushed ? "changes.commit.committedAndPushed" : "changes.commit.committed"),
        })
      } else if (res.committed) {
        report(directory, "push", {
          title: ctx.t("changes.commit.pushFailed"),
          detail: ctx.t("changes.retryPush"),
          reveal: () => {
            void ctx.dialogs
              .confirm({
                title: ctx.t("changes.retryPush"),
                description: ctx.t("changes.pushOnly", { directory }),
                confirm: ctx.t("git.push"),
              })
              .then((ok) => {
                if (ok) deps.retryPush(directory)
              })
          },
        })
        showFailure(ctx.t("changes.commit.pushFailed"), {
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
        })
      } else {
        showCommitFailure(res.output)
      }
    } catch (cause) {
      showCommitFailure(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCommitting(false)
    }
    return made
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
    showFailure,
    folded,
    isMac,
    modEnter,
    modShiftEnter,
    polishingCommit,
    query,
    setBusy,
    setCommitInput,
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
