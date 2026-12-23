import type { Context, Ui } from "@opencode/plugin/gui"
import { createSignal, For, Show } from "solid-js"
import { focusLeft } from "../../focus"
import { mergeLabel as outcomeLabel, merges } from "../../gui/prs/merge-tracking"
import type { PrPanelDeps } from "../deps"
import type { Details, MergeMethod } from "../types"
import { clicked } from "./clicked"
import type { createFailure } from "./failure"
import { MERGE_CHANGED, mergeProblem } from "./merge-check"
import { isRunning, markRunning } from "./running"

export type MergeDeps = {
  ctx: Context
  deps: PrPanelDeps
  failure: ReturnType<typeof createFailure>
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  prName: (currentPr: Details) => string
  ui: Ui
}

export function createMerge(input: MergeDeps) {
  const { ctx, deps, failure, load, prName, ui } = input

  // Undefined hides Merge (draft, closed, no permission); `reason` shows it disabled with that tooltip.
  const mergeState = (currentPr: Details): { reason?: string } | undefined => {
    const merge = currentPr.merge
    if (!merge?.canMerge || merge.methods.length === 0 || currentPr.draft || currentPr.state !== "OPEN")
      return undefined
    const tracked = merges(ctx).find(currentPr)
    if (tracked && tracked.headSha === currentPr.headSha && tracked.state !== "failed" && tracked.state !== "pending")
      return { reason: outcomeLabel(ctx, tracked.state, currentPr.number) }
    if (merge.queue) return { reason: ctx.t("pr.mergeQueue") }
    if (currentPr.mergeable === "CONFLICTING" || currentPr.mergeState === "DIRTY")
      return { reason: ctx.t("pr.mergeConflicts") }
    if (currentPr.mergeState === "BEHIND") return { reason: ctx.t("pr.mergeBehind") }
    if (currentPr.mergeState === "BLOCKED") return { reason: ctx.t("pr.mergeBlocked") }
    if (currentPr.mergeable !== "MERGEABLE" || !["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(currentPr.mergeState))
      return { reason: ctx.t("pr.mergeChecking") }
    if (!currentPr.headSha) return { reason: ctx.t("pr.mergeChecking") }
    return {}
  }
  const mergeLabel = (method: MergeMethod) =>
    ctx.t(method === "squash" ? "pr.squashMerge" : method === "rebase" ? "pr.rebaseMerge" : "pr.mergeCommit")
  // Renders a translated string with one interpolated value, such as a branch name, set in code style.
  const withCode = (key: string, name: string, value: string) => {
    const marker = "\u0000"
    const [before, after = ""] = ctx.t(key, { [name]: marker }).split(marker)
    return (
      <>
        {before}
        <code class="wpr-merge-code">{value}</code>
        {after}
      </>
    )
  }
  const mergeHint = (method: MergeMethod) =>
    ctx.t(
      method === "squash" ? "pr.squashMergeHint" : method === "rebase" ? "pr.rebaseMergeHint" : "pr.mergeCommitHint",
    )
  const mergePr = (shown: Details) => {
    const currentPr = clicked(shown)
    const merge = currentPr.merge
    if (!merge) return
    const merging = () => isRunning(currentPr, "merge")
    const remembered = deps.mergeMethodOf(currentPr.repo)
    const fallback = merge.methods.find((method) => method === merge.defaultMethod) ?? merge.methods[0]
    const [method, setMethod] = createSignal<MergeMethod>(
      remembered && merge.methods.includes(remembered) ? remembered : fallback,
    )
    const [title, setTitle] = createSignal(`${currentPr.title} (#${currentPr.number})`)
    // When the repo deletes merged branches itself, Loom leaves it to GitHub instead of racing it.
    const [deleteBranch, setDeleteBranch] = createSignal(false)
    const [methodsOpen, setMethodsOpen] = createSignal(false)
    let mergeCaret: HTMLButtonElement | undefined
    ctx.dialogs.open((handle) => {
      const submit = async () => {
        const rpc = deps.rpc()
        if (!rpc || merging()) return
        markRunning(currentPr, "merge", true)
        const deleting = deleteBranch() && !merge.deleteBranch && !currentPr.fork
        const fail = failure(ctx.t("pr.mergeFailed"), currentPr, {
          action: `merge ${prName(currentPr)} into ${currentPr.base} using ${method() === "squash" ? "squash and merge" : method() === "rebase" ? "rebase and merge" : "a merge commit"}, only if its head is still ${currentPr.headSha}${deleting ? `, then delete the ${currentPr.branch} branch on GitHub` : ""}`,
          source: "Loom's pull request panel: Merge",
          command: `gh api -X PUT repos/${currentPr.repo}/pulls/${currentPr.number}/merge -f merge_method=${method()} -f sha=${currentPr.headSha}${method() !== "rebase" && title().trim() ? " -f commit_title=<title below>" : ""} (merge-async when GitHub requires it; gh pr merge --match-head-commit after a server error)`,
          details: [
            ...(method() !== "rebase" && title().trim() ? [{ label: "Commit title", text: title().trim() }] : []),
            {
              label: "Merge state GitHub reported",
              text: `${currentPr.mergeState || "unknown"}, mergeable ${currentPr.mergeable || "unknown"}, checks ${currentPr.checks || "unknown"}, review ${currentPr.review || "none"}`,
            },
          ],
        })
        let problem: string | undefined
        try {
          problem = await mergeProblem(rpc, currentPr)
        } catch (cause) {
          problem = String(cause)
        }
        if (problem) {
          markRunning(currentPr, "merge", false)
          ctx.toast.show({ variant: "error", title: ctx.t("pr.mergeFailed"), description: problem })
          if (problem !== MERGE_CHANGED) return
          handle.close()
          return load()
        }
        try {
          const result = await rpc.githubMergePullRequest({
            repo: currentPr.repo,
            number: currentPr.number,
            sha: currentPr.headSha,
            method: method(),
            ...(method() !== "rebase" && title().trim() ? { title: title() } : {}),
            ...(deleting ? { deleteBranch: true, branch: currentPr.branch } : {}),
          })
          if (!result.ok) {
            merges(ctx).record(currentPr, "failed")
            fail(result.output)
            return
          }
          const outcome = result.pending ?? "merged"
          merges(ctx).record(currentPr, outcome)
          deps.setMergeMethod(currentPr.repo, method())
          handle.close()
          ctx.toast.show({
            variant: result.pending ? "default" : "success",
            title: outcomeLabel(ctx, outcome, currentPr.number),
            ...(result.output ? { description: result.output } : {}),
          })
        } catch {
          merges(ctx).record(currentPr, "pending")
          handle.close()
          ctx.toast.show({ title: outcomeLabel(ctx, "pending", currentPr.number) })
        } finally {
          markRunning(currentPr, "merge", false)
        }
        await load()
      }
      return (
        <ui.Dialog
          title={ctx.t("pr.mergeTitle", { number: currentPr.number })}
          footer={
            <>
              <ui.Button variant="ghost" onClick={handle.close}>
                {ctx.t("pr.cancel")}
              </ui.Button>
              {/* Closes when focus leaves the button group, so a click anywhere else dismisses the menu. */}
              <div
                class="wpr-merge-split"
                onFocusOut={(event) => {
                  if (focusLeft(event)) setMethodsOpen(false)
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || !methodsOpen()) return
                  event.stopPropagation()
                  setMethodsOpen(false)
                }}
              >
                {/* Takes focus from the dialog's own autofocus, which would otherwise land on the commit title. */}
                <button
                  ref={(el) => requestAnimationFrame(() => el.focus({ preventScroll: true }))}
                  type="button"
                  class="wpr-merge-main"
                  disabled={merging()}
                  aria-busy={merging()}
                  onClick={() => void submit()}
                >
                  {mergeLabel(method())}
                </button>
                <Show when={merge.methods.length > 1}>
                  <button
                    ref={mergeCaret}
                    type="button"
                    class="wpr-merge-caret"
                    disabled={merging()}
                    aria-label={ctx.t("pr.mergeMethod")}
                    aria-haspopup="menu"
                    aria-expanded={methodsOpen()}
                    onClick={() => setMethodsOpen((open) => !open)}
                  >
                    <ui.Icon name="chevron-down" size="small" />
                  </button>
                  <Show when={methodsOpen()}>
                    <div class="wpr-menu wpr-merge-menu" role="menu" aria-label={ctx.t("pr.mergeMethod")}>
                      <For each={merge.methods}>
                        {(value) => (
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={method() === value}
                            class="wpr-merge-option"
                            onClick={(event) => {
                              setMethod(value)
                              setMethodsOpen(false)
                              if (event.detail === 0) mergeCaret?.focus({ preventScroll: true })
                            }}
                          >
                            <span class="wpr-merge-option-check">
                              <Show when={method() === value}>
                                <ui.Icon name="check-small" size="small" />
                              </Show>
                            </span>
                            <span class="wpr-merge-option-text">
                              <span class="wpr-merge-option-label">{mergeLabel(value)}</span>
                              <span class="wpr-merge-option-hint">{mergeHint(value)}</span>
                            </span>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </Show>
              </div>
            </>
          }
        >
          <div class="wpr-review-editor">
            <p class="wpr-review-note">{withCode("pr.mergeDescription", "base", currentPr.base)}</p>
            <Show when={method() !== "rebase"}>
              <label class="wpr-merge-field">
                <span class="wpr-merge-field-label">{ctx.t("pr.mergeCommitTitle")}</span>
                {/* A textarea so a long title wraps instead of hiding the PR number; Enter still submits. */}
                <textarea
                  class="wpr-merge-title"
                  rows={1}
                  spellcheck={false}
                  value={title()}
                  onInput={(event) => setTitle(event.currentTarget.value.replace(/\s*\n\s*/g, " "))}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.isComposing) return
                    event.preventDefault()
                    void submit()
                  }}
                />
              </label>
            </Show>
            <Show when={!currentPr.fork}>
              <Show
                when={!merge.deleteBranch}
                fallback={
                  <p class="wpr-merge-auto-delete">
                    <ui.Icon name="check-small" size="small" />
                    <span>{withCode("pr.mergeAutoDeleteBranch", "branch", currentPr.branch)}</span>
                  </p>
                }
              >
                <label class="wpr-merge-delete">
                  <input
                    type="checkbox"
                    checked={deleteBranch()}
                    onChange={(event) => setDeleteBranch(event.currentTarget.checked)}
                  />
                  <span>{withCode("pr.mergeDeleteBranch", "branch", currentPr.branch)}</span>
                </label>
              </Show>
            </Show>
          </div>
        </ui.Dialog>
      )
    })
  }
  return { mergePr, mergeState }
}
