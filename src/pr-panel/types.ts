import type { LoomClient } from "../rpc-client"
import type { BranchPullRequest, PullRequestDetails } from "../rpc/github-types"

export type Rpc = LoomClient
export type Details = NonNullable<PullRequestDetails["pr"]>
/** What a review thread is waiting on, so only that button shows a spinner. */
export type ThreadBusy = "resolve" | "reply" | "reply-resolve"
export type ThreadGroup = "you" | "others" | "resolved"
export const THREAD_GROUPS: readonly ThreadGroup[] = ["you", "others", "resolved"]
export type LoadError = { status: "missing" | "logged-out" | "error"; message?: string }
export type MergeMethod = "merge" | "squash" | "rebase"
export type UpdateMethod = "merge" | "rebase"
/** When the user last marked a PR's comments seen, and the comments they posted since. */
/** `known`: comments that never count as new, newer than `at` or not: ones you posted and ones you acted on. */
export type PrSeen = { at: number; known: readonly string[] }
export const SEEN_KNOWN_KEPT = 200
export const PR_TABS = ["threads", "conversation", "checks", "description"] as const
export type PrTab = (typeof PR_TABS)[number]
/**
 * Where a PR sub-tab was scrolled: the thread or comment at the top (`anchor`) and how far into it, so the spot holds
 * when content above it changes. `top` is the fallback once that item is gone.
 */
export type PrSpot = { tab: string; anchor?: string; offset: number; top: number }
/** What a session's PR tab last showed: the PR (`owner/repo#number`), the sub-tab in front, and each sub-tab's spot. */
export type PrTabView = { pr: string; tab: string; spots: readonly PrSpot[] }
export type ConvoRead = { id: string; at: number }
/** A PR shown in Changes from GitHub, without checking it out. */
export type PrPreview = Pick<
  BranchPullRequest,
  "repo" | "number" | "branch" | "base" | "title" | "url" | "id" | "headSha" | "baseSha"
>

/** A side-panel tab with one pull request: its status, checks, reviewers, review threads, and conversation. */
export type PrTarget = { repo: string; number: number }
