import type { Context, Ui } from "@opencode/plugin/gui"
import type { JSX } from "solid-js"
import { createSignal } from "solid-js"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import { clicked } from "./clicked"
import { type createFailure, lostReply } from "./failure"
import { STALE_REVIEW } from "../../review-revision"
import { reviewState } from "../revisions"
import { isRunning, markRunning } from "./running"
import { staleReview } from "./stale-review"
import { prKey } from "../../pr-queue"

// Summaries written but not submitted, by PR. Escape closes the dialog without a callback, so they're kept as typed.
const unsent = new Map<string, string>()

export type RequestChangesDeps = {
  ctx: Context
  deps: PrPanelDeps
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  prName: (currentPr: Details) => string
  SubmitKeys: () => JSX.Element
  ui: Ui
}

export function createRequestChanges(input: RequestChangesDeps) {
  const { ctx, deps, failure, load, prName, SubmitKeys, ui } = input

  // GitHub needs a summary to request changes, so this asks for one before submitting.
  // `unseen` reviews commits whose diff couldn't be loaded, after being told so.
  const requestChangesOn = (shown: Details, unseen = false): void => {
    const currentPr = clicked(shown)
    const key = prKey(currentPr)
    const requestingChanges = () => isRunning(currentPr, "requestChanges")
    const sha = currentPr.headSha
    if (!unseen && reviewState(currentPr) !== "reviewed")
      return staleReview(ctx, deps, currentPr, load, () => requestChangesOn(currentPr, true))
    const [polishing, setPolishing] = createSignal(false)
    const [text, setText] = createSignal(unsent.get(key) ?? "")
    // After a send that may have failed, Cancel is how to go and check the PR, so it keeps the summary too.
    let tried = false
    ctx.dialogs.open((handle) => {
      const submit = async () => {
        const rpc = deps.rpc()
        if (!rpc || !text().trim() || requestingChanges() || polishing()) return
        markRunning(currentPr, "requestChanges", true)
        tried = true
        const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
          action: `request changes on ${prName(currentPr)}, with the review summary below`,
          source: "Loom's pull request panel: Request changes",
          command: `GitHub review REQUEST_CHANGES on ${sha}, only if it is still the head`,
          details: [
            { label: "My review before", text: currentPr.viewerReview || "none" },
            { label: "Review summary", text: text() },
          ],
        })
        try {
          const result = await rpc.githubRequestChanges({
            sha,
            repo: currentPr.repo,
            number: currentPr.number,
            body: text(),
          })
          if (!result.ok) {
            if (result.output === STALE_REVIEW) {
              handle.close()
              return staleReview(ctx, deps, currentPr, load)
            }
            fail(result.output, load)
            return
          }
          unsent.delete(key)
          handle.close()
          ctx.toast.show({
            variant: "success",
            title: ctx.t("pr.requestedChangesToast", { number: currentPr.number }),
          })
          await load()
          deps.onReviewed?.()
        } catch (cause) {
          fail(lostReply(cause), load)
        } finally {
          markRunning(currentPr, "requestChanges", false)
        }
      }
      return (
        <ui.Dialog
          title={ctx.t("pr.requestChangesTitle", { number: currentPr.number })}
          footer={
            <>
              <ui.Button
                variant="ghost"
                disabled={requestingChanges()}
                onClick={() => {
                  if (!tried) unsent.delete(key)
                  handle.close()
                }}
              >
                {ctx.t("pr.cancel")}
              </ui.Button>
              <ui.Button
                variant="submit"
                busy={requestingChanges()}
                disabled={!text().trim() || polishing()}
                onClick={() => void submit()}
              >
                {ctx.t("pr.requestChanges")}
                <SubmitKeys />
              </ui.Button>
            </>
          }
        >
          <div class="wpr-review-editor">
            <p class="wpr-review-note">{ctx.t("pr.requestChangesDescription", { sha: sha.slice(0, 7) })}</p>
            <deps.PolishField
              target={`${currentPr.repo}#${currentPr.number}`}
              value={text()}
              disabled={requestingChanges()}
              onBusyChange={setPolishing}
            >
              <textarea
                class="wpr-review-input"
                rows={5}
                autofocus
                disabled={requestingChanges()}
                aria-label={ctx.t("pr.requestChanges")}
                placeholder={ctx.t("pr.requestChangesPlaceholder")}
                value={text()}
                onInput={(event) => {
                  setText(event.currentTarget.value)
                  unsent.set(key, text())
                }}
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
  return requestChangesOn
}
