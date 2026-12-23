import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createSignal, on, untrack } from "solid-js"
import { commitDrafts } from "../caches"
import type { ChangesPanelDeps } from "../deps"

/** Commits made through a panel, by folder. */
const made = new Map<string, number>()
export const noteCommit = (directory: string) => void made.set(directory, (made.get(directory) ?? 0) + 1)

const [used, setUsed] = createSignal<{ directory: string; message: string } | undefined>(undefined, { equals: false })
/** Puts a message, or none, in its folder's commit box, in whichever panels show it now or later. */
export function useDraft(directory: string, message: string) {
  if (message) commitDrafts.set(directory, message)
  else commitDrafts.delete(directory)
  setUsed({ directory, message })
}

export function createDrafts(input: {
  ctx: Context
  deps: Pick<ChangesPanelDeps, "embedded" | "offerDraft" | "rpc">
  directory: Accessor<string>
  use: (message: string) => void
}) {
  const { ctx, deps, directory: shown, use } = input
  createEffect(
    on(
      used,
      (draft) => {
        if (draft && draft.directory === untrack(shown)) use(draft.message)
      },
      { defer: true },
    ),
  )
  // An embedding host compares the commit itself and marks the draft.
  const readHead = async (directory: string) => {
    const rpc = deps.rpc()
    if (!rpc || deps.embedded) return undefined
    try {
      return (await rpc.gitState({ directories: [directory], fresh: true })).states.at(0)
    } catch {
      return undefined
    }
  }
  return {
    /** Offers a draft that finished after the person had changed the message, which only they can give up. */
    offerDraft(directory: string, message: string) {
      const toast = {
        title: ctx.t("changes.commit.draftReady"),
        description: ctx.t("changes.commit.draftReadyDetail"),
        actions: [{ label: ctx.t("changes.commit.useDraft"), run: () => useDraft(directory, message) }],
      }
      if (deps.offerDraft) deps.offerDraft(toast, message)
      else ctx.toast.show(toast)
    },
    /**
     * Watches a folder while a message is drafted: once its changes are committed, the message describes nothing that's
     * left. Says whether that commit was made in a panel, which the person saw, or elsewhere. A folder that can't be
     * read counts as unchanged.
     */
    committedSince(directory: string) {
      const before = made.get(directory)
      const started = readHead(directory)
      return async (): Promise<"here" | "elsewhere" | undefined> => {
        const [first, now] = [await started, await readHead(directory)]
        if (made.get(directory) !== before) return "here"
        return first && now && first.head !== now.head ? "elsewhere" : undefined
      }
    },
  }
}
