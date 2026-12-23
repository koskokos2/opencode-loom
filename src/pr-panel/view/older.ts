import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import type { ConversationCursors, PrConversationComment, ReviewComment, ReviewThread } from "../../rpc/github-types"
import { prCache } from "../cache"
import type { PrPanelDeps } from "../deps"
import type { Loaded } from "../older-pages"
import type { Details, PrTarget } from "../types"
import { createOlderShelf } from "./older-shelf"

export type OlderDeps = {
  ctx: Context
  deps: PrPanelDeps
  pr: () => Details | undefined
  seenKey: () => string
  target: Accessor<PrTarget | undefined>
}

const CONVERSATION = "conversation"
const failed = (result: { status: string; message?: string }) => new Error(result.message ?? result.status)
const conversationOf = (pr: Details | undefined) => pr && { items: pr.conversation, cursor: pr.conversationMore }
// A thread's first comment always shows, so only the ones after it page.
const repliesOf = (thread: ReviewThread | undefined) =>
  thread && { items: thread.comments.slice(1), cursor: thread.earlier?.cursor }

/** The older conversation comments and earlier thread replies loaded on request. */
export function createOlder(input: OlderDeps) {
  const { ctx, deps, pr, seenKey, target } = input

  const rpc = () => {
    const client = deps.rpc()
    if (!client) throw new Error("Not connected")
    return client
  }
  const conversation = createOlderShelf<PrConversationComment, ConversationCursors>({
    newest: () => conversationOf(pr()),
    async read(_, cursors) {
      const shown = target()
      if (!shown) throw new Error("No pull request")
      const result = await rpc().githubOlderConversation({ repo: shown.repo, number: shown.number, cursors })
      if (result.status !== "ok") throw failed(result)
      return { items: result.conversation ?? [], more: result.more }
    },
    changed() {
      const cached = prCache.get(seenKey())
      if (cached) cached.older = conversation.save(CONVERSATION)
    },
  })
  const threads = createOlderShelf<ReviewComment, string>({
    newest: (id) => repliesOf(pr()?.threads.find((thread) => thread.id === id)),
    async read(threadId, cursor) {
      const result = await rpc().githubEarlierThreadComments({ threadId, cursor })
      if (result.status !== "ok") throw failed(result)
      return { items: result.comments, more: result.cursor }
    },
  })
  const more = async (load: Promise<void>) => {
    const key = seenKey()
    try {
      await load
    } catch (cause) {
      if (seenKey() !== key) return
      const description = cause instanceof Error ? cause.message : String(cause)
      ctx.toast.show({ variant: "error", title: ctx.t("pr.actionFailed"), description })
    }
  }

  return {
    olderComments: () => conversation.entry(CONVERSATION)?.items ?? [],
    canLoadOlder: () => {
      const entry = conversation.entry(CONVERSATION)
      return entry ? !!entry.more || entry.spare.length > 0 : !!pr()?.conversationMore
    },
    loadingOlder: () => conversation.isLoading(CONVERSATION),
    loadOlder: () => more(conversation.loadMore(CONVERSATION)),
    earlierReplies: (threadId: string) => threads.entry(threadId),
    loadingEarlier: (threadId: string) => threads.isLoading(threadId),
    loadEarlier: (threadId: string) => more(threads.loadMore(threadId)),
    /** Call it before `next` is shown, in the same batch. */
    follow(next: Details) {
      conversation.follow(CONVERSATION, conversationOf(next))
      const byId = new Map(next.threads.map((thread) => [thread.id, thread]))
      for (const id of threads.ids()) threads.follow(id, repliesOf(byId.get(id)))
    },
    async refresh() {
      await conversation.refresh(CONVERSATION)
      for (const id of threads.ids()) await threads.refresh(id)
    },
    expire() {
      conversation.expire()
      threads.expire()
    },
    patch(id: string, body?: string) {
      conversation.patch(id, body)
      threads.patch(id, body)
    },
    save: () => conversation.save(CONVERSATION),
    reset(saved?: Loaded<PrConversationComment, ConversationCursors>) {
      conversation.reset({ [CONVERSATION]: saved })
      threads.reset()
    },
  }
}
export type Older = ReturnType<typeof createOlder>
