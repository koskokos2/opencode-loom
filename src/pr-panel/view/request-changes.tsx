import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createSignal } from "solid-js"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import type { createFailure } from "./failure"
import { reviewRevision, STALE_REVIEW } from "../../review-revision"
import { staleReview } from "./stale-review"
import { prKey } from "../../pr-queue"

const interrupted = new Map<string, string>()

export type RequestChangesDeps = {
  ctx: Context
  deps: PrPanelDeps
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  prName: (currentPr: Details) => string
  requestingChanges: Accessor<boolean>
  setRequestingChanges: Setter<boolean>
  SubmitKeys: () => JSX.Element
  ui: Ui
}

export function createRequestChanges(input: RequestChangesDeps) {
  const { ctx, deps, failure, load, prName, requestingChanges, setRequestingChanges, SubmitKeys, ui } = input

  // GitHub needs a summary to request changes, so this asks for one before submitting.
  const requestChangesOn = (currentPr: Details) => {
    const key = prKey(currentPr)
    const sha = reviewRevision(currentPr)
    if (!sha || sha !== currentPr.headSha) return staleReview(ctx, deps, currentPr, load)
    const [polishing, setPolishing] = createSignal(false)
    const [text, setText] = createSignal(interrupted.get(key) ?? "")
    ctx.dialogs.open((handle) => {
      const submit = async () => {
        const rpc = deps.rpc()
        if (!rpc || !text().trim() || requestingChanges() || polishing()) return
        setRequestingChanges(true)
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
              interrupted.set(key, text())
              handle.close()
              return staleReview(ctx, deps, currentPr, load)
            }
            fail(result.output)
            return
          }
          interrupted.delete(key)
          handle.close()
          ctx.toast.show({
            variant: "success",
            title: ctx.t("pr.requestedChangesToast", { number: currentPr.number }),
          })
          await load()
          deps.onReviewed?.()
        } catch (cause) {
          fail(String(cause))
        } finally {
          setRequestingChanges(false)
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
                  interrupted.delete(key)
                  handle.close()
                }}
              >
                {ctx.t("pr.cancel")}
              </ui.Button>
              <ui.Button
                variant="submit"
                disabled={!text().trim() || requestingChanges() || polishing()}
                onClick={() => void submit()}
              >
                {ctx.t(requestingChanges() ? "pr.requestingChanges" : "pr.requestChanges")}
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
  return requestChangesOn
}
