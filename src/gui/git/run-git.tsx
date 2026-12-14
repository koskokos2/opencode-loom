import type { Ui } from "@opencode/plugin/gui"
import { createSignal, onCleanup, Show } from "solid-js"
import type { FailurePr, FailureReport, FailureState } from "../../git-recovery"
import type { PromptKey, PromptVars } from "../../prompts"
import type { GitResult } from "../../rpc/git-types"
import { basename } from "../paths"
import type { GuiContext, LoomClient } from "../plugin-context"
import type { GitAction } from "../pr-types"

export type RunGitDeps = {
  branch: (directory: string) => string | undefined
  checkRepoHealth: (fresh?: boolean) => Promise<void>
  ctx: GuiContext
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  gitRpc: () => LoomClient | undefined
  gitRuns: Map<string, { reveal: () => void } | "preparing">
  gitSummary: (action: GitAction, result: GitResult, target?: string) => string
  lastLine: (raw: string) => string
  prompt: (key: PromptKey, vars?: PromptVars) => string
  refreshGitFor: (directories: string[]) => Promise<void>
  scheduleBranchPrs: (force?: boolean) => void
  stateSnapshot: (directory: string) => FailureState | undefined
  terminalText: (raw: string) => string
  ui: Ui
  withSiblingWorktrees: (directories: string[]) => string[]
}

export function createRunGit(deps: RunGitDeps) {
  // Keep failed actions available for inspection in this window only, bounded because a dialog owns Git output.
  const [gitFailures, setFailures] = createSignal<
    { directory: string; action: GitAction; runID: string; reveal: () => void }[]
  >([])
  const {
    branch,
    checkRepoHealth,
    ctx,
    fixFailure,
    gitRpc,
    gitRuns,
    gitSummary,
    lastLine,
    prompt,
    refreshGitFor,
    scheduleBranchPrs,
    stateSnapshot,
    terminalText,
    ui,
    withSiblingWorktrees,
  } = deps

  // Runs a git action on the server. The dialog shows progress and can be sent to the background; success closes
  // it with a notice, failure keeps it open (or reopens on request) with git's error.
  const runGit = (input: {
    action: GitAction
    directory: string
    target?: string
    start: (rpc: NonNullable<ReturnType<typeof gitRpc>>, runID: string) => Promise<GitResult>
    /** Replaces the one-line summary, e.g. with a clearer reason than git's output. */
    summary?: (result: GitResult) => string | undefined
    /** Runs after the action finished and its dialog closed or stayed open on failure. */
    onDone?: (result: GitResult) => void
    /**
     * Offers a failed run to the agent in a fresh session, with a report of what was asked for, where, and the
     * folder's state when it started. `action` follows "I asked Loom to".
     */
    fix: {
      action: string
      command: string
      source: string
      pr?: FailurePr
      details?: FailureReport["details"] | (() => FailureReport["details"])
    }
    /** Offers a failed run another way to go, like stashing what blocked it; replaces Fix in new session. */
    retry?: { label: string; when: (result: GitResult) => boolean; run: () => void }
  }) => {
    const summarize = (done: GitResult) => input.summary?.(done) ?? gitSummary(input.action, done, input.target)
    const rpc = gitRpc()
    if (!rpc) return
    const existing = gitRuns.get(input.directory)
    if (existing && existing !== "preparing") return existing.reveal()
    const runID = crypto.randomUUID()
    const startedAt = Date.now()
    const before = stateSnapshot(input.directory)
    const folder = basename(input.directory)
    const description = [folder, branch(input.directory)].filter(Boolean).join(" · ")
    const [output, setOutput] = createSignal("")
    const [result, setResult] = createSignal<GitResult>()
    const [expanded, setExpanded] = createSignal(false)
    let handle: { close(): void } | undefined
    const unsubscribe = rpc.events.on("output", (event) => {
      if (event.data.runID === runID) setOutput((text) => text + event.data.text)
    })

    const canRetry = (done: GitResult | undefined) => done?.ok === false && !!input.retry?.when(done)
    const retry = () => {
      handle?.close()
      input.retry?.run()
    }
    const canFix = (done: GitResult | undefined) => done?.ok === false && !canRetry(done)
    // A stash Loom made and couldn't put back needs its own care: one that was never applied, or one applied partway.
    const fix = () => {
      const failed = result()
      if (!failed) return
      handle?.close()
      const { action, command, source, pr } = input.fix
      const details = (typeof input.fix.details === "function" ? input.fix.details() : input.fix.details) ?? []
      const stash = failed.stashBackup
      void fixFailure(
        {
          action,
          source,
          directory: input.directory,
          at: startedAt,
          state: before,
          pr,
          details: stash ? [...details, { label: "Stash Loom made of the local changes", text: stash }] : details,
          command,
          output: terminalText(failed.output),
        },
        {
          comment: stash
            ? prompt(failed.mergeStep === "merge" ? "fix.stashedPrompt" : "fix.reapplyPrompt", { action, stash })
            : undefined,
        },
      )
    }

    const show = () => {
      handle = ctx.dialogs.open(() => {
        onCleanup(() => (handle = undefined))
        let log: HTMLPreElement | undefined
        const text = () => terminalText(result()?.output ?? output())
        const follow = () => queueMicrotask(() => log && (log.scrollTop = log.scrollHeight))
        return (
          <ui.Dialog
            title={ctx.t(`git.title.${input.action}`)}
            description={description}
            size="fit"
            footer={
              canRetry(result()) ? (
                <ui.Button variant="submit" onClick={retry}>
                  {input.retry?.label}
                </ui.Button>
              ) : canFix(result()) ? (
                <ui.Button variant="submit" onClick={fix}>
                  {ctx.t("git.fixInSession")}
                </ui.Button>
              ) : undefined
            }
          >
            <div class="wts-git-run">
              <div class="wts-git-run-status" classList={{ "wts-git-failed": result()?.ok === false }}>
                <Show when={result()} fallback={<span class="wts-spinner" />}>
                  {(done) => <ui.Icon name={done().ok ? "circle-check" : "circle-x"} size="small" />}
                </Show>
                <span>
                  <Show
                    when={result()}
                    fallback={ctx.t(`git.running.${input.action}`, {
                      branch: input.target ?? "",
                    })}
                  >
                    {(done) => summarize(done())}
                  </Show>
                </span>
              </div>
              <Show when={!result() && lastLine(output())}>
                {(line) => <div class="wts-git-progress">{line()}</div>}
              </Show>
              <Show when={text()}>
                <button type="button" class="wts-more-button wts-git-toggle" onClick={() => setExpanded(!expanded())}>
                  {ctx.t(expanded() ? "git.hideOutput" : "git.showOutput")}
                </button>
                <Show when={expanded()}>
                  <pre ref={log} class="wts-git-log">
                    {(follow(), text())}
                  </pre>
                </Show>
              </Show>
            </div>
          </ui.Dialog>
        )
      })
    }

    const entry = { reveal: () => void (handle ?? show()) }
    gitRuns.set(input.directory, entry)
    show()
    void input
      .start(rpc, runID)
      .catch((cause: unknown) => ({
        ok: false,
        output: cause instanceof Error ? cause.message : String(cause),
      }))
      .then((done) => {
        if (gitRuns.get(input.directory) === entry) gitRuns.delete(input.directory)
        unsubscribe()
        setResult(done)
        // The server notes any performance warning git printed, which makes that repo's health due at once.
        void checkRepoHealth()
        // Pulls, pushes and switches report their own folder through the server's change event.
        if (input.action === "pull")
          void refreshGitFor(withSiblingWorktrees([input.directory]).filter((item) => item !== input.directory))
        else if (input.action === "review") void refreshGitFor([input.directory])
        const summary = summarize(done)
        setFailures((list) => {
          const rest = list.filter((item) => item.directory !== input.directory || item.action !== input.action)
          if (done.ok) return rest
          const reveal = () => {
            setFailures((items) => items.filter((item) => item.runID !== runID))
            entry.reveal()
          }
          return [{ directory: input.directory, action: input.action, runID, reveal }, ...rest].slice(0, 10)
        })
        if (done.ok) {
          scheduleBranchPrs(true)
          handle?.close()
          ctx.toast.show({ variant: "success", title: summary, description })
          input.onDone?.(done)
          return
        }
        setExpanded(true)
        if (!handle) {
          ctx.toast.show({
            variant: "error",
            title: summary,
            description,
            actions: [
              { label: ctx.t("git.details"), run: show },
              ...(canRetry(done) && input.retry ? [{ label: input.retry.label, run: retry }] : []),
              ...(canFix(done) ? [{ label: ctx.t("git.fixInSession"), run: fix }] : []),
            ],
          })
        }
        input.onDone?.(done)
      })
  }
  return { runGit, gitFailures }
}
