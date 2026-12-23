import type { Context, Ui } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { For, onCleanup, Show } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { ReviewComment } from "../../rpc/github-types"
import { Avatar } from "../avatar"
import type { PrPanelDeps } from "../deps"
import { badgeOf, splitPath } from "../file-badges"
import { relative } from "../format"
import type { Details, PrTarget, ThreadBusy } from "../types"
import type { createAskAgent } from "./ask-agent"
import type { createBranchState } from "./branch-state"
import type { createCommentEditing } from "./comment-editing"
import type { Drafts } from "./drafts"
import type { createEarlierComments } from "./earlier-comments"
import type { createJump } from "./jump"
import type { createLoading } from "./loading"
import type { createMarkdown } from "./markdown"
import type { createStatusLabels } from "./status-labels"
import type { createSuggestions } from "./suggestions"
import type { createThreadActions } from "./thread-actions"
import type { createThreadGroups } from "./thread-groups"

export type ThreadsTabDeps = {
  activeTab: Accessor<"threads" | "conversation" | "checks" | "description">
  ask: ReturnType<typeof createAskAgent>["ask"]
  attachThread: ReturnType<typeof createAskAgent>["attachThread"]
  busyThreads: Partial<Record<string, ThreadBusy>>
  canAsk: ReturnType<typeof createAskAgent>["canAsk"]
  canAttach: ReturnType<typeof createAskAgent>["canAttach"]
  canLoadEarlier: ReturnType<typeof createEarlierComments>["canLoadEarlier"]
  closedOrMerged: ReturnType<typeof createLoading>["closedOrMerged"]
  collapsedThreads: Partial<Record<string, boolean>>
  CommentBody: ReturnType<typeof createMarkdown>["CommentBody"]
  CommentEditor: ReturnType<typeof createCommentEditing>["CommentEditor"]
  CommentTools: ReturnType<typeof createCommentEditing>["CommentTools"]
  copiedPath: Accessor<string | undefined>
  copyPathValue: ReturnType<typeof createAskAgent>["copyPathValue"]
  ctx: Context
  deps: PrPanelDeps
  drafts: Drafts
  earlierLeft: ReturnType<typeof createEarlierComments>["earlierLeft"]
  earlierOf: ReturnType<typeof createEarlierComments>["earlierOf"]
  editing: Accessor<{ id: string } | undefined>
  firstLine: ReturnType<typeof createAskAgent>["firstLine"]
  flashId: Accessor<string | undefined>
  fresh: ReturnType<typeof createLoading>["fresh"]
  freshIn: ReturnType<typeof createEarlierComments>["freshIn"]
  groupedThreads: ReturnType<typeof createThreadGroups>["groupedThreads"]
  Hunk: ReturnType<typeof createMarkdown>["Hunk"]
  loadEarlier: ReturnType<typeof createEarlierComments>["loadEarlier"]
  loadingEarlier: ReturnType<typeof createEarlierComments>["loadingEarlier"]
  markCommentsSeen: ReturnType<typeof createLoading>["markCommentsSeen"]
  markThreadsSeen: ReturnType<typeof createLoading>["markThreadsSeen"]
  now: Accessor<number>
  orderedThreads: ReturnType<typeof createThreadGroups>["orderedThreads"]
  polishingReply: Accessor<boolean>
  props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }
  setActiveFile: Setter<string | undefined>
  setCollapsedThreads: SetStoreFunction<Partial<Record<string, boolean>>>
  setPolishingReply: Setter<boolean>
  snapshotOf: ReturnType<typeof createBranchState>["snapshotOf"]
  SubmitKeys: () => JSX.Element
  submitReply: ReturnType<typeof createThreadActions>["submitReply"]
  suggestionContext: ReturnType<typeof createSuggestions>["suggestionContext"]
  threadEls: ReturnType<typeof createJump>
  threadSections: Map<string, HTMLElement>
  ThreadsEmpty: ReturnType<typeof createThreadGroups>["ThreadsEmpty"]
  toggleResolve: ReturnType<typeof createThreadActions>["toggleResolve"]
  toggleTask: ReturnType<typeof createSuggestions>["toggleTask"]
  ui: Ui
  yourTurn: ReturnType<typeof createStatusLabels>["yourTurn"]
}

export function createThreadsTab(input: ThreadsTabDeps) {
  const {
    activeTab,
    ask,
    attachThread,
    busyThreads,
    canAsk,
    canAttach,
    canLoadEarlier,
    closedOrMerged,
    collapsedThreads,
    CommentBody,
    CommentEditor,
    CommentTools,
    copiedPath,
    copyPathValue,
    ctx,
    deps,
    drafts,
    earlierLeft,
    earlierOf,
    editing,
    firstLine,
    flashId,
    fresh,
    freshIn,
    groupedThreads,
    Hunk,
    loadEarlier,
    loadingEarlier,
    markCommentsSeen,
    markThreadsSeen,
    now,
    orderedThreads,
    polishingReply,
    props,
    setActiveFile,
    setCollapsedThreads,
    setPolishingReply,
    snapshotOf,
    SubmitKeys,
    submitReply,
    suggestionContext,
    threadEls,
    threadSections,
    ThreadsEmpty,
    toggleResolve,
    toggleTask,
    ui,
    yourTurn,
  } = input

  const ThreadsTab = (lifted: { currentPr: Accessor<Details> }) => {
    const { currentPr } = lifted
    return (
      <Show when={activeTab() === "threads"}>
        <Show when={groupedThreads().length > 0} fallback={<ThreadsEmpty />}>
          <For each={orderedThreads()}>
            {(thread) => {
              const id = thread.id
              const path = thread.path
              const badge = badgeOf(path)
              const parts = splitPath(path)
              const collapsed = () => collapsedThreads[id] ?? thread.resolved
              const toggleCollapsed = () => {
                if (!collapsed()) markThreadsSeen([thread])
                setCollapsedThreads(id, !collapsed())
              }
              const isNewThread = () =>
                !thread.resolved && !thread.earlier && freshIn(thread) === thread.comments.length
              // An outdated thread's line is where GitHub maps it in the latest code, not the line it was
              // written on, so only current threads copy as path:line.
              const copyTarget = () => (thread.line && !thread.outdated ? `${path}:${thread.line}` : path)

              const renderComment = (comment: ReviewComment, bodyId: string) => (
                <div
                  class="wpr-comment"
                  classList={{ "wpr-comment-new": !thread.resolved && fresh().has(comment.url) }}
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
                    <a
                      href={comment.url}
                      class="wpr-link-muted"
                      title={ctx.t("pr.openCommentOnGitHub")}
                      onClick={(event) => {
                        event.preventDefault()
                        markCommentsSeen([comment.url])
                        ctx.system.openExternal(comment.url)
                      }}
                    >
                      {relative(comment.created, now())} ↗
                    </a>
                    <Show when={!thread.resolved && fresh().has(comment.url)}>
                      <span class="wpr-tag" data-kind="new">
                        {ctx.t("pr.new")}
                      </span>
                    </Show>
                    <CommentTools pr={currentPr()} comment={comment} />
                  </div>
                  <Show
                    when={editing()?.id !== comment.id}
                    fallback={<CommentEditor pr={currentPr()} comment={comment} />}
                  >
                    <CommentBody
                      id={bodyId}
                      body={comment.body}
                      isBot={comment.isBot}
                      onExpand={() => markCommentsSeen([comment.url])}
                      onTask={comment.canEdit ? (index, checked) => toggleTask(comment, index, checked) : undefined}
                      suggestion={suggestionContext(currentPr(), thread, comment)}
                    />
                  </Show>
                </div>
              )
              const renderThreadContent = () => {
                const busy = () => !!busyThreads[thread.id]
                return (
                  <div
                    ref={(el) => threadEls.set(thread.id, el)}
                    class="wpr-subthread"
                    classList={{ "wpr-flash": flashId() === thread.id }}
                  >
                    <Hunk path={thread.path} diffHunk={thread.diffHunk} />
                    <For each={thread.comments}>
                      {(comment, index) => (
                        <>
                          {renderComment(comment, `t:${thread.id}:${index()}`)}
                          <Show when={index() === 0 && thread.earlier}>
                            <Show when={canLoadEarlier(thread)}>
                              <button
                                type="button"
                                class="wpr-convo-older wpr-thread-earlier"
                                disabled={loadingEarlier(thread)}
                                aria-busy={loadingEarlier(thread)}
                                onClick={() => void loadEarlier(thread)}
                              >
                                {ctx.plural("pr.loadEarlierReplies", earlierLeft(thread))}
                              </button>
                            </Show>
                            <For each={earlierOf(thread)}>
                              {(earlierComment) =>
                                renderComment(earlierComment, `t:${thread.id}:e:${earlierComment.id}`)
                              }
                            </For>
                          </Show>
                        </>
                      )}
                    </For>

                    <Show when={drafts.current("reply")?.id === thread.id}>
                      <div class="wpr-reply-box">
                        <deps.PolishField
                          target={thread.id}
                          value={drafts.text("reply")}
                          disabled={busy()}
                          onBusyChange={setPolishingReply}
                        >
                          <textarea
                            ref={(el) => {
                              if (drafts.takeFocus("reply")) queueMicrotask(() => el.focus())
                            }}
                            class="wpr-reply-input"
                            placeholder={ctx.t("pr.replyPlaceholder")}
                            value={drafts.text("reply")}
                            disabled={busy()}
                            onInput={(event) => drafts.write("reply", event.currentTarget.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                event.preventDefault()
                                drafts.close("reply")
                              } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                                event.preventDefault()
                                void submitReply(currentPr(), thread, false)
                              }
                            }}
                          />
                        </deps.PolishField>
                        <div class="wpr-reply-foot">
                          <span class="wpr-spacer" />
                          <button
                            type="button"
                            class="wpr-reply-ghost"
                            disabled={busy()}
                            onClick={() => drafts.close("reply")}
                          >
                            {ctx.t("pr.cancel")}
                          </button>
                          <Show when={!thread.resolved}>
                            <button
                              type="button"
                              class="wpr-reply-btn"
                              disabled={busy() || polishingReply() || !drafts.text("reply").trim()}
                              aria-busy={busyThreads[thread.id] === "reply-resolve"}
                              onClick={() => void submitReply(currentPr(), thread, true)}
                            >
                              {ctx.t("pr.replyAndResolve")}
                            </button>
                          </Show>
                          <button
                            type="button"
                            class="wpr-reply-btn wpr-reply-primary"
                            disabled={busy() || polishingReply() || !drafts.text("reply").trim()}
                            aria-busy={busyThreads[thread.id] === "reply"}
                            onClick={() => void submitReply(currentPr(), thread, false)}
                          >
                            {ctx.t("pr.postReply")}
                            <SubmitKeys />
                          </button>
                        </div>
                      </div>
                    </Show>

                    <div class="wpr-thread-foot">
                      <Show when={!thread.resolved}>
                        <Show when={thread.replyTo > 0}>
                          <ui.Button
                            size="small"
                            variant="ghost"
                            icon="bubble-5"
                            disabled={busy()}
                            onClick={() => {
                              if (drafts.current("reply")?.id === thread.id) {
                                drafts.close("reply")
                              } else {
                                markThreadsSeen([thread])
                                drafts.open("reply", thread.id)
                              }
                            }}
                          >
                            {ctx.t("pr.replyShort")}
                          </ui.Button>
                        </Show>
                        <ui.Button
                          size="small"
                          variant="ghost"
                          icon="check"
                          busy={busyThreads[thread.id] === "resolve"}
                          disabled={busy()}
                          onClick={() => void toggleResolve(thread)}
                        >
                          {ctx.t("pr.resolveShort")}
                        </ui.Button>
                        {/* Your own reply first, then the agent actions, all in one group under the thread. */}
                        <span class="wpr-foot-sep" aria-hidden="true" />
                      </Show>
                      <Show when={thread.resolved}>
                        <ui.Button
                          size="small"
                          variant="ghost"
                          icon="arrow-undo-down"
                          busy={busyThreads[thread.id] === "resolve"}
                          disabled={busy()}
                          onClick={() => void toggleResolve(thread)}
                        >
                          {ctx.t("pr.unresolveShort")}
                        </ui.Button>
                        <span class="wpr-foot-sep" aria-hidden="true" />
                      </Show>
                      <Show when={!closedOrMerged() && !thread.resolved}>
                        <ui.Tooltip value={ctx.t("pr.fixOneHint")}>
                          <ui.Button
                            size="small"
                            variant="ghost"
                            icon="edit"
                            disabled={!canAsk()}
                            onClick={() => ask(currentPr(), [thread], "fix")}
                          >
                            {ctx.t("pr.fixOne")}
                          </ui.Button>
                        </ui.Tooltip>
                      </Show>
                      <ui.Tooltip value={ctx.t("pr.askOneHint")}>
                        <ui.Button
                          size="small"
                          variant="ghost"
                          icon="comment"
                          disabled={!canAsk()}
                          onClick={() => ask(currentPr(), [thread])}
                        >
                          {ctx.t("pr.askOne")}
                        </ui.Button>
                      </ui.Tooltip>
                      <ui.Tooltip value={ctx.t("pr.attachHint")}>
                        <ui.Button
                          size="small"
                          variant="ghost"
                          icon="outline-quote"
                          disabled={!canAttach()}
                          onClick={() => attachThread(currentPr(), thread)}
                        >
                          {ctx.t("pr.attach")}
                        </ui.Button>
                      </ui.Tooltip>
                    </div>
                  </div>
                )
              }

              return (
                <section
                  class="wpr-thread"
                  classList={{
                    "wpr-thread-new": isNewThread(),
                    "wpr-thread-resolved": thread.resolved,
                    "wpr-thread-collapsed": collapsed(),
                  }}
                  ref={(el) => {
                    threadSections.set(id, el)
                    onCleanup(() => {
                      if (threadSections.get(id) === el) threadSections.delete(id)
                    })
                  }}
                >
                  <div
                    class="wpr-thread-head"
                    onClick={() => {
                      setActiveFile(path)
                      toggleCollapsed()
                    }}
                  >
                    <button
                      type="button"
                      class="wpr-thread-collapse"
                      aria-label={ctx.t(collapsed() ? "changes.expand" : "changes.collapse")}
                      aria-expanded={!collapsed()}
                      onClick={(event) => {
                        event.stopPropagation()
                        toggleCollapsed()
                      }}
                    >
                      <ui.Icon name={collapsed() ? "chevron-right" : "chevron-down"} size="small" />
                    </button>
                    <span class="wpr-file-badge" style={{ color: badge.color }}>
                      {badge.label}
                    </span>
                    <button
                      type="button"
                      class="wpr-path-link wpr-mono wpr-path-rtl"
                      title={ctx.t("pr.openInChanges", { path })}
                      onClick={(event) => {
                        event.stopPropagation()
                        deps.openChanges(props.sessionID, snapshotOf(currentPr()), path)
                      }}
                    >
                      <bdi>
                        <span class="wpr-path-dir">{parts.dir}</span>
                        <span class="wpr-path-file">{parts.name}</span>
                      </bdi>
                    </button>
                    <span
                      class="wpr-copy-btn wpr-thread-copy"
                      data-copied={copiedPath() === id ? "" : undefined}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <ui.Tooltip value={ctx.t(copiedPath() === id ? "changes.copied" : "changes.copyPath")}>
                        <ui.IconButton
                          icon={copiedPath() === id ? "check" : "copy"}
                          size="small"
                          variant="ghost-muted"
                          label={ctx.t("changes.copyPath")}
                          onClick={() => void copyPathValue(id, copyTarget())}
                        />
                      </ui.Tooltip>
                    </span>
                    <Show when={deps.openIn?.(props.directory, path)}>
                      {(action) => (
                        <span class="wpr-thread-open" onClick={(event) => event.stopPropagation()}>
                          <ui.Tooltip value={action().label}>
                            <ui.IconButton
                              icon={action().icon}
                              size="small"
                              variant="ghost-muted"
                              label={action().label}
                              onClick={() => action().run()}
                            />
                          </ui.Tooltip>
                        </span>
                      )}
                    </Show>
                    <Show when={isNewThread()}>
                      <span class="wpr-tag" data-kind="new">
                        {ctx.t("pr.newThread")}
                      </span>
                    </Show>
                    <Show when={yourTurn(thread)}>
                      <span class="wpr-tag" data-kind="new" title={ctx.t("pr.yourTurnHint")}>
                        {ctx.t("pr.yourTurn")}
                      </span>
                    </Show>
                    <Show when={thread.outdated}>
                      <span class="wpr-tag" data-kind="outdated">
                        {ctx.t("pr.outdated")}
                      </span>
                    </Show>
                    <Show when={thread.resolved}>
                      <span class="wpr-tag" data-kind="open">
                        {ctx.t("pr.resolved")}
                      </span>
                    </Show>
                    <Show when={collapsed() && thread.comments[0]}>
                      {(first) => (
                        <>
                          <span class="wpr-collapsed-meta">
                            @{first().author} ·{" "}
                            {ctx.plural("pr.commentsCount", thread.comments.length + (thread.earlier?.count ?? 0))}
                          </span>
                          <span class="wpr-collapsed-preview">{firstLine(first().body)}</span>
                        </>
                      )}
                    </Show>
                  </div>

                  <Show when={!collapsed()}>{renderThreadContent()}</Show>
                </section>
              )
            }}
          </For>
        </Show>
      </Show>
    )
  }
  return ThreadsTab
}
