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
import { type Drafts, isSending } from "./drafts"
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
  closedOrMerged: ReturnType<typeof createLoading>["closedOrMerged"]
  CommentBody: ReturnType<typeof createMarkdown>["CommentBody"]
  CommentEditor: ReturnType<typeof createCommentEditing>["CommentEditor"]
  CommentTools: ReturnType<typeof createCommentEditing>["CommentTools"]
  conversation: ReturnType<typeof createConversationRead>["conversation"]
  convoItems: Map<string, HTMLElement>
  ctx: Context
  deps: PrPanelDeps
  drafts: Drafts
  editing: Accessor<{ id: string } | undefined>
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
  readState: ReturnType<typeof createConversationRead>["readState"]
  setOpenRead: SetStoreFunction<Partial<Record<string, boolean>>>
  setPolishingConvo: Setter<boolean>
  setRead: ReturnType<typeof createConversationRead>["setRead"]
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
    closedOrMerged,
    CommentBody,
    CommentEditor,
    CommentTools,
    conversation,
    convoItems,
    ctx,
    deps,
    drafts,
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
    readState,
    setOpenRead,
    setPolishingConvo,
    setRead,
    SubmitKeys,
    submitPrComment,
    toggleTask,
    ui,
    unreadComments,
  } = input

  const composingConvo = () => !!drafts.current("comment")
  const convoBody = () => drafts.text("comment")
  const postingConvo = () => isSending(drafts.keyOf("comment"))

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
                onClick={() => (composingConvo() ? drafts.close("comment") : drafts.open("comment"))}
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
                  ref={(el) => {
                    if (drafts.takeFocus("comment")) queueMicrotask(() => el.focus())
                  }}
                  class="wpr-reply-input"
                  placeholder={ctx.t("pr.commentPlaceholder")}
                  value={convoBody()}
                  disabled={postingConvo()}
                  onInput={(event) => drafts.write("comment", event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault()
                      drafts.close("comment")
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
                  onClick={() => drafts.close("comment")}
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
                // Read comments are folded unless expanded. Folding marks a comment read rather than pinning it shut,
                // so an edit after that still opens it.
                const folded = () => !isEditing() && state() === "read" && !openRead[comment.id]
                const toggleFolded = () => {
                  if (isEditing()) return
                  if (folded()) return setOpenRead(comment.id, true)
                  if (state() !== "read") setRead(comment, true)
                  setOpenRead(comment.id, undefined)
                }
                const warning = () => !!warningKind(comment.body, comment.isBot)
                return (
                  <article
                    ref={(el) => convoItems.set(comment.id, el)}
                    class="wpr-convo-item"
                    classList={{
                      "wpr-convo-unread": state() !== "read",
                      "wpr-convo-warning": warning(),
                      "wpr-convo-folded": folded(),
                      "wpr-flash": flashId() === comment.id,
                    }}
                  >
                    <div class="wpr-comment-head wpr-convo-head" onClick={toggleFolded}>
                      <button
                        type="button"
                        class="wpr-thread-collapse"
                        aria-label={ctx.t(folded() ? "changes.expand" : "changes.collapse")}
                        aria-expanded={!folded()}
                        disabled={isEditing()}
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleFolded()
                        }}
                      >
                        <ui.Icon name={folded() ? "chevron-right" : "chevron-down"} size="small" />
                      </button>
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
                          event.stopPropagation()
                          ctx.system.openExternal(comment.url)
                        }}
                      >
                        {relative(comment.created, now())} ↗
                      </a>
                      <Show when={warning()}>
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
                      <Show when={folded()}>
                        <span class="wpr-collapsed-preview">{firstLine(comment.body)}</span>
                      </Show>
                      <span class="wpr-convo-tools" onClick={(event) => event.stopPropagation()}>
                        <CommentTools pr={currentPr()} comment={comment} />
                      </span>
                    </div>
                    <Show when={!folded()}>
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
                    </Show>
                  </article>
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
