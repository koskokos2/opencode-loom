import type { Context } from "@opencode/plugin/gui"
import type { FailureReport } from "../../git-recovery"
import type { PrPanelDeps } from "../deps"
import type { Details, PrTarget } from "../types"

export type FailureDeps = {
  ctx: Context
  deps: PrPanelDeps
  props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }
}

export function createFailure(input: FailureDeps) {
  const { ctx, deps, props } = input

  // Records when a GitHub action started, and the folder's state then; the returned function reports its failure
  // with Fix in new session.
  const failure = (
    title: string,
    currentPr: Details,
    intent: Pick<FailureReport, "action" | "source" | "command" | "details">,
  ) => {
    const started = { directory: props.directory, at: Date.now(), state: deps.snapshot(props.directory) }
    return (output: string) =>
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
