import { isAbsolute } from "node:path"
import { branchPullRequests } from "../github/branch-prs"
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
import type { ConversationCursors } from "../rpc/github-types"
import type { LoomHandlers, Server } from "./context"
import { MAX_DIRECTORIES } from "./limits"
import type { RepoOperations } from "./repo-operations"

/** The Loom RPC's GitHub methods: pull request lists, details, reviews and actions. */
export const githubHandlers = ({ busy }: Server, { reviewCheckout }: RepoOperations) =>
  ({
    githubOlderConversation: (input) => {
      const { repo, number, cursors } = input as { repo: string; number: number; cursors: ConversationCursors }
      return olderConversation(repo, number, cursors)
    },

    githubEarlierThreadComments: (input) => {
      const { threadId, cursor } = input as { threadId: string; cursor: string }
      return earlierThreadComments(threadId, cursor)
    },

    githubPullRequest: (input) => {
      const { repo, number } = input as { repo: string; number: number }
      return pullRequestDetails(repo, number)
    },

    githubResolveThread: (input) => {
      const { threadId, resolved } = input as { threadId: string; resolved: boolean }
      return resolveReviewThread(threadId, resolved)
    },

    githubReplyThread: (input) => {
      const { repo, number, replyTo, body } = input as {
        repo: string
        number: number
        replyTo: number
        body: string
      }
      return replyReviewThread(repo, number, replyTo, body)
    },

    githubSetCommentTask: (input) => setCommentTask(input as Parameters<typeof setCommentTask>[0]),

    githubEditComment: (input) => editComment(input as Parameters<typeof editComment>[0]),

    githubDeleteComment: (input) => deleteComment((input as { id: string }).id),

    githubCommitSuggestion: (input) => commitSuggestion(input as Parameters<typeof commitSuggestion>[0]),

    githubMarkReady: (input) => {
      const { prId } = input as { prId: string }
      return markPullRequestReady(prId)
    },

    githubUpdateBranch: (input) => updatePullRequestBranch(input as Parameters<typeof updatePullRequestBranch>[0]),

    githubRerunChecks: (input) => rerunChecks(input as Parameters<typeof rerunChecks>[0]),

    githubCommentLines: (input) => commentPullRequestLines(input as Parameters<typeof commentPullRequestLines>[0]),

    githubMergePullRequest: (input) => mergePullRequest(input as Parameters<typeof mergePullRequest>[0]),

    githubViewedFiles: (input) => {
      const { repo, number } = input as { repo: string; number: number }
      return pullRequestViewedFiles(repo, number)
    },

    githubPrFiles: (input) => {
      const { repo, number } = input as { repo: string; number: number }
      return pullRequestFilePatches(repo, number)
    },

    githubSetViewed: (input) => {
      const { prId, path, viewed } = input as { prId: string; path: string; viewed: boolean }
      return setFileViewed(prId, path, viewed)
    },

    githubRequestChanges: (input) => {
      const { repo, number, body } = input as { repo: string; number: number; body: string }
      return requestChanges(repo, number, body)
    },

    githubSetPullRequestState: (input) => {
      const { repo, number, state, comment } = input as {
        repo: string
        number: number
        state: "closed" | "open"
        comment?: string
      }
      return setPullRequestState(repo, number, state, comment)
    },

    githubApprovePullRequest: (input) => {
      const { repo, number } = input as { repo: string; number: number }
      return approvePullRequest(repo, number)
    },

    githubCommentPullRequest: (input) => {
      const { repo, number, body } = input as { repo: string; number: number; body: string }
      return commentPullRequest(repo, number, body)
    },

    githubPullRequests: (input) => {
      const { directories } = input as { directories: string[] }
      return pullRequests(directories.filter((directory) => isAbsolute(directory)).slice(0, MAX_DIRECTORIES))
    },

    githubPullRequestList: (input) => {
      const { directories, only } = input as { directories: string[]; only: "mine" | "requested" }
      return pullRequestList(
        directories.filter((directory) => isAbsolute(directory)).slice(0, MAX_DIRECTORIES),
        only === "requested" ? "requested" : "mine",
      )
    },

    githubPullRequestStatuses: (input) => {
      const { ids, merge } = input as { ids: string[]; merge?: boolean }
      return pullRequestStatuses(ids, merge)
    },

    githubBranchPullRequests: (input) => {
      const { folders } = input as { folders: { directory: string; branch: string }[] }
      return branchPullRequests(folders.filter((item) => isAbsolute(item.directory)).slice(0, MAX_DIRECTORIES))
    },

    githubFolderRepos: async (input) => {
      const { directories } = input as { directories: string[] }
      const repos: Record<string, string> = {}
      const remotes: Record<string, string[]> = {}
      await Promise.all(
        directories
          .filter((item) => isAbsolute(item))
          .map(async (item) => {
            const [repo, all] = await Promise.all([repoOf(item), remotesOf(item)])
            if (repo) repos[item] = repo
            if (all.length > 0) remotes[item] = all.map((remote) => remote.repo)
          }),
      )
      return { repos, remotes }
    },

    githubSearchReviewPrs: async (input) => {
      const { directory, query } = input as { directory: string; query: string }
      if (!isAbsolute(directory)) return { status: "error", message: "Not an absolute path.", items: [] }
      return searchReviewPullRequests(directory, query)
    },

    githubReviewCheckout: async (input) => {
      const { directory, runID, repo, number } = input as {
        directory: string
        runID: string
        repo: string
        number: number
      }
      if (!isAbsolute(directory)) return { ok: false, reason: "error", output: "Not an absolute path." }
      if (busy.has(directory)) {
        return { ok: false, reason: "error", output: "Another git action is still running here." }
      }
      busy.add(directory)
      try {
        return await reviewCheckout(directory, runID, repo, number)
      } finally {
        busy.delete(directory)
      }
    },
  }) satisfies Partial<LoomHandlers>
