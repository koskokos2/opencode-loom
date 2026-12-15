import type { Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { For, Show } from "solid-js"
import type { SprintPullRequests } from "../../rpc/linear-types"
import type { GuiContext } from "../plugin-context"
import type { PrLoads } from "./pr-loads"
import { refreshRows, type LoadStep } from "./refresh-rows"

const MARKS: Record<LoadStep, string> = { waiting: "·", running: "", done: "✓", failed: "✕" }

export function createRefreshButton(deps: {
  ctx: GuiContext
  loads: PrLoads
  sprint: Accessor<SprintPullRequests | undefined>
  ui: Ui
}) {
  const { ctx, loads, sprint, ui } = deps
  /** Refreshes the PR lists; while one is under way, its tooltip lists what's done and what it's still waiting on. */
  return (props: { github: boolean; sprint: boolean; busy: boolean; onClick: () => void }) => {
    const rows = () =>
      refreshRows({
        prs: props.github ? loads.prsLoad() : undefined,
        sprintLoad: props.sprint ? loads.sprintLoad() : undefined,
        sprint: props.sprint ? sprint() : undefined,
      })
    const status = (
      <Show when={props.busy && rows().length > 0} fallback={ctx.t("prs.refresh")}>
        <span class="wts-refresh-status">
          <span>{ctx.t("prs.refreshing")}</span>
          <For each={rows()}>
            {(row) => (
              <span class="wts-refresh-step" data-state={row.state}>
                <span class="wts-refresh-mark" aria-hidden="true">
                  <Show when={row.state !== "running"} fallback={<span class="wts-spinner" />}>
                    {MARKS[row.state]}
                  </Show>
                </span>
                {row.count === undefined ? ctx.t(row.text, row.params) : ctx.plural("prs.step.statusesOf", row.count)}
              </span>
            )}
          </For>
        </span>
      </Show>
    )
    return (
      <ui.Tooltip value={status} placement="bottom">
        <ui.IconButton
          icon="refresh"
          size="small"
          variant="ghost-muted"
          busy={props.busy}
          label={ctx.t("prs.refresh")}
          onClick={props.onClick}
        />
      </ui.Tooltip>
    )
  }
}
