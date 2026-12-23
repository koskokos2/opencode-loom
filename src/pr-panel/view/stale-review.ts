import type { Context } from "@opencode/plugin/gui"
import type { PrPanelDeps } from "../deps"
import { reviewState } from "../revisions"
import type { Details } from "../types"

/** Says the PR has commits to look at first, and offers their diff. `proceed` is
 * offered too if that couldn't be loaded. */
export function staleReview(
  ctx: Context,
  deps: PrPanelDeps,
  pr: Details,
  load: () => Promise<void>,
  proceed?: () => void,
) {
  const unreadable = proceed && reviewState(pr) === "failed"
  const session = ctx.sessions.current()
  void load()
  ctx.toast.show({
    variant: "error",
    title: ctx.t("pr.changed"),
    description: unreadable ? ctx.t("pr.unreadable", { sha: pr.headSha.slice(0, 7) }) : ctx.t("pr.changedDescription"),
    actions: session
      ? [
          {
            label: ctx.t("pr.reviewChanges"),
            run: () =>
              deps.openChanges(session.id, {
                repo: pr.repo,
                number: pr.number,
                title: pr.title,
                branch: pr.branch,
                base: pr.base,
                url: pr.url,
                id: pr.id,
              }),
          },
          ...(unreadable
            ? [
                {
                  label: ctx.t("pr.reviewAnyway"),
                  run: () => {
                    if (ctx.sessions.current()?.id === session.id) proceed()
                  },
                },
              ]
            : []),
        ]
      : [],
  })
}
