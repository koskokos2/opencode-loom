import { batch, createEffect, createMemo, createSignal, untrack } from "solid-js"
import type { PagePr } from "./page-state"
import type { PrRef } from "./pr-ref"

/** Someone is selecting lines or writing about them, so the diff under them shouldn't move. */
export type Hold = { busy: boolean; draft: boolean; clear: () => void }

/**
 * The PR a tab shows, and the newer version the host has ready. It's taken straight away, or once the person is done
 * with their selection or comment.
 */
export function createPagePr(pr: PrRef, initial: PagePr, send: (message: unknown) => boolean) {
  const [shown, setShown] = createSignal(initial)
  const [offer, setOffer] = createSignal<{ id: number; pr: PagePr }>()
  const [failed, setFailed] = createSignal(false)
  const [behind, setBehind] = createSignal(0)
  const [hold, setHold] = createSignal<Hold>()
  const accept = () => {
    const next = offer()
    // The host has to switch to these commits before any read of them, so it hears first.
    if (!next || !send({ kind: "prShown", id: next.id })) return
    batch(() => {
      setOffer(undefined)
      setShown(next.pr)
    })
  }
  createEffect(() => {
    if (offer() && !hold()?.busy) untrack(accept)
  })
  const source = createMemo(() => ({ directory: shown().comparison?.directory }), undefined, {
    equals: (a, b) => a.directory === b.directory,
  })
  return {
    shown,
    source,
    setHold,
    setBehind,
    offer(id: number, next: PagePr) {
      batch(() => {
        setFailed(false)
        setOffer({ id, pr: next })
      })
    },
    fail: () => setFailed(true),
    details: () => {
      const { branch, headSha, review, comparison } = shown()
      return {
        ...pr,
        branch: branch || pr.repo,
        base: comparison?.base ?? "",
        baseSha: comparison?.baseSha,
        id: review?.id,
        headSha: headSha ?? comparison?.headSha,
        title: "",
        url: `https://github.com/${pr.repo}/pull/${pr.number}`,
        state: "open" as const,
      }
    },
    status: () => {
      const next = offer()
      const moved = !!next && next.pr.headSha !== shown().headSha
      // GitHub's own diff has no base here, so moving between it and a clone isn't a new base branch.
      const [base, nextBase] = [shown().comparison?.base, next?.pr.comparison?.base]
      const retargeted = !!base && !!nextBase && base !== nextBase
      return {
        behind: behind(),
        update: failed()
          ? { state: "failed" as const, run: () => void send({ kind: "refreshPr" }) }
          : moved || retargeted
            ? {
                state: moved ? ("commits" as const) : ("base" as const),
                draft: !!hold()?.draft,
                run: () => {
                  hold()?.clear()
                  accept()
                },
              }
            : undefined,
      }
    },
  }
}
