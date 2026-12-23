import type { EarlierComments } from "./earlier-comments"
import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createEffect, Show, untrack } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { PrConversationComment } from "../../rpc/github-types"
import { prCache } from "../cache"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import { clicked } from "./clicked"
import { type Drafts, dropDraft, isSending, markSending, sameText } from "./drafts"
import { type createFailure, lostReply } from "./failure"

export type CommentEditingDeps = {
  cacheOlder: (key: string) => void
  ctx: Context
  deps: PrPanelDeps
  drafts: Drafts
  earlier: EarlierComments
  failure: ReturnType<typeof createFailure>
  isOwn: (comment: { author: string }) => boolean
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  older: Accessor<PrConversationComment[]>
  polishingEdit: Accessor<boolean>
  prName: (currentPr: Details) => string
  seenKey: () => string
  setEarlier: SetStoreFunction<EarlierComments>
  setOlder: Setter<PrConversationComment[]>
  setOpenRead: SetStoreFunction<Partial<Record<string, boolean>>>
  setPolishingEdit: Setter<boolean>
  SubmitKeys: () => JSX.Element
  ui: Ui
}

export function createCommentEditing(input: CommentEditingDeps) {
  const {
    cacheOlder,
    ctx,
    deps,
    drafts,
    earlier,
    failure,
    isOwn,
    load,
    older,
    polishingEdit,
    prName,
    seenKey,
    setEarlier,
    setOlder,
    setOpenRead,
    setPolishingEdit,
    SubmitKeys,
    ui,
  } = input

  type EditableComment = {
    id: string
    author: string
    body: string
    url: string
    canEdit?: boolean
    canDelete?: boolean
  }
  // GitHub also lets maintainers edit and delete other people's comments; the panel offers it only on your own.
  const canEditComment = (comment: EditableComment) => !!comment.canEdit && isOwn(comment)
  const canDeleteComment = (comment: EditableComment) => !!comment.canDelete && isOwn(comment)
  // Polls refresh only the newest conversation page and each thread's latest replies, so a saved edit or deletion
  // is applied to older pages and earlier replies here.
  const patchLoaded = (key: string, id: string, body?: string) => {
    const replace = <T extends { id: string; body: string }>(list: readonly T[]) =>
      list.flatMap((comment) => (comment.id !== id ? [comment] : body === undefined ? [] : [{ ...comment, body }]))
    if (seenKey() !== key) {
      const cached = prCache.get(key)
      if (cached) cached.older = replace(cached.older)
      return
    }
    if (older().some((comment) => comment.id === id)) {
      setOlder(replace(older()))
      cacheOlder(seenKey())
    }
    for (const [threadId, loaded] of Object.entries(earlier)) {
      if (loaded?.comments.some((comment) => comment.id === id))
        setEarlier(threadId, "comments", replace(loaded.comments))
    }
  }
  const editBody = () => drafts.text("edit")
  const savingEdit = () => isSending(drafts.current("edit")?.key ?? "")
  // Someone changed the comment since this edit started, so saving it would undo their change.
  const outdated = (comment: EditableComment) => {
    const { original } = drafts.current("edit")?.draft ?? {}
    return original !== undefined && !sameText(comment.body, original) && !sameText(comment.body, editBody())
  }
  const startEdit = (comment: EditableComment) => {
    // Unfolded, so a folded comment stays open to show the result once editing ends.
    setOpenRead(comment.id, true)
    drafts.open("edit", comment.id, comment.body)
  }
  const restartEdit = (comment: EditableComment) => {
    dropDraft(drafts.keyOf("edit", comment.id))
    startEdit(comment)
  }
  const saveEdit = async (shown: Details, shownComment: EditableComment) => {
    const currentPr = clicked(shown)
    const comment = clicked(shownComment)
    const rpc = deps.rpc()
    const edit = drafts.current("edit")
    // Leading spaces stay: they can start indented code.
    const body = editBody().trimEnd()
    if (!rpc || edit?.id !== comment.id || !body.trim() || savingEdit() || polishingEdit() || outdated(comment)) return
    const { key } = edit
    const original = edit.draft.original ?? ""
    const place = seenKey()
    if (sameText(body, comment.body)) return dropDraft(key)
    markSending(key, true)
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `replace the text of my comment ${comment.url} in ${prName(currentPr)} with the new text below`,
      source: "Loom's pull request panel: Edit comment",
      command: `gh api graphql (comment update mutation, id ${comment.id})`,
      details: [
        { label: "Comment before", text: original },
        { label: "New text", text: body },
      ],
    })
    try {
      const result = await rpc.githubEditComment({ id: comment.id, body, expected: original })
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      dropDraft(key)
      patchLoaded(place, comment.id, body)
      await load()
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      markSending(key, false)
    }
  }
  const deletionKey = (comment: EditableComment) => `delete\n${comment.id}`
  const removeComment = async (shown: Details, shownComment: EditableComment) => {
    const currentPr = clicked(shown)
    const comment = clicked(shownComment)
    const rpc = deps.rpc()
    const deletion = deletionKey(comment)
    if (!rpc || isSending(deletion)) return
    const draft = drafts.keyOf("edit", comment.id)
    const place = seenKey()
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("pr.deleteCommentTitle"),
      description: ctx.t("pr.deleteCommentDescription"),
      confirm: ctx.t("pr.deleteComment"),
      danger: true,
    })
    if (!ok || isSending(deletion)) return
    markSending(deletion, true)
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `delete my comment ${comment.url} in ${prName(currentPr)}`,
      source: "Loom's pull request panel: Delete comment",
      command: `gh api graphql (comment delete mutation, id ${comment.id})`,
      details: [{ label: "Comment", text: comment.body }],
    })
    try {
      const result = await rpc.githubDeleteComment({ id: comment.id })
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      dropDraft(draft)
      patchLoaded(place, comment.id)
      await load()
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      markSending(deletion, false)
    }
  }
  const CommentTools = (props: { pr: Details; comment: EditableComment }) => (
    <Show
      when={
        drafts.current("edit")?.id !== props.comment.id &&
        (canEditComment(props.comment) || canDeleteComment(props.comment))
      }
    >
      <span class="wpr-comment-tools">
        <Show when={canEditComment(props.comment)}>
          <ui.Tooltip value={ctx.t("pr.editComment")}>
            <ui.IconButton
              icon="pencil-line"
              size="small"
              variant="ghost-muted"
              label={ctx.t("pr.editComment")}
              onClick={() => startEdit(props.comment)}
            />
          </ui.Tooltip>
        </Show>
        <Show when={canDeleteComment(props.comment)}>
          <ui.Tooltip value={ctx.t("pr.deleteComment")}>
            <ui.IconButton
              icon="trash"
              size="small"
              variant="ghost-muted"
              label={ctx.t("pr.deleteComment")}
              disabled={isSending(deletionKey(props.comment))}
              onClick={() => void removeComment(props.pr, props.comment)}
            />
          </ui.Tooltip>
        </Show>
      </span>
    </Show>
  )
  const CommentEditor = (props: { pr: Details; comment: EditableComment }) => {
    // Nothing is typed yet, so the box can follow the comment.
    createEffect(() => {
      const { text, original } = drafts.current("edit")?.draft ?? {}
      const { body } = props.comment
      if (text === undefined || original === undefined || text !== original || sameText(body, original)) return
      untrack(() => startEdit(props.comment))
    })
    return (
      <div class="wpr-reply-box wpr-edit-box">
        <deps.PolishField
          target={`edit:${props.comment.id}`}
          value={editBody()}
          disabled={savingEdit()}
          onBusyChange={setPolishingEdit}
        >
          <textarea
            ref={(el) => {
              const focus = drafts.takeFocus("edit")
              queueMicrotask(() => {
                // Opens tall enough for the whole comment, up to the box's maximum height.
                el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
                if (!focus) return
                el.focus()
                el.setSelectionRange(el.value.length, el.value.length)
              })
            }}
            class="wpr-reply-input"
            value={editBody()}
            disabled={savingEdit()}
            onInput={(event) => drafts.write("edit", event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                drafts.close("edit")
              } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault()
                void saveEdit(props.pr, props.comment)
              }
            }}
          />
        </deps.PolishField>
        <Show when={outdated(props.comment) && !savingEdit()}>
          <p class="wpr-review-note" role="status">
            {ctx.t("pr.editOutdated")}
          </p>
        </Show>
        <div class="wpr-reply-foot">
          <span class="wpr-spacer" />
          <Show when={outdated(props.comment) && !savingEdit()}>
            <button type="button" class="wpr-reply-ghost" onClick={() => restartEdit(props.comment)}>
              {ctx.t("pr.discardEdit")}
            </button>
          </Show>
          <button type="button" class="wpr-reply-ghost" disabled={savingEdit()} onClick={() => drafts.close("edit")}>
            {ctx.t("pr.cancel")}
          </button>
          <button
            type="button"
            class="wpr-reply-btn wpr-reply-primary"
            disabled={savingEdit() || polishingEdit() || !editBody().trim() || outdated(props.comment)}
            aria-busy={savingEdit()}
            onClick={() => void saveEdit(props.pr, props.comment)}
          >
            {ctx.t("pr.saveComment")}
            <SubmitKeys />
          </button>
        </div>
      </div>
    )
  }
  return { CommentEditor, CommentTools }
}
