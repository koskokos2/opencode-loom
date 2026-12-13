import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createSignal } from "solid-js"
import type { GitResult } from "../../rpc/git-types"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import type { createFailure } from "./failure"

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
    const [polishing, setPolishing] = createSignal(false)
    const [text, setText] = createSignal("")
    ctx.dialogs.open((handle) => {
      const submit = async () => {
        const rpc = deps.rpc()
        if (!rpc || !text().trim() || requestingChanges() || polishing()) return
        setRequestingChanges(true)
        const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
          action: `request changes on ${prName(currentPr)}, with the review summary below`,
          source: "Loom's pull request panel: Request changes",
          command: `gh pr review ${currentPr.number} --request-changes --body <summary> --repo ${currentPr.repo}`,
          details: [
            { label: "My review before", text: currentPr.viewerReview || "none" },
            { label: "Review summary", text: text() },
          ],
        })
        try {
          const result = (await rpc.githubRequestChanges({
            repo: currentPr.repo,
            number: currentPr.number,
            body: text(),
          })) as GitResult
          if (!result.ok) {
            fail(result.output)
            return
          }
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
              <ui.Button variant="ghost" onClick={handle.close}>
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
            <p class="wpr-review-note">{ctx.t("pr.requestChangesDescription")}</p>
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
