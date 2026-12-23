import type { EarlierComments } from "./earlier-comments"
import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { Show } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { PrConversationComment } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import type { Details } from "../types"
import { clicked } from "./clicked"
import { type createFailure, lostReply } from "./failure"

export type CommentEditingDeps = {
  cacheOlder: (key: string) => void
  ctx: Context
  deletingId: Accessor<string | undefined>
  deps: PrPanelDeps
  earlier: EarlierComments
  editBody: Accessor<string>
  editing: Accessor<{ id: string; original: string } | undefined>
  failure: ReturnType<typeof createFailure>
  isOwn: (comment: { author: string }) => boolean
  load: (options?: { absorbThread?: string; auto?: "open" | "poll" }) => Promise<void>
  older: Accessor<PrConversationComment[]>
  polishingEdit: Accessor<boolean>
  prName: (currentPr: Details) => string
  savingEdit: Accessor<boolean>
  seenKey: () => string
  setDeletingId: Setter<string | undefined>
  setEarlier: SetStoreFunction<EarlierComments>
  setEditBody: Setter<string>
  setEditing: Setter<{ id: string; original: string } | undefined>
  setOlder: Setter<PrConversationComment[]>
  setOpenRead: SetStoreFunction<Partial<Record<string, boolean>>>
  setPolishingEdit: Setter<boolean>
  setSavingEdit: Setter<boolean>
  SubmitKeys: () => JSX.Element
  ui: Ui
}

export function createCommentEditing(input: CommentEditingDeps) {
  const {
    cacheOlder,
    ctx,
    deletingId,
    deps,
    earlier,
    editBody,
    editing,
    failure,
    isOwn,
    load,
    older,
    polishingEdit,
    prName,
    savingEdit,
    seenKey,
    setDeletingId,
    setEarlier,
    setEditBody,
    setEditing,
    setOlder,
    setOpenRead,
    setPolishingEdit,
    setSavingEdit,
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
  const patchLoaded = (id: string, body?: string) => {
    const replace = <T extends { id: string; body: string }>(list: readonly T[]) =>
      list.flatMap((comment) => (comment.id !== id ? [comment] : body === undefined ? [] : [{ ...comment, body }]))
    if (older().some((comment) => comment.id === id)) {
      setOlder(replace(older()))
      cacheOlder(seenKey())
    }
    for (const [threadId, loaded] of Object.entries(earlier)) {
      if (loaded?.comments.some((comment) => comment.id === id))
        setEarlier(threadId, "comments", replace(loaded.comments))
    }
  }
  const startEdit = async (comment: EditableComment) => {
    const open = editing()
    if (open && open.id !== comment.id && !savingEdit() && editBody().trimEnd() !== open.original.trimEnd()) {
      const discard = await ctx.dialogs.confirm({
        title: ctx.t("pr.discardEditTitle"),
        description: ctx.t("pr.discardEditDescription"),
        confirm: ctx.t("pr.discardEdit"),
        danger: true,
      })
      if (!discard || editing()?.id !== open.id) return
    }
    // Unfolded, so a folded comment stays open to show the result once editing ends.
    setOpenRead(comment.id, true)
    setEditing({ id: comment.id, original: comment.body })
    setEditBody(comment.body)
  }
  const saveEdit = async (shown: Details, shownComment: EditableComment) => {
    const currentPr = clicked(shown)
    const comment = clicked(shownComment)
    const rpc = deps.rpc()
    const edit = editing()
    // Leading spaces stay: they can start indented code.
    const body = editBody().trimEnd()
    if (!rpc || edit?.id !== comment.id || !body.trim() || savingEdit() || polishingEdit()) return
    if (body === edit.original.trimEnd()) {
      setEditing(undefined)
      return
    }
    setSavingEdit(true)
    const fail = failure(ctx.t("pr.actionFailed"), currentPr, {
      action: `replace the text of my comment ${comment.url} in ${prName(currentPr)} with the new text below`,
      source: "Loom's pull request panel: Edit comment",
      command: `gh api graphql (comment update mutation, id ${comment.id})`,
      details: [
        { label: "Comment before", text: edit.original },
        { label: "New text", text: body },
      ],
    })
    try {
      const result = await rpc.githubEditComment({ id: comment.id, body, expected: edit.original })
      if (!result.ok) {
        fail(result.output, load)
        return
      }
      if (editing()?.id === comment.id) setEditing(undefined)
      patchLoaded(comment.id, body)
      await load()
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      setSavingEdit(false)
    }
  }
  const removeComment = async (shown: Details, shownComment: EditableComment) => {
    const currentPr = clicked(shown)
    const comment = clicked(shownComment)
    const rpc = deps.rpc()
    if (!rpc || deletingId()) return
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("pr.deleteCommentTitle"),
      description: ctx.t("pr.deleteCommentDescription"),
      confirm: ctx.t("pr.deleteComment"),
      danger: true,
    })
    if (!ok || deletingId()) return
    setDeletingId(comment.id)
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
      if (editing()?.id === comment.id) setEditing(undefined)
      patchLoaded(comment.id)
      await load()
    } catch (cause) {
      fail(lostReply(cause), load)
    } finally {
      setDeletingId(undefined)
    }
  }
  const CommentTools = (props: { pr: Details; comment: EditableComment }) => (
    <Show
      when={editing()?.id !== props.comment.id && (canEditComment(props.comment) || canDeleteComment(props.comment))}
    >
      <span class="wpr-comment-tools">
        <Show when={canEditComment(props.comment)}>
          <ui.Tooltip value={ctx.t("pr.editComment")}>
            <ui.IconButton
              icon="pencil-line"
              size="small"
              variant="ghost-muted"
              label={ctx.t("pr.editComment")}
              onClick={() => void startEdit(props.comment)}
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
              disabled={deletingId() === props.comment.id}
              onClick={() => void removeComment(props.pr, props.comment)}
            />
          </ui.Tooltip>
        </Show>
      </span>
    </Show>
  )
  const CommentEditor = (props: { pr: Details; comment: EditableComment }) => (
    <div class="wpr-reply-box wpr-edit-box">
      <deps.PolishField
        target={`edit:${props.comment.id}`}
        value={editBody()}
        disabled={savingEdit()}
        onBusyChange={setPolishingEdit}
      >
        <textarea
          ref={(el) =>
            queueMicrotask(() => {
              // Opens tall enough for the whole comment, up to the box's maximum height.
              el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
              el.focus()
              el.setSelectionRange(el.value.length, el.value.length)
            })
          }
          class="wpr-reply-input"
          value={editBody()}
          disabled={savingEdit()}
          onInput={(event) => setEditBody(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault()
              setEditing(undefined)
            } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault()
              void saveEdit(props.pr, props.comment)
            }
          }}
        />
      </deps.PolishField>
      <div class="wpr-reply-foot">
        <span class="wpr-spacer" />
        <button type="button" class="wpr-reply-ghost" disabled={savingEdit()} onClick={() => setEditing(undefined)}>
          {ctx.t("pr.cancel")}
        </button>
        <button
          type="button"
          class="wpr-reply-btn wpr-reply-primary"
          disabled={savingEdit() || polishingEdit() || !editBody().trim()}
          aria-busy={savingEdit()}
          onClick={() => void saveEdit(props.pr, props.comment)}
        >
          {ctx.t("pr.saveComment")}
          <SubmitKeys />
        </button>
      </div>
    </div>
  )
  return { CommentEditor, CommentTools }
}
