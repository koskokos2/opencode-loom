import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { Show } from "solid-js"
import type { BranchPullRequest } from "../../rpc/github-types"
import type { ChangesPanelDeps } from "../deps"
import { LoadingText } from "../loading-text"
import type { PrRef } from "../pr-ref"
import type { createFileList } from "./files"
import type { createLoading } from "./loading"

export type ListStatusDeps = {
  commitView: Accessor<string | undefined>
  ctx: Context
  deps: ChangesPanelDeps
  error: Accessor<string | undefined>
  files: ReturnType<typeof createFileList>["files"]
  prKey: string | undefined
  preview: Accessor<BranchPullRequest | undefined>
  previewError: () => string | undefined
  previewFetching: () => boolean
  props: { pr?: PrRef }
  refreshAll: () => void
  remote: () => boolean
  remoteFiles: ReturnType<typeof createLoading>["remoteFiles"]
  ui: Ui
  unlisted: ReturnType<typeof createFileList>["unlisted"]
}

export function createListStatus(input: ListStatusDeps) {
  const { commitView, ctx, deps, error, files, prKey, preview, previewError, previewFetching } = input
  const { props, refreshAll, remote, remoteFiles, ui, unlisted } = input
  const commitError = () => (commitView() ? previewError() : undefined)
  /** What stands in for the file list until it's read, or why it couldn't be. */
  const ListPending = () => (
    <div class="wcp-empty wcp-empty-state">
      <Show
        when={!commitError() && !error()}
        fallback={
          <>
            <span class="wcp-preview-error">{commitError() || error()}</span>
            <Show when={prKey || commitError()}>
              <button type="button" class="wcp-empty-action" onClick={refreshAll}>
                {ctx.t("changes.retry")}
              </button>
            </Show>
          </>
        }
      >
        <LoadingText
          text={
            commitView() && previewFetching()
              ? ctx.t("changes.previewFetching", { number: preview()?.number ?? "" })
              : ctx.t("changes.loading")
          }
        />
      </Show>
    </div>
  )
  /** What the list shown leaves out, or that it couldn't be read again. */
  const ListNotices = () => (
    <>
      <Show when={unlisted() > 0}>
        <div class="wcp-unlisted" role="status">
          <ui.Icon name="warning" size="small" />
          <span>
            {ctx.t("changes.unlisted", {
              shown: files().length.toLocaleString(),
              total: (files().length + unlisted()).toLocaleString(),
            })}
          </span>
        </div>
      </Show>
      <Show when={prKey && (previewError() || (props.pr && deps.prDetails?.error?.(props.pr)))}>
        {(message) => (
          <div class="wcp-unlisted" role="status" title={message()}>
            <ui.Icon name="warning" size="small" />
            <span>{ctx.t("changes.refreshFailed", { number: preview()?.number ?? "" })}</span>
            <button type="button" class="wcp-empty-action" onClick={refreshAll}>
              {ctx.t("changes.retry")}
            </button>
          </div>
        )}
      </Show>
      <Show when={!prKey && commitError()}>
        {(message) => (
          <div class="wcp-unlisted" role="status" title={message()}>
            <ui.Icon name="warning" size="small" />
            <span>{ctx.t("changes.commitsNotUpdated")}</span>
            <button type="button" class="wcp-empty-action" onClick={refreshAll}>
              {ctx.t("changes.retry")}
            </button>
          </div>
        )}
      </Show>
      <Show when={remote() && remoteFiles.truncated}>
        <div class="wcp-unlisted" role="status">
          <ui.Icon name="warning" size="small" />
          <span>{ctx.t("changes.remoteTruncated", { shown: files().length.toLocaleString() })}</span>
        </div>
      </Show>
    </>
  )
  return { ListNotices, ListPending }
}
