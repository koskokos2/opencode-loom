import type { Context, Ui } from "@opencode/plugin/gui"
import { Show } from "solid-js"
import { KeyHint } from "../../key-hint"
import type { ChangedFile } from "../../rpc/git-types"
import type { ChangesPanelDeps } from "../deps"
import type { CommitPlace } from "../modes"
import type { PrRef } from "../pr-ref"
import type { createFileActions } from "./actions"
import type { createCommit } from "./commit"

export type CommitBoxDeps = {
  busy: ReturnType<typeof createCommit>["busy"]
  canCommit: ReturnType<typeof createCommit>["canCommit"]
  changes: { loaded: boolean; branch?: string; files: ChangedFile[]; total: number }
  commitDisabledReason: ReturnType<typeof createCommit>["commitDisabledReason"]
  commitMsg: ReturnType<typeof createCommit>["commitMsg"]
  committing: ReturnType<typeof createCommit>["committing"]
  ctx: Context
  deps: ChangesPanelDeps
  draftCommitMessage: ReturnType<typeof createCommit>["draftCommitMessage"]
  drafting: ReturnType<typeof createCommit>["drafting"]
  enterKeys: ReturnType<typeof createCommit>["enterKeys"]
  isMac: ReturnType<typeof createCommit>["isMac"]
  modEnter: ReturnType<typeof createCommit>["modEnter"]
  modShiftEnter: ReturnType<typeof createCommit>["modShiftEnter"]
  polishingCommit: ReturnType<typeof createCommit>["polishingCommit"]
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  setCommitInput: (element: HTMLTextAreaElement) => HTMLTextAreaElement
  setPolishingCommit: ReturnType<typeof createCommit>["setPolishingCommit"]
  shiftEnterKeys: ReturnType<typeof createCommit>["shiftEnterKeys"]
  stagedCount: ReturnType<typeof createCommit>["stagedCount"]
  submitCommit: ReturnType<typeof createCommit>["submitCommit"]
  toggle: ReturnType<typeof createFileActions>["toggle"]
  ui: Ui
  unstagedFiles: ReturnType<typeof createCommit>["unstagedFiles"]
  updateCommitMsg: ReturnType<typeof createCommit>["updateCommitMsg"]
}

export function createCommitBox(input: CommitBoxDeps) {
  const {
    busy,
    canCommit,
    changes,
    commitDisabledReason,
    commitMsg,
    committing,
    ctx,
    deps,
    draftCommitMessage,
    drafting,
    enterKeys,
    isMac,
    modEnter,
    modShiftEnter,
    polishingCommit,
    props,
    setCommitInput,
    setPolishingCommit,
    shiftEnterKeys,
    stagedCount,
    submitCommit,
    toggle,
    ui,
    unstagedFiles,
    updateCommitMsg,
  } = input

  const CommitStatus = () => (
    <span class="wcp-commit-status" data-ready={stagedCount() > 0 ? "" : undefined}>
      {stagedCount() > 0 ? ctx.plural("changes.commit.staged", stagedCount()) : ctx.t("changes.commit.nothingStaged")}
    </span>
  )

  // One commit box, shown in the file list or, when that is hidden, docked under the diffs at full width.
  // Both states open with the same "arrow, Commit, status" row so the toggle stays put.
  const CommitBox = (boxProps: { place: CommitPlace }) => (
    <Show
      when={deps.prefs.commitOpen(boxProps.place)}
      fallback={
        <button
          type="button"
          class="wcp-commit-collapsed"
          aria-label={ctx.t("changes.commit.expand")}
          onClick={() => deps.prefs.setCommitOpen(boxProps.place, true)}
        >
          <span class="wcp-commit-title">
            <ui.Icon name="chevron-down" size="small" class="wcp-flip" />
            <span>{ctx.t("changes.commit.commit")}</span>
          </span>
          <CommitStatus />
        </button>
      }
    >
      <div class="wcp-commit">
        <div class="wcp-commit-head">
          <ui.Tooltip value={ctx.t("changes.commit.collapse")}>
            <button
              type="button"
              class="wcp-commit-title wcp-commit-toggle"
              aria-label={ctx.t("changes.commit.collapse")}
              onClick={() => deps.prefs.setCommitOpen(boxProps.place, false)}
            >
              <ui.Icon name="chevron-down" size="small" />
              <span>{ctx.t("changes.commit.commit")}</span>
            </button>
          </ui.Tooltip>
          <CommitStatus />
          <Show when={unstagedFiles().length > 0}>
            <button
              type="button"
              class="wcp-commit-link"
              disabled={busy() || !!committing()}
              onClick={() => toggle(unstagedFiles())}
            >
              {ctx.t("changes.commit.stageAll")}
            </button>
          </Show>
          <ui.Tooltip value={ctx.t("changes.commit.draftHint")}>
            <button
              type="button"
              class="wcp-commit-draft"
              disabled={drafting() || !!committing() || !!polishingCommit() || changes.files.length === 0}
              aria-busy={drafting()}
              onClick={() => void draftCommitMessage()}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M8 1.5L9.5 6.5L14.5 8L9.5 9.5L8 14.5L6.5 9.5L1.5 8L6.5 6.5L8 1.5Z"
                  stroke="currentColor"
                  stroke-width="1.35"
                  stroke-linejoin="round"
                />
              </svg>
              <span>{ctx.t(drafting() ? "changes.commit.drafting" : "changes.commit.draft")}</span>
            </button>
          </ui.Tooltip>
        </div>
        <deps.PolishField
          kind="commit"
          onBusyChange={(polishing) => setPolishingCommit(polishing ? boxProps.place : undefined)}
          target={props.directory}
          value={commitMsg()}
          disabled={!!committing() || drafting() || (!!polishingCommit() && polishingCommit() !== boxProps.place)}
        >
          <textarea
            ref={setCommitInput}
            class="wcp-commit-input"
            rows={3}
            value={commitMsg()}
            placeholder={ctx.t("changes.commit.placeholder")}
            disabled={!!committing()}
            onInput={(event) => updateCommitMsg(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault()
                void submitCommit(event.shiftKey)
              }
            }}
          />
        </deps.PolishField>
        <div class="wcp-commit-actions">
          <ui.Tooltip value={commitDisabledReason() ?? `${ctx.t("changes.commit.commit")} (${modEnter})`}>
            <span class="wcp-commit-btn-wrap">
              <button
                type="button"
                class="wcp-commit-btn wcp-commit-primary"
                disabled={!canCommit()}
                aria-busy={committing() === "commit"}
                onClick={() => void submitCommit(false)}
              >
                <span class="wcp-commit-label">
                  {ctx.t(committing() === "commit" ? "changes.commit.committing" : "changes.commit.commit")}
                </span>
                <KeyHint keys={enterKeys} mac={isMac} class="wcp-commit-hint" />
              </button>
            </span>
          </ui.Tooltip>
          <ui.Tooltip value={commitDisabledReason() ?? `${ctx.t("changes.commit.commitAndPush")} (${modShiftEnter})`}>
            <span class="wcp-commit-btn-wrap">
              <button
                type="button"
                class="wcp-commit-btn"
                disabled={!canCommit()}
                aria-busy={committing() === "push"}
                onClick={() => void submitCommit(true)}
              >
                <span class="wcp-commit-label">
                  {ctx.t(committing() === "push" ? "changes.commit.pushing" : "changes.commit.commitAndPush")}
                </span>
                <KeyHint keys={shiftEnterKeys} mac={isMac} class="wcp-commit-hint" />
              </button>
            </span>
          </ui.Tooltip>
        </div>
      </div>
    </Show>
  )
  return CommitBox
}
