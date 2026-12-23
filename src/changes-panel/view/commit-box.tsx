import type { Context, Ui } from "@opencode/plugin/gui"
import { createSignal, Show } from "solid-js"
import { KeyHint } from "../../key-hint"
import type { ChangedFile } from "../../rpc/git-types"
import { leaveOutNested } from "../bulk-stage"
import type { ChangesPanelDeps } from "../deps"
import type { CommitPlace } from "../modes"
import type { PrRef } from "../pr-ref"
import type { createFileActions } from "./actions"
import type { createCommit } from "./commit"
import { listedLabels } from "./listed-labels"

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
  setCommitInput: ReturnType<typeof createCommit>["setCommitInput"]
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

  const unlisted = () => Math.max(0, changes.total - changes.files.length)
  const labels = listedLabels(ctx, unlisted)

  // Each step waits for the one before, including its status refresh, and a failed step stops the rest. The panel
  // follows its session to another folder in place, so a move mid-run stops it rather than pushing that folder.
  const [shipping, setShipping] = createSignal(false)
  const ship = async () => {
    if (shipping()) return
    if (unlisted() > 0) {
      ctx.toast.show({
        variant: "error",
        title: ctx.t("changes.commit.ship"),
        description: ctx.t("changes.commit.shipUnlisted", {
          shown: changes.files.length.toLocaleString(),
          total: changes.total.toLocaleString(),
        }),
      })
      return
    }
    setShipping(true)
    const directory = props.directory
    const moved = () => props.directory !== directory
    try {
      if (deps.checkShipping) {
        if (!(await deps.checkShipping())) return
      } else if (
        deps.hasOverlap(directory) &&
        !(await ctx.dialogs.confirm({
          title: ctx.t("changes.commit.ship"),
          description: ctx.t("changes.commit.overlap"),
          confirm: ctx.t("git.continue"),
        }))
      )
        return
      if (moved()) return
      const unstaged = leaveOutNested(ctx, unstagedFiles())
      if (unstaged.length > 0 && !(await new Promise<boolean>((done) => toggle(unstaged, { done })))) return
      if (moved() || stagedCount() === 0) return
      const snapshot = await draftCommitMessage(true)
      if (!snapshot || moved()) return
      await submitCommit(true, snapshot, () => void ship())
    } finally {
      setShipping(false)
    }
  }

  const progress = () => deps.indexActivity?.label()
  const CommitStatus = () => (
    <Show
      when={progress()}
      fallback={
        <span class="wcp-commit-status" data-ready={stagedCount() > 0 ? "" : undefined}>
          {stagedCount() > 0
            ? ctx.plural("changes.commit.staged", stagedCount())
            : ctx.t("changes.commit.nothingStaged")}
        </span>
      }
    >
      <span role="status" class="wcp-index-progress">
        <span class="wts-spinner" aria-hidden="true" />
        {progress()}
      </span>
    </Show>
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
          <div class="wcp-commit-summary">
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
          </div>
          <Show when={unstagedFiles().length > 0 && !progress()}>
            <button
              type="button"
              class="wcp-commit-link"
              disabled={busy() || !!committing()}
              onClick={() => toggle(unstagedFiles(), { bulk: true })}
            >
              {labels.stageAll()}
            </button>
          </Show>
          <span class="wcp-commit-tools">
            <ui.Tooltip value={ctx.t("changes.commit.draftHint")}>
              <button
                type="button"
                class="wcp-commit-draft"
                disabled={
                  busy() ||
                  shipping() ||
                  drafting() ||
                  !!committing() ||
                  !!polishingCommit() ||
                  changes.files.length === 0
                }
                aria-busy={drafting() && !shipping()}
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
                <span>{ctx.t("changes.commit.draft")}</span>
              </button>
            </ui.Tooltip>
            <ui.Tooltip value={ctx.t("changes.commit.ship")}>
              <button
                type="button"
                class="wcp-commit-draft wcp-commit-ship"
                aria-label={ctx.t("changes.commit.ship")}
                disabled={
                  shipping() ||
                  busy() ||
                  drafting() ||
                  !!committing() ||
                  !!polishingCommit() ||
                  changes.files.length === 0
                }
                aria-busy={shipping()}
                onClick={() => void ship()}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 13a8 8 0 0 1 7 7a6 6 0 0 0 3 -5a9 9 0 0 0 6 -8a3 3 0 0 0 -3 -3a9 9 0 0 0 -8 6a6 6 0 0 0 -5 3" />
                  <path d="M7 14a6 6 0 0 0 -3 6a6 6 0 0 0 6 -3" />
                  <path d="M14 9a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />
                </svg>
              </button>
            </ui.Tooltip>
          </span>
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
            disabled={!!committing() || shipping()}
            onInput={(event) => updateCommitMsg(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.isComposing) return
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault()
                if (!shipping()) void submitCommit(event.shiftKey)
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
                disabled={!canCommit() || shipping()}
                aria-busy={committing() === "commit"}
                onClick={() => void submitCommit(false)}
              >
                <span class="wcp-commit-label">{ctx.t("changes.commit.commit")}</span>
                <KeyHint keys={enterKeys} mac={isMac} class="wcp-commit-hint" />
              </button>
            </span>
          </ui.Tooltip>
          <ui.Tooltip value={commitDisabledReason() ?? `${ctx.t("changes.commit.commitAndPush")} (${modShiftEnter})`}>
            <span class="wcp-commit-btn-wrap">
              <button
                type="button"
                class="wcp-commit-btn"
                disabled={!canCommit() || shipping()}
                aria-busy={committing() === "push" && !shipping()}
                onClick={() => void submitCommit(true)}
              >
                <span class="wcp-commit-label">{ctx.t("changes.commit.commitAndPush")}</span>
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
