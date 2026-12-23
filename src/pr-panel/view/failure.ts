import type { Context } from "@opencode/plugin/gui"
import { errorText } from "../../error-text"
import type { FailureReport } from "../../git-recovery"
import { UNCONFIRMED, unconfirmed } from "../../github/unconfirmed"
import type { PrPanelDeps } from "../deps"
import type { Details, PrTarget } from "../types"

export type FailureDeps = {
  ctx: Context
  deps: PrPanelDeps
  props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }
}

/** What to report for a write whose reply was lost on the way from the server, which may have sent it. */
export const lostReply = (cause: unknown, message = UNCONFIRMED) => `${message}\n${errorText(cause)}`

/** Says that a write's outcome is unknown and reads the PR again. Returns false for a plain failure. */
export function reportUnconfirmed(ctx: Context, output: string, reload?: () => Promise<void>) {
  if (!unconfirmed(output)) return false
  ctx.toast.show({ title: ctx.t("pr.unconfirmed"), description: output })
  void reload?.()
  return true
}

export function createFailure(input: FailureDeps) {
  const { ctx, deps, props } = input

  // Records when a GitHub action started, and the folder's state then; the returned function reports its failure
  // with Fix in new session, or that GitHub may have accepted it, which `reload` then finds out.
  const failure = (
    title: string,
    currentPr: Details,
    intent: Pick<FailureReport, "action" | "source" | "command" | "details">,
  ) => {
    const started = { directory: props.directory, at: Date.now(), state: deps.snapshot(props.directory) }
    return (output: string, reload?: () => Promise<void>) =>
      reportUnconfirmed(ctx, output, reload) ||
      ctx.toast.show({
        variant: "error",
        title,
        description: output,
        actions: [
          {
            label: ctx.t("git.fixInSession"),
            run: () =>
              deps.fixFailure({
                ...started,
                ...intent,
                pr: {
                  repo: currentPr.repo,
                  number: currentPr.number,
                  title: currentPr.title,
                  url: currentPr.url,
                  branch: currentPr.branch,
                  base: currentPr.base,
                  headSha: currentPr.headSha,
                },
                output,
              }),
          },
        ],
      })
  }
  return failure
}
