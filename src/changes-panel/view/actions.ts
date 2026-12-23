import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import type { FailureReport, FailureState } from "../../git-recovery"
import type { ChangedFile, GitResult } from "../../rpc/git-types"
import { leaveOutNested } from "../bulk-stage"
import { dropDiffCache } from "../caches"
import { type ChangesPanelDeps, fileList, PANEL_SOURCE } from "../deps"
import { stageStateOf } from "../file-state"
import { basename } from "../file-tree"
import { failures } from "../../gui/git/failures"
import { MIN_DIFF_WIDTH, MIN_TREE_WIDTH } from "../layout"
import type { PrRef } from "../pr-ref"
import type { FailureNotice } from "./failure-notice"

export type FileActionsDeps = {
  busy: Accessor<boolean>
  committing: Accessor<false | "commit" | "push">
  ctx: Context
  deps: ChangesPanelDeps
  failureStart: (directory?: string) => { directory: string; at: number; state: FailureState | undefined }
  showFailure: FailureNotice
  load: (background?: boolean) => Promise<void>
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  readOnly: () => boolean
  setBusy: Setter<boolean>
  workMode: Accessor<"unstaged" | "staged" | "all">
}

export function createFileActions(input: FileActionsDeps) {
  const { busy, committing, ctx, deps, failureStart, showFailure, load, props, readOnly, setBusy, workMode } = input

  // Git writes go one at a time, and the panel stays busy until the refreshed status is in, so nothing acts on rows
  // the last write made stale.
  const mutating = () => busy() || !!committing()
  type FailureIntent = Pick<FailureReport, "action" | "source" | "command" | "details">
  // Resolves once the refreshed status is in, true when the write succeeded.
  const run = async (
    directory: string,
    kind: "stage" | "unstage" | "discard",
    action: () => Promise<GitResult> | undefined,
    intent: FailureIntent,
    count?: number,
  ) => {
    if (mutating()) return false
    setBusy(true)
    if (kind !== "discard") deps.indexActivity?.start(kind, count)
    const started = failureStart(directory)
    const failed = (output: string) => {
      failures(ctx).report(started.directory, kind, {
        title: ctx.t(`git.title.${kind}`),
        detail: ctx.t("changes.commit.review"),
        reveal: () => deps.reviewChanges(started.directory),
      })
      showFailure(ctx.t("changes.failed"), { ...started, ...intent, output })
    }
    try {
      const result = await action()
      if (result && !result.ok) failed(result.output)
      if (result?.ok) failures(ctx).report(started.directory, kind)
      return !!result?.ok
    } catch (cause) {
      failed(String(cause))
      return false
    } finally {
      try {
        await load()
      } finally {
        deps.indexActivity?.finish()
        setBusy(false)
      }
    }
  }

  // `done` hears whether the write succeeded, once the refreshed status is in. `bulk` is for a control that stands for
  // a folder or the whole list rather than one file.
  const toggle = (
    chosen: readonly ChangedFile[],
    { bulk = false, done }: { bulk?: boolean; done?: (ok: boolean) => void } = {},
  ) => {
    const rpc = deps.rpc()
    if (!rpc || chosen.length === 0 || readOnly() || mutating()) {
      done?.(false)
      return
    }
    const group = bulk ? leaveOutNested(ctx, chosen) : chosen
    if (group.length === 0) {
      done?.(false)
      return
    }
    const unstage = stageStateOf(group) === "all"
    const targets = unstage ? group : group.filter((file) => file.unstaged)
    const paths = targets.map((file) => file.path)
    const { directory } = props
    dropDiffCache(directory, paths)
    const verb = unstage ? "unstage" : "stage"
    void run(
      directory,
      verb,
      () => (unstage ? rpc.gitUnstage({ directory, paths }) : rpc.gitStage({ directory, paths })),
      {
        action: paths.length === 1 ? `${verb} ${paths[0]}` : `${verb} the ${paths.length} files listed below`,
        source: `${PANEL_SOURCE}: ${unstage ? "Unstage" : "Stage"}`,
        command: unstage
          ? "git restore --staged -- <files> (git rm --cached before the first commit)"
          : "git add -A -- <files>",
        details: [{ label: "Files, as the panel showed them", text: fileList(targets) }],
      },
      paths.length,
    ).then((ok) => done?.(ok))
  }

  // Discarding only touches unstaged changes, so it's offered in the views that show them.
  const canRevert = (group: readonly ChangedFile[]) =>
    !readOnly() && workMode() !== "staged" && group.some((file) => file.unstaged)

  const revert = async (group: readonly ChangedFile[]) => {
    const rpc = deps.rpc()
    const targets = group.filter((file) => file.unstaged)
    // The panel can follow its session to another folder while the dialog is open; these files are in this one.
    const { directory } = props
    if (!rpc || targets.length === 0 || mutating()) return
    const untracked = targets.filter((file) => file.unstaged === "?").map((file) => file.path)
    const tracked = targets.filter((file) => file.unstaged !== "?").map((file) => file.path)
    // A file from `git add -N` has no earlier version to go back to, so it's deleted like an untracked one.
    const deletes = untracked.length > 0 || targets.some((file) => file.unstaged === "A")
    const ok = await ctx.dialogs.confirm({
      title:
        targets.length === 1
          ? ctx.t("changes.revertOne", { file: basename(targets[0].path) })
          : ctx.t("changes.revertMany", { count: targets.length }),
      description: ctx.t(deletes ? "changes.revertUntracked" : "changes.revertDescription"),
      confirm: ctx.t("changes.revert"),
      danger: true,
    })
    if (!ok || mutating()) return
    dropDiffCache(directory, [...tracked, ...untracked])
    void run(directory, "discard", () => rpc.gitRevert({ directory, tracked, untracked }), {
      action:
        targets.length === 1
          ? `discard the unstaged changes to ${targets[0].path}${untracked.length ? ", deleting it since it's untracked" : ""}`
          : `discard the unstaged changes to the ${targets.length} files listed below${untracked.length ? ", deleting the untracked ones" : ""}`,
      source: `${PANEL_SOURCE}: Discard`,
      command: [
        tracked.length ? "git restore --worktree -- <tracked files>" : "",
        untracked.length ? "git clean -f -q -- <untracked files>" : "",
      ]
        .filter(Boolean)
        .join(", then "),
      details: [
        { label: "Confirmed by me", text: "yes, in the discard dialog; staged changes were to stay as they are" },
        { label: "Files, as the panel showed them", text: fileList(targets) },
      ],
    })
  }

  // Dragging the file list's left edge resizes it; the diff column always keeps at least MIN_DIFF_WIDTH.
  const startResize = (event: PointerEvent) => {
    const handle = event.currentTarget
    if (!(handle instanceof HTMLElement)) return
    const aside = handle.parentElement
    const body = aside?.parentElement
    if (!aside || !body) return
    event.preventDefault()
    handle.setPointerCapture(event.pointerId)
    const startX = event.clientX
    const startWidth = aside.getBoundingClientRect().width
    const max = Math.max(MIN_TREE_WIDTH, body.getBoundingClientRect().width - MIN_DIFF_WIDTH)
    const move = (next: PointerEvent) =>
      deps.fileList.setWidth(Math.round(Math.min(max, Math.max(MIN_TREE_WIDTH, startWidth + startX - next.clientX))))
    const stop = () => {
      handle.removeEventListener("pointermove", move)
      handle.removeEventListener("pointerup", stop)
      handle.removeEventListener("pointercancel", stop)
    }
    handle.addEventListener("pointermove", move)
    handle.addEventListener("pointerup", stop)
    handle.addEventListener("pointercancel", stop)
  }
  return { canRevert, mutating, revert, startResize, toggle }
}
