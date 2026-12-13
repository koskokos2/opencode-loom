import type { PullRequestDetails, ReviewPrItem, ReviewPrSearch } from "../rpc/github-types"
import type { GuiStores } from "./plugin-context"

export type LoadedPr = NonNullable<PullRequestDetails["pr"]>
export type PrReadiness = "attention" | "unresolved" | "running" | "waiting" | "ready"
export type PrFact = { label: string; tone: "good" | "bad" | "wait" | "neutral" | "new" }
export type GitAction = "pull" | "push" | "switch" | "review" | "merge" | "rebase"
export type ReviewTarget =
  | { kind: "checkout"; directory: string }
  | { kind: "open"; directory: string }
  | { kind: "panel"; directory: string }
  | { kind: "dirty"; directory: string; changes: number }
  | { kind: "discard"; directory: string }
  | { kind: "create" }
export type ReviewCandidate = {
  directory: string
  branch?: string
  onBranch: boolean
  changes: number
  running: boolean
  reason?: string
}
export type ReviewStepState = {
  pr: ReviewPrItem
  candidates: ReviewCandidate[]
  worktreeName: string
  remembered?: string
  initial?: string
  resolve: (target: ReviewTarget | undefined) => void
}
export type PrPick = { pr: ReviewPrItem; noCheckout: boolean }
export type PrStepState = {
  folder: string
  search: (query: string) => Promise<ReviewPrSearch>
  resolve: (pick: PrPick | undefined) => void
  picked?: ReviewPrItem
}
export type QueueView = Omit<GuiStores["prQueueViews"]["value"]["list"][number], "key">

// The PRs tab's lists, in the order Left and Right move through them.
export type PrView = "mine" | "requested" | "sprint"
