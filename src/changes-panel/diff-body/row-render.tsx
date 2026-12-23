import type { GapState } from "../rows"
import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createSignal, Show } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { Block } from "../../diff/blocks"
import type { MovedInfo } from "../../diff/moved"
import type { DiffLine } from "../../diff/parse"
import { buildNewFilePatch, buildPartialPatch } from "../../diff/partial-patch"
import { prCommentPosition } from "../../diff/pr-comment-position"
import { isMacPlatform, KeyHint, submitKeys } from "../../key-hint"
import type { FileDiff } from "../../rpc/git-types"
import type { ChangesPanelDeps } from "../deps"
import type { DiffBodyProps } from "../diff-body-props"
import { basename } from "../file-tree"
import { EXPAND_STEP } from "../layout"
import type { HunkMeta, RenderRow } from "../rows"

export type RowRenderDeps = {
  blendedHtmlOf: (delIndex: number, addIndex: number) => string
  ctx: Context
  deps: ChangesPanelDeps
  diff: Accessor<FileDiff | undefined>
  htmlOf: (index: number) => string
  /** Whether the diff on screen is of what's compared now. */
  isCurrent: () => boolean
  jumpToLine: (targetIndex: number) => void
  lines: Accessor<DiffLine[]>
  moved: Accessor<Map<number, MovedInfo>>
  open: GapState["open"]
  partialCaps: Accessor<{ stage?: "stage" | "unstage"; discard: boolean; newFile?: boolean }>
  props: DiffBodyProps
  setOpen: SetStoreFunction<GapState["open"]>
  srLabelOf: (kind: DiffLine["kind"] | "blended" | undefined, moved: boolean) => string | undefined
  srLabels: { add: string; del: string; blended: string; moved: string }
  ui: Ui
}

export function createRowRender(input: RowRenderDeps) {
  const {
    blendedHtmlOf,
    ctx,
    deps,
    diff,
    htmlOf,
    isCurrent,
    jumpToLine,
    lines,
    moved,
    open,
    partialCaps,
    props,
    setOpen,
    srLabelOf,
    srLabels,
    ui,
  } = input

  const [hoveredHunk, setHoveredHunk] = createSignal(-1)
  const commentDraft = () => props.draft.text
  // Whom the open composer writes to: the session's agent, or GitHub as a PR review comment.
  const composeFor = () => props.draft.to
  const posting = () => props.posting()
  const [polishingComment, setPolishingComment] = createSignal(false)

  const onLinesPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return
    const num = event.target.closest(".wcp-num")
    if (!num) return
    const row = num.closest<HTMLElement>("[data-idx]")
    if (!row) return
    const idx = Number(row.dataset.idx)
    if (Number.isNaN(idx)) return
    const fromIdx = row.dataset.idxFrom !== undefined ? Number(row.dataset.idxFrom) : undefined
    event.preventDefault()
    props.onStartSelect(
      idx,
      lines(),
      event.shiftKey,
      fromIdx !== undefined && !Number.isNaN(fromIdx) ? fromIdx : undefined,
    )
  }

  const onLinesPointerMove = (event: PointerEvent) => {
    if (!(event.target instanceof Element)) return
    const hunkEl = event.target.closest<HTMLElement>("[data-hunk]")
    const nextHunk = hunkEl ? Number(hunkEl.dataset.hunk) : -1
    setHoveredHunk(Number.isNaN(nextHunk) ? -1 : nextHunk)
    if ((event.buttons & 1) === 0) return
    const row = event.target.closest<HTMLElement>("[data-idx]")
    if (!row) return
    const idx = Number(row.dataset.idx)
    if (!Number.isNaN(idx)) props.onExtendSelect(idx, lines())
  }

  const runHunkAction = (
    indices: ReadonlySet<number>,
    target: "stage" | "unstage" | "discard",
    rangeLabel?: string,
  ) => {
    const direction = target === "stage" ? "forward" : "reverse"
    const shown = diff()?.patch
    if (shown === undefined) return
    // Unstaging every line of a new file would leave it staged but empty; a patch that creates the file reverses to
    // removing it from the index instead, and its undo adds it back as it was.
    const wholeNewFile =
      target === "unstage" &&
      partialCaps().newFile &&
      lines().every((line, index) => line.kind === "context" || indices.has(index))
    const patch = wholeNewFile
      ? buildNewFilePatch(props.file.path, lines(), /^new file mode (\d+)$/m.exec(shown)?.[1])
      : buildPartialPatch(props.file.path, lines(), indices, direction)
    if (!patch) return
    const file = basename(props.file.path)
    if (target === "discard") {
      const title = rangeLabel
        ? ctx.t("changes.discardLinesTitle", { range: rangeLabel, file })
        : ctx.t("changes.discardHunkTitle", { file })
      props.onApplyPatch(patch, "discard", shown, title)
      return
    }
    const title = rangeLabel
      ? ctx.t(target === "stage" ? "changes.stagedLines" : "changes.unstagedLines", { range: rangeLabel })
      : ctx.t(target === "stage" ? "changes.stagedHunk" : "changes.unstagedHunk")
    props.onApplyPatch(patch, target, shown, title, target === "stage" ? "unstage" : "stage")
  }

  const stageIconSvg = (unstage: boolean) =>
    unstage ? (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
    ) : (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
    )

  const discardIconSvg = () => (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5.5 3.5L2.5 6.5L5.5 9.5M3 6.5h6.25a3.25 3.25 0 1 1 0 6.5H7"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  )

  const renderHunkActions = (hunk: HunkMeta) => {
    const caps = partialCaps()
    if (!caps.stage && !caps.discard) return null
    const indices = () => {
      const set = new Set<number>()
      for (let i = hunk.from; i < hunk.to; i++) set.add(i)
      return set
    }
    return (
      <div
        class="wcp-hunk-actions"
        data-visible={hoveredHunk() === hunk.id ? "" : undefined}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <Show when={caps.stage}>
          {(target) => (
            <ui.Tooltip value={ctx.t(target() === "stage" ? "changes.stageHunk" : "changes.unstageHunk")}>
              <button
                type="button"
                class="wcp-hunk-btn wcp-hunk-stage"
                aria-label={ctx.t(target() === "stage" ? "changes.stageHunk" : "changes.unstageHunk")}
                disabled={props.busy()}
                onClick={() => runHunkAction(indices(), target())}
              >
                {stageIconSvg(target() === "unstage")}
              </button>
            </ui.Tooltip>
          )}
        </Show>
        <Show when={caps.discard}>
          <ui.Tooltip value={ctx.t("changes.discardHunk")}>
            <button
              type="button"
              class="wcp-hunk-btn wcp-hunk-discard"
              aria-label={ctx.t("changes.discardHunk")}
              disabled={props.busy()}
              onClick={() => runHunkAction(indices(), "discard")}
            >
              {discardIconSvg()}
            </button>
          </ui.Tooltip>
        </Show>
      </div>
    )
  }

  const renderSelBar = () => {
    const sel = props.selection()
    if (!sel) return null
    const all = lines()
    const from = Math.min(sel.anchor, sel.focus)
    const to = Math.max(sel.anchor, sel.focus)
    const picked = all.slice(from, to + 1)
    const numOf = (line: DiffLine | undefined) => (line ? (line.kind === "del" ? line.old : line.new) : undefined)
    const isBlendedSingle = picked.length === 2 && picked[0].kind === "del" && picked[1].kind === "add"
    const start = isBlendedSingle ? picked[1].new : numOf(picked[0])
    const end = numOf(picked[picked.length - 1])
    const rangeLabel =
      start !== undefined && end !== undefined
        ? start === end
          ? `L${start}`
          : `L${start}–${end}`
        : `${picked.length}L`
    const caps = partialCaps()
    const changedIndices = new Set<number>()
    for (let i = from; i <= to; i++) {
      if (all[i] && all[i].kind !== "context") changedIndices.add(i)
    }
    const canPartial = changedIndices.size > 0 && (!!caps.stage || caps.discard)
    // Worked out from this diff alone (no GitHub request): undefined when GitHub wouldn't take these lines.
    // The PR's newest commit can be known before its diff is on screen, and these line numbers are the older diff's.
    const prPosition = () => {
      const state = props.prComment()
      return state && !state.reason && isCurrent() ? prCommentPosition(all, from, to) : undefined
    }
    // Stays a GitHub composer even if the PR stops matching meanwhile; posting is then disabled rather than the text
    // going to the agent instead.
    const toPr = () => composeFor() === "pr"
    const submitComment = () => {
      const text = commentDraft().trim()
      if (!text || polishingComment()) return
      if (!toPr()) return props.onComment(text)
      const position = prPosition()
      if (position && !posting()) void props.onPrComment(text, position)
    }
    const openComposer = (target: "agent" | "pr") => {
      props.commentFocus.want()
      props.setDraft({ to: target })
      props.setCommentOpen(true)
    }
    return (
      <div
        class="wcp-sel-bar-row"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <Show
          when={props.commentOpen()}
          fallback={
            <div class="wcp-sel-pill">
              <ui.Tooltip value={ctx.t("changes.commentHint")}>
                <button
                  type="button"
                  class="wcp-sel-btn wcp-sel-primary"
                  disabled={!props.canChat()}
                  onClick={() => openComposer("agent")}
                >
                  {ctx.t("changes.comment")}
                </button>
              </ui.Tooltip>
              <Show when={props.prComment()}>
                {(pr) => (
                  <ui.Tooltip
                    value={
                      pr().reason ??
                      (prPosition()
                        ? ctx.t("changes.prCommentHint", { number: pr().number })
                        : ctx.t("changes.prCommentOutside"))
                    }
                  >
                    {/* A disabled button gets no pointer events, so the wrapper keeps the tooltip explaining why. */}
                    <span class="wcp-sel-btn-wrap">
                      <button
                        type="button"
                        class="wcp-sel-btn wcp-sel-pr"
                        disabled={!prPosition()}
                        onClick={() => openComposer("pr")}
                      >
                        <ui.Icon name={deps.icons.pr} size="small" />
                        {ctx.t("changes.prComment", { number: pr().number })}
                      </button>
                    </span>
                  </ui.Tooltip>
                )}
              </Show>
              <button type="button" class="wcp-sel-btn" disabled={!props.canChat()} onClick={props.onExplain}>
                {ctx.t("changes.explain")}
              </button>
              <button type="button" class="wcp-sel-btn" disabled={!props.canChat()} onClick={props.onAttach}>
                {ctx.t("changes.attach")}
              </button>
              <button type="button" class="wcp-sel-btn" onClick={props.onCopy}>
                {ctx.t("changes.copy")}
              </button>
              <Show when={canPartial}>
                <span class="wcp-sel-sep" />
                <Show when={caps.stage}>
                  {(target) => (
                    <ui.Tooltip value={ctx.t(target() === "stage" ? "changes.stageLines" : "changes.unstageLines")}>
                      <button
                        type="button"
                        class="wcp-sel-btn wcp-sel-icon wcp-hunk-stage"
                        aria-label={ctx.t(target() === "stage" ? "changes.stageLines" : "changes.unstageLines")}
                        disabled={props.busy()}
                        onClick={() => runHunkAction(changedIndices, target(), rangeLabel)}
                      >
                        {stageIconSvg(target() === "unstage")}
                      </button>
                    </ui.Tooltip>
                  )}
                </Show>
                <Show when={caps.discard}>
                  <ui.Tooltip value={ctx.t("changes.discardLines")}>
                    <button
                      type="button"
                      class="wcp-sel-btn wcp-sel-icon wcp-hunk-discard"
                      aria-label={ctx.t("changes.discardLines")}
                      disabled={props.busy()}
                      onClick={() => runHunkAction(changedIndices, "discard", rangeLabel)}
                    >
                      {discardIconSvg()}
                    </button>
                  </ui.Tooltip>
                </Show>
              </Show>
            </div>
          }
        >
          <div class="wcp-inline-comment" data-target={toPr() ? "pr" : "agent"}>
            <Show when={toPr()}>
              <div class="wcp-inline-head">
                <ui.Icon name={deps.icons.pr} size="small" />
                <span class="wcp-inline-head-title">
                  {ctx.t("changes.prCommentTitle", { number: props.prComment()?.number ?? "" })}
                </span>
                <span class="wcp-inline-head-note">{ctx.t("changes.prVisible")}</span>
              </div>
            </Show>
            <deps.PolishField
              enabled={toPr()}
              value={commentDraft()}
              target={props.file.path}
              disabled={posting()}
              onBusyChange={setPolishingComment}
            >
              <textarea
                ref={props.commentFocus.ref}
                class="wcp-inline-input"
                rows={2}
                value={commentDraft()}
                disabled={posting()}
                placeholder={toPr() ? ctx.t("changes.prCommentPlaceholder") : ctx.t("changes.commentPlaceholder")}
                onInput={(event) => props.setDraft({ text: event.currentTarget.value })}
                onKeyDown={(event) => {
                  if (event.isComposing) return
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault()
                    submitComment()
                  } else if (event.key === "Escape") {
                    event.preventDefault()
                    event.stopPropagation()
                    props.setCommentOpen(false)
                  }
                }}
              />
            </deps.PolishField>
            <div class="wcp-inline-actions">
              <span class="wcp-spacer" />
              <button type="button" class="wcp-sel-btn" onClick={() => props.setCommentOpen(false)}>
                {ctx.t("changes.cancel")}
              </button>
              <button
                type="button"
                class="wcp-sel-btn wcp-sel-primary"
                disabled={
                  polishingComment() ||
                  !commentDraft().trim() ||
                  (toPr() ? !prPosition() || posting() : !props.canChat())
                }
                aria-busy={toPr() && posting()}
                onClick={submitComment}
              >
                {toPr() ? ctx.t("changes.prPost") : ctx.t("changes.send")}
                <KeyHint keys={submitKeys(isMacPlatform(ctx.desktop?.os))} mac={isMacPlatform(ctx.desktop?.os)} />
              </button>
            </div>
          </div>
        </Show>
      </div>
    )
  }

  const growGap = (block: Extract<Block, { kind: "gap" }>, side: "top" | "bottom") => {
    const state = open[block.id]
    if (state === "all") return
    const current = state ?? { top: 0, bottom: 0 }
    const hidden = block.to - block.from - current.top - current.bottom
    const add = Math.min(EXPAND_STEP, hidden)
    setOpen(
      block.id,
      side === "top" ? { ...current, top: current.top + add } : { ...current, bottom: current.bottom + add },
    )
  }

  const renderMovePill = (index: number) => {
    const info = moved().get(index)
    if (!info || !info.isFirst) return null
    return (
      <button
        type="button"
        class="wcp-move-pill"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          jumpToLine(info.targetIndex)
        }}
      >
        {ctx.t(info.role === "from" ? "changes.movedTo" : "changes.movedFrom", { line: info.targetLine })}
      </button>
    )
  }

  const renderLineEnd = (index?: number, hunk?: HunkMeta) => {
    const pill = index === undefined ? null : renderMovePill(index)
    const actions = hunk ? renderHunkActions(hunk) : null
    if (!pill && !actions) return null
    return (
      <span class="wcp-line-anchor">
        <span class="wcp-line-end">
          {pill}
          {actions}
        </span>
      </span>
    )
  }

  const renderRow = (row: RenderRow) => {
    if (row.kind === "selbar") return renderSelBar()
    if (row.kind === "skip") {
      return (
        <div class="wcp-skip">
          <span class="wcp-skip-text">{ctx.t("changes.skipped", { count: row.count })}</span>
        </div>
      )
    }
    if (row.kind === "gap") {
      return (
        <div class="wcp-gap" data-gap={row.first} data-gap-end={row.first + row.hidden}>
          <span class="wcp-gap-arrows">
            <button type="button" aria-label={ctx.t("changes.expandDown")} onClick={() => growGap(row.block, "top")}>
              <ui.Icon name="chevron-down" size="small" />
            </button>
            <button type="button" aria-label={ctx.t("changes.expandUp")} onClick={() => growGap(row.block, "bottom")}>
              <ui.Icon name="chevron-down" size="small" class="wcp-flip" />
            </button>
          </span>
          <button type="button" class="wcp-gap-label" onClick={() => setOpen(row.block.id, "all")}>
            <span class="wcp-gap-text">
              {ctx.t("changes.unmodified", { count: row.hidden })}
              <Show when={row.block.scope}>{(scope) => <span class="wcp-gap-scope"> · {scope()}</span>}</Show>
            </span>
          </button>
        </div>
      )
    }
    if (row.kind === "blended") {
      const nextLine = lines()[row.addIndex]
      return (
        <div
          class="wcp-line"
          data-kind="blended"
          data-idx={row.addIndex}
          data-idx-from={row.delIndex}
          data-hunk={row.hunkId}
        >
          <span class="wcp-num">
            {nextLine.new}
            <span class="wcp-sr">{srLabels.blended}</span>
          </span>
          <span class="wcp-code" innerHTML={blendedHtmlOf(row.delIndex, row.addIndex) || " "} />
          {renderLineEnd(undefined, row.hunkFirst)}
        </div>
      )
    }
    if (row.kind === "line") {
      const line = lines()[row.index]
      const moveInfo = moved().get(row.index)
      return (
        <div
          class="wcp-line"
          data-kind={line.kind}
          data-moved={moveInfo?.role}
          data-idx={row.index}
          data-hunk={row.hunkId}
        >
          <span class="wcp-num">
            {line.kind === "del" ? line.old : line.new}
            <Show when={srLabelOf(line.kind, !!moveInfo)}>{(label) => <span class="wcp-sr">{label()}</span>}</Show>
          </span>
          <span class="wcp-code" innerHTML={htmlOf(row.index) || " "} />
          {renderLineEnd(row.index, row.hunkFirst)}
        </div>
      )
    }
    const cell = (side: "left" | "right", item?: { line: DiffLine; index: number }, hunkFirst?: HunkMeta) => {
      const moveInfo = item ? moved().get(item.index) : undefined
      return (
        <div
          class="wcp-line wcp-split-cell"
          data-side={side}
          data-kind={item?.line.kind ?? "empty"}
          data-moved={moveInfo?.role}
          data-idx={item ? item.index : undefined}
          data-hunk={row.hunkId}
        >
          <span class="wcp-num">
            {item ? (side === "left" ? item.line.old : item.line.new) : undefined}
            <Show when={item && srLabelOf(item.line.kind, !!moveInfo)}>
              {(label) => <span class="wcp-sr">{label()}</span>}
            </Show>
          </span>
          <span class="wcp-code" innerHTML={item ? htmlOf(item.index) || " " : " "} />
          {renderLineEnd(item?.index, hunkFirst)}
        </div>
      )
    }
    return (
      <>
        {cell("left", row.left)}
        {cell("right", row.right, row.hunkFirst)}
      </>
    )
  }
  return { onLinesPointerDown, onLinesPointerMove, renderRow, setHoveredHunk }
}
