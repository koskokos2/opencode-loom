import type { Context } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import { failureHeadline, type FailureReport, plainGitOutput } from "../../git-recovery"
import type { ChangesPanelDeps } from "../deps"

export type FailureNotice = (title: string, report: FailureReport, summary?: string) => () => void

/**
 * Reports a failed action with a one-line toast. Its full output, which a commit hook or gh can make hundreds of lines
 * long, opens in a dialog that scrolls it and offers Copy and Fix in new session.
 */
export function createFailureNotice(input: {
  ctx: Context
  deps: Pick<ChangesPanelDeps, "fixFailure" | "reportFailure">
}) {
  const { ctx, deps } = input
  const ui = ctx.ui

  const showDetails = (title: string, report: FailureReport) => {
    const output = plainGitOutput(report.output).trim()
    ctx.dialogs.open((dialog) => {
      const [copied, setCopied] = createSignal(false)
      const copy = () =>
        void navigator.clipboard
          .writeText(output)
          .then(() => setCopied(true))
          .catch(() => ctx.toast.show({ variant: "error", title: ctx.t("folder.copyFailed") }))
      const fix = () => {
        dialog.close()
        deps.fixFailure(report)
      }
      return (
        <ui.Dialog
          title={title}
          size="large"
          footer={
            <>
              <ui.Button variant="neutral" onClick={copy}>
                {ctx.t(copied() ? "changes.copied" : "changes.copy")}
              </ui.Button>
              <ui.Button variant="submit" onClick={fix}>
                {ctx.t("git.fixInSession")}
              </ui.Button>
            </>
          }
        >
          <pre class="wts-git-log wts-git-log-tall">{output || "(no output)"}</pre>
        </ui.Dialog>
      )
    })
  }

  const showFailure: FailureNotice = (title, report, summary) => {
    const headline = summary ?? failureHeadline(report.output)
    if (deps.reportFailure) {
      deps.reportFailure(title, report, headline)
      return () => {}
    }
    ctx.toast.show({
      variant: "error",
      title,
      ...(headline ? { description: headline } : {}),
      actions: [
        { label: ctx.t("git.details"), run: () => showDetails(title, report) },
        { label: ctx.t("git.fixInSession"), run: () => deps.fixFailure(report) },
      ],
    })
    return () => showDetails(title, report)
  }
  return showFailure
}
