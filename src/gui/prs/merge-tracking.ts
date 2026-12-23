import type { Context } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { PendingMerge } from "../../rpc/github-types"
import type { LoadedPr } from "../pr-types"
import type { LoomClient } from "../plugin-context"

type Target = Pick<LoadedPr, "repo" | "number" | "headSha" | "url" | "title">
type State = PendingMerge | "failed" | "merged"
type Entry = Target & { key: string; state: State; at: number }
const keyOf = (pr: Target) => `${pr.repo.toLowerCase()}#${pr.number}`
export const mergeLabel = (ctx: Context, state: State, number: number) =>
  ctx.t(state === "merged" ? "pr.mergedToast" : `pr.merge.${state}`, { number })

function createTracker(ctx: Context) {
  const [list, set] = createSignal<Entry[]>([])
  const find = (pr: Target) => list().find((item) => item.key === keyOf(pr))
  function record(pr: Target, state: State) {
    const { repo, number, headSha, url, title } = pr
    const key = keyOf(pr)
    const item = { key, repo, number, headSha, url, title, state, at: Date.now() }
    set((old) => [item, ...old.filter((row) => row.key !== key)].slice(0, 30))
  }
  function observe(pr: LoadedPr) {
    const item = find(pr)
    if (!item) return
    if (item.state === "merged") {
      if (pr.state === "OPEN" && pr.headSha !== item.headSha) set((old) => old.filter((row) => row !== item))
      return
    }
    let state: State = item.state
    if (pr.state === "MERGED") state = "merged"
    else if (pr.state === "CLOSED") state = "failed"
    // Auto-merge and a queue can carry on after a push.
    else if (pr.merge?.pending) state = pr.merge.pending
    else if (!pr.headSha) return
    else if (pr.headSha !== item.headSha) state = "failed"
    else if (
      pr.state === "OPEN" &&
      (item.state === "queued" || item.state === "auto") &&
      Date.now() - item.at > 120_000
    )
      state = "pending"
    if (state === item.state) return
    record(item, state)
    ctx.toast.show({ title: mergeLabel(ctx, state, item.number) })
  }
  // An open-list omission alone doesn't prove a merge. Recheck the individual PR on list refresh.
  const checking = new Set<string>()
  async function refresh(rpc: LoomClient) {
    for (const item of list()) {
      if (item.state === "merged" || checking.has(item.key)) continue
      checking.add(item.key)
      try {
        const result = await rpc.githubPullRequest({ repo: item.repo, number: item.number })
        if (result.status === "ok" && result.pr && find(item) === item) observe(result.pr)
      } catch {
        // Keep the last known outcome until the next successful read.
      } finally {
        checking.delete(item.key)
      }
    }
  }
  return { list, record, observe, refresh, find }
}
const trackers = new WeakMap<Context, ReturnType<typeof createTracker>>()
export function merges(ctx: Context) {
  let tracker = trackers.get(ctx)
  if (!tracker) {
    tracker = createTracker(ctx)
    trackers.set(ctx, tracker)
  }
  return tracker
}
