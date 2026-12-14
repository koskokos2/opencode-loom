import type { Context } from "@opencode/plugin/gui"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"

export function staleReview(ctx: Context, deps: PrPanelDeps, pr: Details, load: () => Promise<void>) {
  const session = ctx.sessions.current()
  void load()
  ctx.toast.show({
    variant: "error",
    title: ctx.t("pr.changed"),
    description: ctx.t("pr.changedDescription"),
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
        ]
      : [],
  })
}
