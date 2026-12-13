import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, createRoot, createSignal, For, getOwner, onCleanup, Show, untrack } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import { decorateMarkdown, type HunkLine, suggestionsOf, withTimeTags } from "../../github-markdown"
import { highlightLines, languageOf } from "../../highlight"
import { taskMarks } from "../../task-list"
import {
  botPreview,
  collapseClosedDetails,
  FOLD_MIN_HIDDEN_CHARS,
  isLongBotComment,
  openAllDetails,
  stripHtmlComments,
  textLineCount,
  visibleText,
} from "../bot-comments"
import { parseHunkTail } from "../thread-text"
import type { Details } from "../types"

export type MarkdownDeps = {
  ctx: Context
  expandedBots: Partial<Record<string, boolean>>
  now: Accessor<number>
  pr: () => Details | undefined
  setExpandedBots: SetStoreFunction<Partial<Record<string, boolean>>>
  ui: Ui
}

export function createMarkdown(deps: MarkdownDeps) {
  const { ctx, expandedBots, now, pr, setExpandedBots, ui } = deps

  const Hunk = (hunkProps: { path: string; diffHunk: string }) => {
    const parsed = createMemo(() => parseHunkTail(hunkProps.diffHunk))
    const html = createMemo(() =>
      highlightLines(
        parsed().map((line) => line.text),
        languageOf(hunkProps.path),
      ),
    )
    return (
      <Show when={parsed().length > 0}>
        <div class="wpr-hunk">
          <For each={parsed()}>
            {(line, index) => (
              <div class="wpr-hunk-line" data-kind={line.kind}>
                <span class="wpr-hunk-num">{line.num ?? ""}</span>
                <span class="wpr-hunk-sign" aria-hidden="true">
                  {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                </span>
                <span class="wpr-hunk-code" innerHTML={html()[index()] || " "} />
              </div>
            )}
          </For>
        </div>
      </Show>
    )
  }

  type SuggestionContext = {
    path: string
    /** The lines the suggestion replaces; absent when the diff hunk doesn't show them. */
    target?: { start: number; lines: string[] }
    /** Commits the suggestion on GitHub; absent when that can't be done safely. */
    commit?: (replacement: string[]) => Promise<void>
  }

  // A suggestion block drawn as the change it makes, like GitHub's "Suggested change": the lines it replaces, then
  // its own.
  const SuggestionDiff = (diffProps: { lines: string[]; context: SuggestionContext }) => {
    const rows = createMemo<HunkLine[]>(() => {
      const target = diffProps.context.target
      return [
        ...(target
          ? target.lines.map((text, index) => ({ kind: "del" as const, num: target.start + index, text }))
          : []),
        ...diffProps.lines.map((text, index) => ({
          kind: "add" as const,
          ...(target ? { num: target.start + index } : {}),
          text,
        })),
      ]
    })
    const html = createMemo(() =>
      highlightLines(
        rows().map((line) => line.text),
        languageOf(diffProps.context.path),
      ),
    )
    const [committing, setCommitting] = createSignal(false)
    return (
      <div class="wpr-suggestion" data-no-refs>
        <div class="wpr-suggestion-head">
          <span>{ctx.t("pr.suggestedChange")}</span>
          <Show when={diffProps.context.commit}>
            {(commit) => (
              <ui.Button
                size="small"
                variant="ghost"
                icon="check"
                disabled={committing()}
                onClick={() => {
                  setCommitting(true)
                  void commit()(diffProps.lines).finally(() => setCommitting(false))
                }}
              >
                {committing() ? ctx.t("pr.committingSuggestion") : ctx.t("pr.commitSuggestion")}
              </ui.Button>
            )}
          </Show>
        </div>
        <Show
          when={rows().length > 0}
          fallback={<p class="wpr-muted wpr-suggestion-empty">{ctx.t("pr.suggestionDeletes")}</p>}
        >
          <div class="wpr-hunk">
            <For each={rows()}>
              {(line, index) => (
                <div class="wpr-hunk-line" data-kind={line.kind}>
                  <span class="wpr-hunk-num">{line.num ?? ""}</span>
                  <span class="wpr-hunk-sign" aria-hidden="true">
                    {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                  </span>
                  <span class="wpr-hunk-code" innerHTML={html()[index()] || " "} />
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    )
  }

  // The host's Markdown with GitHub's touches: alerts, linked references, relative times, linked images that follow
  // their link, suggestion blocks as diffs (given `suggestion`), and checklist boxes that save (given `onTask`).
  const RichMarkdown = (mdProps: {
    text: string
    /** The full Markdown `text` was made from; checklist boxes are editable only when it's given. */
    source?: string
    /** Checks or clears a checklist item by its order in `source`. */
    onTask?: (index: number, checked: boolean) => Promise<boolean>
    suggestion?: SuggestionContext
  }) => {
    // The host renders checklist boxes disabled. They're enabled only when the boxes shown match the task items one
    // to one, so a box's position picks the right line to edit.
    let wrap: HTMLDivElement | undefined
    const [taskBusy, setTaskBusy] = createSignal(false)
    const taskCount = createMemo(() =>
      mdProps.onTask && mdProps.source !== undefined ? taskMarks(mdProps.source).length : 0,
    )
    const boxes = () => [...(wrap?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? [])]
    const syncBoxes = () => {
      const list = boxes()
      const editable = list.length > 0 && list.length === taskCount()
      for (const box of list) {
        box.disabled = !editable || taskBusy()
        box.toggleAttribute("data-task", editable)
      }
    }
    createEffect(syncBoxes)
    const onTaskChange = async (event: Event) => {
      const box = event.target
      if (!(box instanceof HTMLInputElement) || !box.hasAttribute("data-task") || !mdProps.onTask) return
      const index = boxes().indexOf(box)
      if (index < 0) return
      setTaskBusy(true)
      const ok = await mdProps.onTask(index, box.checked)
      if (!ok) box.checked = !box.checked
      setTaskBusy(false)
    }

    // Suggestion blocks render as the host's code blocks; each is swapped for a diff in the same place, so one inside
    // a closed <details> stays hidden with it. A block the host re-renders is replaced, and its diff goes with it.
    const owner = getOwner()
    const diffs = new Map<HTMLElement, () => void>()
    const syncSuggestions = () =>
      untrack(() => {
        for (const [block, dispose] of diffs) {
          if (block.isConnected && mdProps.suggestion) continue
          dispose()
          diffs.delete(block)
        }
        const context = mdProps.suggestion
        if (!context || !wrap) return
        const codes = [...wrap.querySelectorAll<HTMLElement>("code.language-suggestion")]
        const parsed = suggestionsOf(mdProps.source ?? mdProps.text)
        codes.forEach((code, index) => {
          const block = code.closest<HTMLElement>('[data-component="markdown-code"]') ?? code.closest("pre") ?? code
          if (diffs.has(block)) return
          const lines = parsed.length === codes.length ? parsed[index] : code.textContent.replace(/\n$/, "").split("\n")
          const slot = document.createElement("div")
          block.before(slot)
          block.style.display = "none"
          const dispose = createRoot((disposeRoot) => {
            const view = <SuggestionDiff lines={lines} context={mdProps.suggestion ?? context} />
            if (view instanceof Node) slot.append(view)
            return disposeRoot
          }, owner)
          diffs.set(block, () => {
            dispose()
            slot.remove()
            block.style.display = ""
          })
        })
      })
    createEffect(() => {
      void mdProps.suggestion
      syncSuggestions()
    })
    onCleanup(() => {
      for (const dispose of diffs.values()) dispose()
      diffs.clear()
    })

    let decorated: ReturnType<typeof decorateMarkdown> | undefined
    onCleanup(() => decorated?.dispose())
    createEffect(() => {
      void now()
      decorated?.tick()
    })

    return (
      <div
        class="wpr-md-wrap"
        ref={(el) => {
          wrap = el
          decorated = decorateMarkdown(el, {
            repo: () => pr()?.repo,
            open: (url) => ctx.system.openExternal(url),
            afterRender: () => {
              syncBoxes()
              syncSuggestions()
            },
          })
        }}
        onChange={(event) => void onTaskChange(event)}
      >
        <ui.Markdown text={withTimeTags(mdProps.text)} class="wpr-markdown" />
      </div>
    )
  }

  // Long bot comments fold to their first line plus any alert blocks, so a warning at the bottom of a report still
  // shows. Outside review threads, a warning found only by keywords is never folded, since its lines can't be picked
  // out; in a thread every comment is about a problem, so words like "fails" mark nothing special. Whether to fold
  // depends only on text outside closed <details>: a bot that already collapsed its report needs no second toggle.
  // Expanding opens every <details>, so one click shows the whole comment. The folded preview's checklist stays
  // read-only.
  const CommentBody = (bodyProps: {
    id: string
    body: string
    isBot: boolean
    onExpand?: () => void
    onTask?: (index: number, checked: boolean) => Promise<boolean>
    suggestion?: SuggestionContext
  }) => {
    const preview = () => botPreview(bodyProps.body)
    const shown = () => collapseClosedDetails(stripHtmlComments(bodyProps.body))
    const expandedBody = () => openAllDetails(bodyProps.body)
    const clampable = () =>
      bodyProps.isBot &&
      isLongBotComment(shown()) &&
      visibleText(shown()).length - visibleText(preview()).length >= FOLD_MIN_HIDDEN_CHARS
    const clamped = () => clampable() && !expandedBots[bodyProps.id]
    const hiddenLines = () => Math.max(0, textLineCount(expandedBody()) - textLineCount(preview()))
    const moreLabel = () => (hiddenLines() > 0 ? ctx.plural("pr.showMoreLines", hiddenLines()) : ctx.t("pr.showMore"))
    return (
      <>
        <RichMarkdown
          text={clamped() ? preview() : clampable() ? expandedBody() : bodyProps.body}
          source={clamped() ? undefined : bodyProps.body}
          onTask={bodyProps.onTask}
          suggestion={clamped() ? undefined : bodyProps.suggestion}
        />
        <Show when={clampable()}>
          <button
            type="button"
            class="wpr-more-link"
            onClick={() => {
              if (!expandedBots[bodyProps.id]) bodyProps.onExpand?.()
              setExpandedBots(bodyProps.id, !expandedBots[bodyProps.id])
            }}
          >
            {expandedBots[bodyProps.id] ? ctx.t("pr.showLess") : moreLabel()}
          </button>
        </Show>
      </>
    )
  }
  return { CommentBody, Hunk, RichMarkdown }
}
