import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { Show } from "solid-js"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import type { createAskAgent } from "./ask-agent"
import type { createLoading } from "./loading"
import type { createPrState } from "./pr-state"
import type { createStatusLabels } from "./status-labels"

export type TitleRowDeps = {
  changingState: Accessor<boolean>
  closePr: ReturnType<typeof createPrState>["closePr"]
  copiedPath: Accessor<string | undefined>
  copyPathValue: ReturnType<typeof createAskAgent>["copyPathValue"]
  ctx: Context
  deps: PrPanelDeps
  load: ReturnType<typeof createLoading>["load"]
  loading: Accessor<boolean>
  reopenPr: ReturnType<typeof createPrState>["reopenPr"]
  stateAction: ReturnType<typeof createPrState>["stateAction"]
  stateKind: ReturnType<typeof createStatusLabels>["stateKind"]
  stateLabel: ReturnType<typeof createStatusLabels>["stateLabel"]
  ui: Ui
}

export function createTitleRow(input: TitleRowDeps) {
  const {
    changingState,
    closePr,
    copiedPath,
    copyPathValue,
    ctx,
    deps,
    load,
    loading,
    reopenPr,
    stateAction,
    stateKind,
    stateLabel,
    ui,
  } = input

  const TitleRow = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <div class="wpr-title-row">
        <span
          class="wpr-state-icon"
          data-kind={stateKind(currentPr())}
          title={stateLabel(currentPr())}
          aria-label={stateLabel(currentPr())}
        >
          <ui.Icon
            name={
              currentPr().state === "MERGED"
                ? deps.icons.prMerged
                : currentPr().state === "CLOSED"
                  ? deps.icons.prClosed
                  : deps.icons.pr
            }
            size="small"
          />
        </span>
        <h2 class="wpr-title">
          <ui.Tooltip value={ctx.t("pr.openOnGitHub")}>
            <a
              href={currentPr().url}
              onClick={(event) => {
                event.preventDefault()
                ctx.system.openExternal(currentPr().url)
              }}
            >
              {currentPr().title}
            </a>
          </ui.Tooltip>
          <span class="wpr-copy-btn wpr-title-copy" data-copied={copiedPath() === "pr-link" ? "" : undefined}>
            <ui.Tooltip value={ctx.t(copiedPath() === "pr-link" ? "pr.copiedLink" : "pr.copyLink")}>
              <ui.IconButton
                icon={copiedPath() === "pr-link" ? "check" : "copy"}
                size="small"
                variant="ghost-muted"
                label={ctx.t("pr.copyLink")}
                onClick={() => void copyPathValue("pr-link", currentPr().url)}
              />
            </ui.Tooltip>
          </span>
        </h2>
        <div class="wpr-title-tools">
          <span class="wpr-title-num" title={`${currentPr().repo} #${currentPr().number}`}>
            <span class="wpr-title-repo">{currentPr().repo.split("/").pop()}</span>
            <span>#{currentPr().number}</span>
          </span>
          <Show when={stateAction(currentPr())}>
            {(action) => (
              <ui.Tooltip value={ctx.t(action() === "close" ? "pr.close" : "pr.reopen")}>
                <ui.IconButton
                  icon={action() === "close" ? deps.icons.prClosed : deps.icons.pr}
                  size="small"
                  variant="ghost-muted"
                  busy={changingState()}
                  label={ctx.t(action() === "close" ? "pr.close" : "pr.reopen")}
                  onClick={() => (action() === "close" ? closePr(currentPr()) : void reopenPr(currentPr()))}
                />
              </ui.Tooltip>
            )}
          </Show>
          <ui.Tooltip value={ctx.t("prs.refresh")}>
            <ui.IconButton
              icon="refresh"
              size="small"
              variant="ghost-muted"
              busy={loading()}
              label={ctx.t("prs.refresh")}
              onClick={() => void load()}
            />
          </ui.Tooltip>
        </div>
      </div>
    )
  }
  return TitleRow
}
