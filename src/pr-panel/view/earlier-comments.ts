import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { EarlierThreadComments, ReviewComment, ReviewThread } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"

/** Earlier comments loaded for review threads, by thread id. */
export type EarlierComments = Partial<
  Record<string, { base: string; comments: ReviewComment[]; cursor?: string; loading?: boolean }>
>

export type EarlierCommentsDeps = {
  ctx: Context
  deps: PrPanelDeps
  earlier: EarlierComments
  fresh: Accessor<ReadonlySet<string>>
  seenKey: () => string
  setEarlier: SetStoreFunction<EarlierComments>
}

export function createEarlierComments(input: EarlierCommentsDeps) {
  const { ctx, deps, earlier, fresh, seenKey, setEarlier } = input

  const freshIn = (thread: ReviewThread) => thread.comments.filter((comment) => fresh().has(comment.url)).length
  const earlierOf = (thread: ReviewThread) => {
    const entry = earlier[thread.id]
    return thread.earlier && entry?.base === thread.earlier.cursor ? entry : undefined
  }
  const earlierLeft = (thread: ReviewThread) =>
    thread.earlier ? thread.earlier.count - (earlierOf(thread)?.comments.length ?? 0) : 0
  const canLoadEarlier = (thread: ReviewThread) => {
    const entry = earlierOf(thread)
    return earlierLeft(thread) > 0 && (!entry || !!entry.cursor || !!entry.loading)
  }
  const loadEarlier = async (thread: ReviewThread) => {
    const rpc = deps.rpc()
    const base = thread.earlier?.cursor
    const current = earlierOf(thread)
    const cursor = current ? current.cursor : base
    if (!rpc || !base || !cursor || current?.loading) return
    const key = seenKey()
    const loaded = current?.comments ?? []
    setEarlier(thread.id, { base, comments: loaded, cursor, loading: true })
    const fail = (description: string) => {
      ctx.toast.show({ variant: "error", title: ctx.t("pr.actionFailed"), description })
      if (seenKey() === key && earlier[thread.id]?.base === base) setEarlier(thread.id, "loading", false)
    }
    try {
      const result = (await rpc.githubEarlierThreadComments({
        threadId: thread.id,
        cursor,
      })) as EarlierThreadComments
      if (result.status !== "ok") return fail(result.message ?? "")
      if (seenKey() !== key || earlier[thread.id]?.base !== base) return
      setEarlier(thread.id, {
        base,
        comments: [...result.comments, ...loaded],
        cursor: result.cursor,
        loading: false,
      })
    } catch (cause) {
      fail(String(cause))
    }
  }
  return { canLoadEarlier, earlierLeft, earlierOf, freshIn, loadEarlier }
}
