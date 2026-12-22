import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, on, untrack } from "solid-js"
import type { BranchPullRequest } from "../../rpc/github-types"

/** Follows pushes to the PR a tab shows, and changes of its base branch. */
export function createPrMoves(input: {
  commitBase: Accessor<string | undefined>
  ctx: Context
  loadCommits: () => Promise<void>
  preview: Accessor<BranchPullRequest | undefined>
  prKey: string | undefined
  visible: () => boolean
}) {
  const { commitBase, ctx, loadCommits, preview, prKey, visible } = input
  if (!prKey) return
  // A deferred effect isn't given the value it started with, so the first change would look like the first load.
  let shownHead = untrack(() => preview()?.headSha)
  let shownBase = untrack(commitBase)
  // The new commits show in place; the files that didn't change keep their place and state.
  createEffect(
    on(
      () => preview()?.headSha,
      (head) => {
        const before = shownHead
        if (!head || head === before) return
        shownHead = head
        void loadCommits()
        const pr = untrack(preview)
        if (before && pr && untrack(visible)) ctx.toast.show({ title: ctx.t("changes.prMoved", { number: pr.number }) })
      },
      { defer: true },
    ),
  )
  // A retargeted PR compares with another branch, so the tab starts over on it.
  createEffect(
    on(
      commitBase,
      (base) => {
        const before = shownBase
        if (!base || base === before) return
        shownBase = base
        const pr = untrack(preview)
        if (before && pr && untrack(visible))
          ctx.toast.show({ title: ctx.t("changes.prRetargeted", { number: pr.number, base }) })
      },
      { defer: true },
    ),
  )
}
