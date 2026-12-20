import { isAbsolute } from "node:path"
import { branchPullRequests } from "../github/branch-prs"
import { rateLimit } from "../github/gh"
import {
  commentPullRequest,
  commentPullRequestLines,
  deleteComment,
  editComment,
  replyReviewThread,
  resolveReviewThread,
  setCommentTask,
} from "../github/comments"
import { earlierThreadComments, olderConversation } from "../github/conversation"
import {
  approvePullRequest,
  commitSuggestion,
  markPullRequestReady,
  mergePullRequest,
  requestChanges,
  rerunChecks,
  setPullRequestState,
  updatePullRequestBranch,
} from "../github/pr-actions"
import { pullRequestDetails } from "../github/pr-details"
import { pullRequestFilePatches, pullRequestViewedFiles, setFileViewed } from "../github/pr-files"
import { pullRequestList, pullRequests, pullRequestStatuses } from "../github/pr-lists"
import { remotesOf, repoOf } from "../github/repos"
import { searchReviewPullRequests } from "../github/review-search"
import type { ReviewCheckout, ReviewPrSearch } from "../rpc/github-types"
import type { TypedHandlers, Server } from "./context"
import { MAX_DIRECTORIES } from "./limits"
import type { RepoOperations } from "./repo-operations"

/** The Loom RPC's GitHub methods: pull request lists, details, reviews and actions. */
export const githubHandlers = ({ busy, activity }: Server, { reviewCheckout }: RepoOperations) =>
  ({
    githubRateLimit: rateLimit,
    githubOlderConversation: (input) => {
      const { repo, number, cursors } = input
      return olderConversation(repo, number, cursors)
    },

    githubEarlierThreadComments: (input) => {
      const { threadId, cursor } = input
      return earlierThreadComments(threadId, cursor)
    },

    githubPullRequest: (input) => {
      const { repo, number } = input
      return pullRequestDetails(repo, number)
    },

    githubResolveThread: (input) => {
      const { threadId, resolved } = input
      return resolveReviewThread(threadId, resolved)
    },

    githubReplyThread: (input) => {
      const { repo, number, replyTo, body } = input
      return replyReviewThread(repo, number, replyTo, body)
    },

    githubSetCommentTask: (input) => setCommentTask(input),

    githubEditComment: (input) => editComment(input),

    githubDeleteComment: (input) => deleteComment(input.id),

    githubCommitSuggestion: (input) => commitSuggestion(input),

    githubMarkReady: (input) => {
      const { prId } = input
      return markPullRequestReady(prId)
    },

    githubUpdateBranch: (input) => updatePullRequestBranch(input),

    githubRerunChecks: (input) => rerunChecks(input),

    githubCommentLines: (input) => commentPullRequestLines(input),

    githubMergePullRequest: (input) => mergePullRequest(input),

    githubViewedFiles: (input) => {
      const { repo, number } = input
      return pullRequestViewedFiles(repo, number)
    },

    githubPrFiles: (input) => {
      const { repo, number } = input
      return pullRequestFilePatches(repo, number)
    },

    githubSetViewed: (input) => {
      const { prId, path, viewed } = input
      return setFileViewed(prId, path, viewed)
    },

    githubRequestChanges: (input) => {
      const { repo, number, body, sha } = input
      return requestChanges(repo, number, body, sha)
    },

    githubSetPullRequestState: (input) => {
      const { repo, number, state, comment } = input
      return setPullRequestState(repo, number, state, comment)
    },

    githubApprovePullRequest: (input) => {
      const { repo, number, sha } = input
      return approvePullRequest(repo, number, sha)
    },

    githubCommentPullRequest: (input) => {
      const { repo, number, body } = input
      return commentPullRequest(repo, number, body)
    },

    githubPullRequests: (input) => {
      const { directories } = input
      return pullRequests(directories.filter((directory) => isAbsolute(directory)).slice(0, MAX_DIRECTORIES))
    },

    githubPullRequestList: (input) => {
      const { directories, only } = input
      return pullRequestList(
        directories.filter((directory) => isAbsolute(directory)).slice(0, MAX_DIRECTORIES),
        only === "requested" ? "requested" : "mine",
      )
    },

    githubPullRequestStatuses: (input) => {
      const { ids, merge } = input
      return pullRequestStatuses(ids, merge)
    },

    githubBranchPullRequests: (input) => {
      const { folders } = input
      return branchPullRequests(folders.filter((item) => isAbsolute(item.directory)).slice(0, MAX_DIRECTORIES))
    },

    githubFolderRepos: async (input) => {
      const { directories } = input
      const repos: Record<string, string> = {}
      const remotes: Record<string, string[]> = {}
      await Promise.all(
        directories
          .filter((item) => isAbsolute(item))
          .map(async (item) => {
            // A single checkout lookup can authorize opening a PR thread's
            // local file. Keep the remote cache for bulk clone discovery.
            const [repo, all] = await Promise.all([repoOf(item, true), remotesOf(item, directories.length === 1)])
            if (repo) repos[item] = repo
            if (all.length > 0) remotes[item] = all.map((remote) => remote.repo)
          }),
      )
      return { repos, remotes }
    },

    githubSearchReviewPrs: async (input): Promise<ReviewPrSearch> => {
      const { directory, query } = input
      if (!isAbsolute(directory)) return { status: "error", message: "Not an absolute path.", items: [] }
      return searchReviewPullRequests(directory, query)
    },

    githubReviewCheckout: async (input): Promise<ReviewCheckout> => {
      const { directory, runID, repo, number } = input
      if (!isAbsolute(directory)) return { ok: false, reason: "error", output: "Not an absolute path." }
      if (busy.has(directory)) {
        return { ok: false, reason: "error", output: "Another git action is still running here." }
      }
      busy.add(directory)
      try {
        return await activity.record(directory, "review", () => reviewCheckout(directory, runID, repo, number))
      } finally {
        busy.delete(directory)
      }
    },
  }) satisfies Partial<TypedHandlers>
