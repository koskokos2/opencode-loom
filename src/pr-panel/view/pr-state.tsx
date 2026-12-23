import type { Context, Ui } from "@opencode/plugin/gui"
import type { JSX } from "solid-js"
import { createSignal } from "solid-js"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import { clicked } from "./clicked"
import { type createFailure, lostReply } from "./failure"
import { isRunning, markRunning } from "./running"

export type PrStateDeps = {
  ctx: Context
  deps: PrPanelDeps
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  prName: (currentPr: Details) => string
  SubmitKeys: () => JSX.Element
  ui: Ui
}

export function createPrState(input: PrStateDeps) {
  const { ctx, deps, failure, load, prName, SubmitKeys, ui } = input

  const markReady = async (shown: Details) => {
    const currentPr = clicked(shown)
    const rpc = deps.rpc()
    if (!rpc || !currentPr.id || isRunning(currentPr, "markReady")) return
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("pr.markReadyTitle", { number: currentPr.number }),
      description: ctx.t("pr.markReadyDescription"),
      confirm: ctx.t("pr.markReady"),
    })
    if (!ok || isRunning(currentPr, "markReady")) return
    markRunning(currentPr, "markReady", true)
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `mark draft ${prName(currentPr)} ready for review`,
      source: "Loom's pull request panel: Ready for review",
      command: `gh api graphql (markPullRequestReadyForReview mutation, id ${currentPr.id})`,
    })
    try {
      const result = await rpc.githubMarkReady({ prId: currentPr.id })
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      await load()
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      markRunning(currentPr, "markReady", false)
    }
  }

  // Hidden rather than disabled when GitHub wouldn't allow it, so merged PRs and read-only viewers see nothing.
  const stateAction = (currentPr: Details): "close" | "reopen" | undefined =>
    currentPr.state === "OPEN" && currentPr.canClose
      ? "close"
      : currentPr.state === "CLOSED" && currentPr.canReopen
        ? "reopen"
        : undefined

  const setPrState = async (currentPr: Details, state: "closed" | "open", comment = "") => {
    const rpc = deps.rpc()
    if (!rpc || isRunning(currentPr, "state")) return false
    markRunning(currentPr, "state", true)
    const closing = state === "closed"
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `${closing ? "close" : "reopen"} ${prName(currentPr)}${comment.trim() ? ", posting the comment below first" : ""}`,
      source: `Loom's pull request panel: ${closing ? "Close" : "Reopen"} pull request`,
      command: `gh pr ${closing ? "close" : "reopen"} ${currentPr.number} --repo ${currentPr.repo}${comment.trim() ? " --comment <comment>" : ""}`,
      details: comment.trim() ? [{ label: "Comment", text: comment.trim() }] : [],
    })
    try {
      const result = await rpc.githubSetPullRequestState({
        repo: currentPr.repo,
        number: currentPr.number,
        state,
        ...(comment.trim() ? { comment } : {}),
      })
      if (!result.ok) {
        fail(result.output, load)
        return false
      }
      ctx.toast.show({
        variant: "success",
        title: ctx.t(closing ? "pr.closedToast" : "pr.reopenedToast", { number: currentPr.number }),
      })
      await load()
      if (!closing) deps.onReopened?.()
      return true
    } catch (cause) {
      fail(lostReply(cause), load)
      return false
    } finally {
      markRunning(currentPr, "state", false)
    }
  }

  const reopenPr = (currentPr: Details) => setPrState(clicked(currentPr), "open")

  const closePr = (shown: Details) => {
    const currentPr = clicked(shown)
    const changingState = () => isRunning(currentPr, "state")
    const [polishing, setPolishing] = createSignal(false)
    const [text, setText] = createSignal("")
    ctx.dialogs.open((handle) => {
      const submit = async () => {
        if (polishing()) return
        if (await setPrState(currentPr, "closed", text())) handle.close()
      }
      return (
        <ui.Dialog
          title={ctx.t("pr.closeTitle", { number: currentPr.number })}
          footer={
            <>
              <ui.Button variant="ghost" onClick={handle.close}>
                {ctx.t("pr.cancel")}
              </ui.Button>
              <ui.Button variant="submit" busy={changingState()} disabled={polishing()} onClick={() => void submit()}>
                {ctx.t("pr.close")}
                <SubmitKeys />
              </ui.Button>
            </>
          }
        >
          <div class="wpr-review-editor">
            <p class="wpr-review-note">{ctx.t("pr.closeDescription")}</p>
            <deps.PolishField
              target={`${currentPr.repo}#${currentPr.number}`}
              value={text()}
              disabled={changingState()}
              onBusyChange={setPolishing}
            >
              <textarea
                class="wpr-review-input"
                rows={4}
                autofocus
                aria-label={ctx.t("pr.closeCommentPlaceholder")}
                placeholder={ctx.t("pr.closeCommentPlaceholder")}
                value={text()}
                onInput={(event) => setText(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault()
                    void submit()
                  }
                }}
              />
            </deps.PolishField>
          </div>
        </ui.Dialog>
      )
    })
  }
  return { closePr, markReady, reopenPr, stateAction }
}
