import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { For, Show } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import { Avatar } from "../avatar"
import { warningKind } from "../bot-comments"
import type { PrPanelDeps } from "../deps"
import { relative } from "../format"
import type { Details } from "../types"
import type { createAskAgent } from "./ask-agent"
import type { createCommentEditing } from "./comment-editing"
import type { createConversationRead } from "./conversation-read"
import type { createLoading } from "./loading"
import type { createMarkdown } from "./markdown"
import type { createReview } from "./review"
import type { createSuggestions } from "./suggestions"

export type ConversationTabDeps = {
  activeTab: Accessor<"conversation" | "threads" | "checks" | "description">
  askConversation: ReturnType<typeof createAskAgent>["askConversation"]
  attachConversation: ReturnType<typeof createAskAgent>["attachConversation"]
  canAsk: ReturnType<typeof createAskAgent>["canAsk"]
  canAttach: ReturnType<typeof createAskAgent>["canAttach"]
  canEditComment: ReturnType<typeof createCommentEditing>["canEditComment"]
  closedOrMerged: ReturnType<typeof createLoading>["closedOrMerged"]
  CommentBody: ReturnType<typeof createMarkdown>["CommentBody"]
  CommentEditor: ReturnType<typeof createCommentEditing>["CommentEditor"]
  CommentTools: ReturnType<typeof createCommentEditing>["CommentTools"]
  composingConvo: Accessor<boolean>
  conversation: ReturnType<typeof createConversationRead>["conversation"]
  convoBody: Accessor<string>
  convoItems: Map<string, HTMLElement>
  ctx: Context
  deps: PrPanelDeps
  editing: Accessor<{ id: string; original: string } | undefined>
  firstLine: ReturnType<typeof createAskAgent>["firstLine"]
  flashId: Accessor<string | undefined>
  isOwn: ReturnType<typeof createConversationRead>["isOwn"]
  loadingOlder: Accessor<boolean>
  loadOlder: ReturnType<typeof createConversationRead>["loadOlder"]
  markAllRead: ReturnType<typeof createConversationRead>["markAllRead"]
  now: Accessor<number>
  olderCursors: ReturnType<typeof createConversationRead>["olderCursors"]
  openRead: Partial<Record<string, boolean>>
  polishingConvo: Accessor<boolean>
  postingConvo: Accessor<boolean>
  readState: ReturnType<typeof createConversationRead>["readState"]
  setComposingConvo: Setter<boolean>
  setConvoBody: Setter<string>
  setOpenRead: SetStoreFunction<Partial<Record<string, boolean>>>
  setPolishingConvo: Setter<boolean>
  setRead: ReturnType<typeof createConversationRead>["setRead"]
  startEdit: ReturnType<typeof createCommentEditing>["startEdit"]
  SubmitKeys: () => JSX.Element
  submitPrComment: ReturnType<typeof createReview>["submitPrComment"]
  toggleTask: ReturnType<typeof createSuggestions>["toggleTask"]
  ui: Ui
  unreadComments: ReturnType<typeof createConversationRead>["unreadComments"]
}

export function createConversationTab(input: ConversationTabDeps) {
  const {
    activeTab,
    askConversation,
    attachConversation,
    canAsk,
    canAttach,
    canEditComment,
    closedOrMerged,
    CommentBody,
    CommentEditor,
    CommentTools,
    composingConvo,
    conversation,
    convoBody,
    convoItems,
    ctx,
    deps,
    editing,
    firstLine,
    flashId,
    isOwn,
    loadingOlder,
    loadOlder,
    markAllRead,
    now,
    olderCursors,
    openRead,
    polishingConvo,
    postingConvo,
    readState,
    setComposingConvo,
    setConvoBody,
    setOpenRead,
    setPolishingConvo,
    setRead,
    startEdit,
    SubmitKeys,
    submitPrComment,
    toggleTask,
    ui,
    unreadComments,
  } = input

  const ConversationTab = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <Show when={activeTab() === "conversation"}>
        <section class="wpr-convo-section">
          <div class="wpr-tab-head">
            <Show when={unreadComments().length > 0}>
              <ui.Button size="small" variant="ghost" icon="check" onClick={markAllRead}>
                {ctx.t("pr.markAllRead")}
              </ui.Button>
            </Show>
            <Show when={!closedOrMerged()}>
              <ui.Button
                size="small"
                variant="ghost"
                icon="plus"
                disabled={postingConvo()}
                onClick={() => {
                  setComposingConvo((open) => !open)
                  setConvoBody("")
                }}
              >
                {ctx.t("pr.addComment")}
              </ui.Button>
            </Show>
          </div>
          <Show when={composingConvo()}>
            <div class="wpr-reply-box wpr-convo-compose">
              <deps.PolishField
                target={`${currentPr().repo}#${currentPr().number}`}
                value={convoBody()}
                onBusyChange={setPolishingConvo}
                disabled={postingConvo()}
              >
                <textarea
                  ref={(el) => queueMicrotask(() => el.focus())}
                  class="wpr-reply-input"
                  placeholder={ctx.t("pr.commentPlaceholder")}
                  value={convoBody()}
                  disabled={postingConvo()}
                  onInput={(event) => setConvoBody(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault()
                      setComposingConvo(false)
                    } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault()
                      void submitPrComment(currentPr())
                    }
                  }}
                />
              </deps.PolishField>
              <div class="wpr-reply-foot">
                <span class="wpr-spacer" />
                <button
                  type="button"
                  class="wpr-reply-ghost"
                  disabled={postingConvo()}
                  onClick={() => setComposingConvo(false)}
                >
                  {ctx.t("pr.cancel")}
                </button>
                <button
                  type="button"
                  class="wpr-reply-btn wpr-reply-primary"
                  disabled={postingConvo() || polishingConvo() || !convoBody().trim()}
                  aria-busy={postingConvo()}
                  onClick={() => void submitPrComment(currentPr())}
                >
                  {ctx.t("pr.postComment")}
                  <SubmitKeys />
                </button>
              </div>
            </div>
          </Show>
          <Show when={olderCursors()}>
            <button
              type="button"
              class="wpr-convo-older"
              disabled={loadingOlder()}
              aria-busy={loadingOlder()}
              onClick={() => void loadOlder()}
            >
              {ctx.t("pr.loadOlder")}
            </button>
          </Show>
          <Show
            when={conversation().length > 0}
            fallback={<p class="wpr-muted wpr-empty-tab">{ctx.t("pr.noConversation")}</p>}
          >
            <For each={conversation()}>
              {(comment) => {
                const state = () => readState(comment)
                const isEditing = () => editing()?.id === comment.id
                const folded = () => state() === "read" && !openRead[comment.id] && !isEditing()
                const warning = () => !!warningKind(comment.body, comment.isBot)
                const foldedRow = (ref?: (el: HTMLElement) => void) => (
                  <button
                    type="button"
                    ref={ref}
                    class="wpr-convo-row"
                    title={ctx.t("pr.expandComment")}
                    onClick={() => setOpenRead(comment.id, true)}
                  >
                    <Avatar login={comment.author} url={comment.avatarUrl} />
                    <span class="wpr-author">{comment.author}</span>
                    <Show when={comment.isBot}>
                      <span class="wpr-role-tag" data-kind="bot">
                        {ctx.t("pr.bot")}
                      </span>
                    </Show>
                    <Show when={comment.role}>{(role) => <span class="wpr-role-tag">{role()}</span>}</Show>
                    <Show when={warning()}>
                      <span class="wpr-tag" data-kind="warning">
                        {ctx.t("pr.warning")}
                      </span>
                    </Show>
                    <span class="wpr-convo-row-text">{firstLine(comment.body)}</span>
                    <span class="wpr-convo-row-age">{relative(comment.created, now())}</span>
                  </button>
                )
                return (
                  <Show
                    when={!folded()}
                    fallback={
                      <Show when={canEditComment(comment)} fallback={foldedRow((el) => convoItems.set(comment.id, el))}>
                        {/* A sibling of the row, since a button can't hold another button. */}
                        <div ref={(el) => convoItems.set(comment.id, el)} class="wpr-convo-fold">
                          {foldedRow()}
                          <ui.Tooltip value={ctx.t("pr.editComment")}>
                            <ui.IconButton
                              icon="pencil-line"
                              size="small"
                              variant="ghost-muted"
                              label={ctx.t("pr.editComment")}
                              onClick={() => void startEdit(comment)}
                            />
                          </ui.Tooltip>
                        </div>
                      </Show>
                    }
                  >
                    <article
                      ref={(el) => convoItems.set(comment.id, el)}
                      class="wpr-convo-item"
                      classList={{
                        "wpr-convo-unread": state() !== "read",
                        "wpr-convo-warning": warning(),
                        "wpr-flash": flashId() === comment.id,
                      }}
                    >
                      <div class="wpr-comment-head">
                        <Avatar login={comment.author} url={comment.avatarUrl} />
                        <span class="wpr-author">{comment.author}</span>
                        <Show when={comment.author === currentPr().author}>
                          <span class="wpr-role-tag">{ctx.t("pr.author")}</span>
                        </Show>
                        <Show when={comment.isBot}>
                          <span class="wpr-role-tag" data-kind="bot">
                            {ctx.t("pr.bot")}
                          </span>
                        </Show>
                        <Show when={comment.role}>{(role) => <span class="wpr-role-tag">{role()}</span>}</Show>
                        <a
                          href={comment.url}
                          class="wpr-link-muted"
                          title={ctx.t("pr.openCommentOnGitHub")}
                          onClick={(event) => {
                            event.preventDefault()
                            ctx.system.openExternal(comment.url)
                          }}
                        >
                          {relative(comment.created, now())} ↗
                        </a>
                        <Show when={warningKind(comment.body, comment.isBot)}>
                          <span class="wpr-tag" data-kind="warning">
                            {ctx.t("pr.warning")}
                          </span>
                        </Show>
                        <Show when={state() === "edited"}>
                          <ui.Tooltip
                            value={
                              relative(comment.edited ?? 0, now()) === "now"
                                ? ctx.t("pr.editedJustNow")
                                : ctx.t("pr.editedHint", { age: relative(comment.edited ?? 0, now()) })
                            }
                          >
                            <span class="wpr-tag" data-kind="new">
                              {ctx.t("pr.edited")}
                            </span>
                          </ui.Tooltip>
                        </Show>
                        <CommentTools pr={currentPr()} comment={comment} />
                        <Show when={state() === "read" && !isEditing()}>
                          <span class="wpr-convo-read">
                            <ui.Tooltip value={ctx.t("pr.collapseComment")}>
                              <ui.IconButton
                                icon={deps.icons.fold}
                                size="small"
                                variant="ghost-muted"
                                label={ctx.t("pr.collapseComment")}
                                onClick={() => setOpenRead(comment.id, false)}
                              />
                            </ui.Tooltip>
                          </span>
                        </Show>
                      </div>
                      <Show when={!isEditing()} fallback={<CommentEditor pr={currentPr()} comment={comment} />}>
                        <CommentBody
                          id={`c:${comment.id}`}
                          body={comment.body}
                          isBot={comment.isBot}
                          onTask={
                            comment.canEdit
                              ? async (index, checked) => {
                                  // Ticking a box edits the comment; one already read stays read.
                                  const wasRead = readState(comment) === "read"
                                  const ok = await toggleTask(comment, index, checked)
                                  const updated = conversation().find((item) => item.id === comment.id)
                                  if (ok && wasRead && updated) setRead(updated, true)
                                  return ok
                                }
                              : undefined
                          }
                        />
                        <div class="wpr-convo-foot">
                          <Show
                            when={state() === "read"}
                            fallback={
                              <ui.Button
                                size="small"
                                variant="ghost"
                                icon="check"
                                onClick={() => setRead(comment, true)}
                              >
                                {ctx.t("pr.markRead")}
                              </ui.Button>
                            }
                          >
                            <Show when={!isOwn(comment)}>
                              <ui.Button size="small" variant="ghost" onClick={() => setRead(comment, false)}>
                                {ctx.t("pr.markUnread")}
                              </ui.Button>
                            </Show>
                          </Show>
                          <Show when={!closedOrMerged() && !comment.isBot}>
                            <ui.Tooltip value={ctx.t("pr.fixConvoHint")}>
                              <ui.Button
                                size="small"
                                variant="ghost"
                                icon="edit"
                                disabled={!canAsk()}
                                onClick={() => askConversation(currentPr(), comment, "fix")}
                              >
                                {ctx.t("pr.fixOne")}
                              </ui.Button>
                            </ui.Tooltip>
                          </Show>
                          <ui.Tooltip value={ctx.t("pr.askConvoHint")}>
                            <ui.Button
                              size="small"
                              variant="ghost"
                              icon="comment"
                              disabled={!canAsk()}
                              onClick={() => askConversation(currentPr(), comment, "assess")}
                            >
                              {ctx.t("pr.askOne")}
                            </ui.Button>
                          </ui.Tooltip>
                          <ui.Tooltip value={ctx.t("pr.attachConvoHint")}>
                            <ui.Button
                              size="small"
                              variant="ghost"
                              icon="outline-quote"
                              disabled={!canAttach()}
                              onClick={() => attachConversation(currentPr(), comment)}
                            >
                              {ctx.t("pr.attach")}
                            </ui.Button>
                          </ui.Tooltip>
                        </div>
                      </Show>
                    </article>
                  </Show>
                )
              }}
            </For>
          </Show>
        </section>
      </Show>
    )
  }
  return ConversationTab
}
