import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { realpath } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from "node:path"
import { Plugin } from "@opencode/plugin"
import { branchPullRequests } from "./github/branch-prs"
import {
  commentPullRequest,
  commentPullRequestLines,
  deleteComment,
  editComment,
  setCommentTask,
  replyReviewThread,
  resolveReviewThread,
} from "./github/comments"
import { olderConversation, earlierThreadComments } from "./github/conversation"
import {
  approvePullRequest,
  markPullRequestReady,
  updatePullRequestBranch,
  mergePullRequest,
  commitSuggestion,
  setPullRequestState,
  requestChanges,
  rerunChecks,
} from "./github/pr-actions"
import { pullRequestDetails } from "./github/pr-details"
import { pullRequestFilePatches, pullRequestViewedFiles, setFileViewed } from "./github/pr-files"
import { pullRequestList, pullRequests, pullRequestsByRef, pullRequestStatuses } from "./github/pr-lists"
import { folderRepos, remotesOf, repoOf, reviewBranchName } from "./github/repos"
import { reviewPullRequest, searchReviewPullRequests } from "./github/review-search"
import {
  applyPatch,
  branchCommits,
  commitChanges,
  commitPromptContext,
  discardAll,
  fetchPullRequest,
  fileDiff,
  fileImage,
  checkMergeCheckout,
  listChanges,
  operationInProgress,
  pushArgs,
  rangeFiles,
  revert,
  stage,
  unstage,
} from "./changes"
import {
  linearAuth,
  linearAvailable,
  linearSignIn,
  linearSignInCancel,
  linearSignInComplete,
  linearSignInStatus,
  linearSprint,
  linearTeams,
} from "./linear"
import { DEFAULT_COMMIT_INSTRUCTIONS } from "./prompts"
import { installQuickAction, quickActionStatus, readClipboard } from "./quick-action"
import { readSessionText, searchSessionText } from "./session-search"
import {
  type AgentPr,
  type ConversationCursors,
  type DiffMode,
  type GitBranch,
  type GitCheck,
  type GitResult,
  GIT_STATE_BATCH_SIZE,
  GIT_STATUS_PRIORITY,
  Loom,
  type RepoHealth,
  type ReviewCheckout,
  type SprintPullRequests,
  type SprintTicket,
} from "./rpc"
import { capture, GIT_ENV, NETWORK_TIMEOUT_MS, readGitInfo } from "./git/run"
import {
  type BaseHint,
  checkGitStatus,
  compareBase,
  compareFork,
  parseStatus,
  readWatcher,
  worktreeHome,
} from "./git/status"
import {
  AUTH_FAILURE,
  commonDir,
  FETCH_PERIOD_MS,
  fetchDisabled,
  fetching,
  fetchRepo,
  foldersByRepo,
  lastFetch,
  MIN_FETCH_PERIOD_MS,
} from "./git/fetch"
import {
  checkingHealth,
  HEALTH_PERIOD_MS,
  HEALTH_RETRY_MS,
  healthRetryAt,
  healthWarnings,
  lastHealth,
  noteWarnings,
  readRepoHealth,
} from "./git/health"
import {
  AGENT_PR_PREFIX,
  AGENT_PR_SESSIONS_KEPT,
  AGENT_PRS_PER_SESSION,
  CREATE_PR_TOOL,
  CREATED_SLACK_MS,
  currentBranchPr,
  GH_PR_CREATE,
  MAX_SESSION_DEPTH,
  parsePrReference,
  PR_URL,
  PR_WATCH_DELAYS_MS,
  prExists,
  resultText,
} from "./server/agent-prs"
import { MAX_DIRECTORIES } from "./server/limits"

const MAX_REMOTE_BRANCHES = 2_000

export default Plugin.define({
  // Kept from the plugin's first name: the app keys saved settings and panel tabs by this id.
  id: "opencode-worktree-sidebar",
  async setup(ctx) {
    const busy = new Set<string>()
    // Staging changes for one folder run in click order, so quick toggles never race for git's index lock.
    const queues = new Map<string, Promise<unknown>>()
    const queued = <T>(directory: string, task: () => Promise<T>): Promise<T> => {
      const next = (queues.get(directory) ?? Promise.resolve()).then(task, task)
      queues.set(
        directory,
        next.catch(() => undefined),
      )
      return next
    }
    const mutate = (directory: string, task: () => Promise<GitResult>) =>
      isAbsolute(directory)
        ? queued(directory, task).then((result) => {
            void registration.events.emit("changed", { directory })
            return result
          })
        : Promise.resolve({ ok: false, output: "Not an absolute path." })

    const registration = await ctx.rpc.register(Loom, {
      gitInfo: (_input, context) => readGitInfo(context.signal),
      gitState: async (input, context) => {
        const {
          directories,
          bases = [],
          priorities = {},
          requestID,
          fresh = false,
          refreshWatcher = false,
        } = input as {
          directories: string[]
          bases?: BaseHint[]
          priorities?: Record<string, number>
          requestID?: string
          fresh?: boolean
          refreshWatcher?: boolean
        }
        const unique = [...new Set(directories)]
          .filter((directory) => isAbsolute(directory))
          .slice(0, GIT_STATE_BATCH_SIZE)
        const priority = (directory: string) => priorities[directory] ?? GIT_STATUS_PRIORITY.idle
        const hints = new Map(bases.map((hint) => [hint.directory, hint]))
        const results = await Promise.all(
          [...unique]
            .sort((a, b) => priority(b) - priority(a))
            .map(async (directory) => {
              const hint = hints.get(directory)
              const key = JSON.stringify([directory, hint?.branch, hint?.base, hint?.head, refreshWatcher])
              const result = await checkGitStatus(
                directory,
                key,
                priority(directory),
                fresh,
                context.signal,
                async (signal) => {
                  const start = performance.now()
                  const output = await capture(
                    directory,
                    ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=normal"],
                    signal,
                  )
                  const check: GitCheck = {
                    directory,
                    durationMs: Math.round(performance.now() - start),
                    checkedAt: Date.now(),
                  }
                  if (signal.aborted) return
                  if (output === undefined) return { check }
                  check.watcher = await readWatcher(directory, signal, refreshWatcher)
                  if (signal.aborted) return
                  const status = parseStatus(directory, output, check.watcher.config === "configured")
                  const state = await compareBase(await compareFork(status, hint, signal), hint, signal)
                  return { check, state }
                },
              )
              if (requestID && !context.signal.aborted) {
                void registration.events
                  .emit("gitStateChecked", {
                    requestID,
                    directory,
                    ...(result?.state ? { state: result.state } : {}),
                    ...(result ? { check: result.check } : {}),
                  })
                  .catch(() => undefined)
              }
              return [directory, result] as const
            }),
        )
        const byDirectory = new Map(results)
        return {
          states: unique.flatMap((directory) => byDirectory.get(directory)?.state ?? []),
          checks: unique.flatMap((directory) => byDirectory.get(directory)?.check ?? []),
        }
      },

      gitBranches: async (input, context) => {
        const { directory } = input as { directory: string }
        const [current, locals, remotes, remoteHead, dirs, reflog] = await Promise.all([
          capture(directory, ["branch", "--show-current"], context.signal),
          capture(
            directory,
            ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%00%(worktreepath)", "refs/heads"],
            context.signal,
          ),
          capture(
            directory,
            ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes"],
            context.signal,
          ),
          capture(directory, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], context.signal),
          capture(
            directory,
            ["rev-parse", "--absolute-git-dir", "--path-format=absolute", "--git-common-dir", "--show-toplevel"],
            context.signal,
          ),
          capture(directory, ["reflog", "--format=%gs", "HEAD"], context.signal),
        ])
        const branches: GitBranch[] = []
        for (const line of (locals ?? "").split("\n")) {
          if (!line) continue
          const [name, worktree] = line.split("\0")
          branches.push({ name, remote: false, ...(worktree ? { worktree } : {}) })
        }
        const remoteNames = (remotes ?? "")
          .split("\n")
          .filter((name) => name.includes("/") && !name.endsWith("/HEAD"))
          .slice(0, MAX_REMOTE_BRANCHES)
        for (const name of remoteNames) branches.push({ name, remote: true })
        const head = current?.trim()
        const defaultBranch = remoteHead?.trim().replace(/^origin\//, "")
        const [gitDir, commonDir, top] = (dirs ?? "").trim().split("\n")
        const main = commonDir && basename(commonDir) === ".git" ? basename(dirname(commonDir)) : undefined
        const home =
          gitDir && commonDir && top && gitDir !== commonDir
            ? worktreeHome(reflog ?? "", head, branches, { top, main })
            : undefined
        return {
          branches,
          ...(head ? { current: head } : {}),
          ...(defaultBranch ? { defaultBranch } : {}),
          ...(home ? { home } : {}),
        }
      },

      gitChanges: (input, context) => {
        const { directory, since } = input as { directory: string; since?: string }
        if (!isAbsolute(directory)) throw new Error("Not an absolute path.")
        return listChanges(directory, context.signal, since)
      },

      gitCommits: (input, context) => {
        const { directory, base, baseSha, head } = input as {
          directory: string
          base?: string
          baseSha?: string
          head?: string
        }
        if (!isAbsolute(directory)) throw new Error("Not an absolute path.")
        return branchCommits(directory, context.signal, base, baseSha, head)
      },

      gitFetchPr: async (input) => {
        const { directory, repo, ...pr } = input as {
          directory: string
          repo: string
          number: number
          headSha?: string
          base?: string
          baseSha?: string
        }
        if (!isAbsolute(directory)) return { ok: false, reason: "error", output: "Not an absolute path." }
        // A fork's clone usually has the PR's repo as `upstream` rather than `origin`.
        const remote = (await remotesOf(directory)).find((item) => item.repo.toLowerCase() === repo.toLowerCase())
        if (!remote) return { ok: false, reason: "mismatch", output: (await repoOf(directory)) ?? "" }
        const fetched = await fetchPullRequest(directory, { ...pr, remote: remote.name })
        return fetched.ok ? fetched : { ...fetched, reason: "error" }
      },

      gitRangeFiles: async (input, context) => {
        const { directory, from, to } = input as { directory: string; from: string; to: string }
        if (!isAbsolute(directory)) throw new Error("Not an absolute path.")
        return rangeFiles(directory, from, to, context.signal)
      },

      gitCompare: async (input, context) => {
        const { directory, sha } = input as { directory: string; sha: string }
        if (!isAbsolute(directory) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) return {}
        const output = await capture(
          directory,
          ["rev-list", "--left-right", "--count", `HEAD...${sha}`],
          context.signal,
        )
        const match = /^(\d+)\s+(\d+)$/.exec(output?.trim() ?? "")
        return match ? { ahead: Number(match[1]), behind: Number(match[2]) } : {}
      },

      gitFileDiff: (input, context) => {
        const value = input as {
          directory: string
          path: string
          oldPath?: string
          mode: DiffMode
          untracked: boolean
          ignoreWhitespace?: boolean
          from?: string
          to?: string
        }
        if (!isAbsolute(value.directory)) throw new Error("Not an absolute path.")
        return fileDiff(value, context.signal)
      },

      gitFileImage: (input, context) => {
        const value = input as {
          directory: string
          path: string
          oldPath?: string
          mode: DiffMode
          untracked: boolean
          from?: string
          to?: string
        }
        if (!isAbsolute(value.directory)) throw new Error("Not an absolute path.")
        return fileImage(value, context.signal)
      },

      gitStage: (input) => {
        const { directory, paths } = input as { directory: string; paths: string[] }
        return mutate(directory, () => stage(directory, paths))
      },

      gitUnstage: (input) => {
        const { directory, paths } = input as { directory: string; paths: string[] }
        return mutate(directory, () => unstage(directory, paths))
      },

      gitRevert: (input) => {
        const { directory, tracked, untracked } = input as { directory: string; tracked: string[]; untracked: string[] }
        return mutate(directory, () => revert(directory, tracked, untracked))
      },

      gitDiscardAll: (input) => {
        const { directory } = input as { directory: string }
        return mutate(directory, async () => {
          if (busy.has(directory)) return { ok: false, output: "Another git action is still running here." }
          return discardAll(directory, `Loom discard in ${basename(directory)} (${randomUUID()})`)
        })
      },

      gitApplyPatch: (input) => {
        const { directory, patch, target } = input as {
          directory: string
          patch: string
          target: "stage" | "unstage" | "discard"
        }
        return mutate(directory, () => applyPatch(directory, patch, target))
      },

      gitCommit: async (input) => {
        const { directory, message, push } = input as { directory: string; message: string; push?: boolean }
        if (!isAbsolute(directory))
          return { ok: false, committed: false, pushed: false, output: "Not an absolute path." }
        const res = await queued(directory, () => commitChanges(directory, message, !!push))
        void noteWarnings(directory, res.output)
        if (res.committed) void registration.events.emit("changed", { directory })
        if (res.pushed) await resumeFetching(directory, false)
        return res
      },

      quickActionStatus: () => quickActionStatus(),
      installQuickAction: () => installQuickAction(),
      readClipboard: () => readClipboard(),

      polishText: async (input, context) => {
        const { text, kind, instructions } = input as { text: string; kind: string; instructions: string }
        const prompt = [
          instructions,
          kind === "commit" ? "Keep the commit subject and body structure. Aim for a subject under 72 characters." : "",
          "Edit only the supplied text, which may be a fragment. Return only the edited text, without a wrapper.",
          `Text to edit (JSON string): ${JSON.stringify(text)}`,
        ].join("\n")
        const result = await ctx.experimental.generate.text({ prompt }, { signal: context.signal })
        if (!result.text.trim()) throw new Error("Model returned no text.")
        return result.text
      },

      gitDraftCommit: async (input, context) => {
        const { directory, instructions } = input as { directory: string; instructions?: string }
        if (!isAbsolute(directory)) return { ok: false, message: "", output: "Not an absolute path." }
        const info = await commitPromptContext(directory, context.signal)
        if (!info) return { ok: false, message: "", output: "No changes to summarize." }
        const prompt = [
          instructions?.trim() || DEFAULT_COMMIT_INSTRUCTIONS,
          info.recent ? `\nRecent commit subjects:\n${info.recent}` : "",
          info.stat ? `\nChanged files (${info.scope}):\n${info.stat}` : "",
          info.diff ? `\nDiff:\n${info.diff}` : "",
        ]
          .filter(Boolean)
          .join("\n")
        try {
          const generated = await ctx.experimental.generate.text({ prompt })
          const cleaned = generated.text
            .trim()
            .replace(/^```[^\n]*\n?/, "")
            .replace(/\n?```$/, "")
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
          if (!cleaned) return { ok: false, message: "", output: "Model returned an empty commit message." }
          return { ok: true, message: cleaned, output: "" }
        } catch (cause: unknown) {
          return {
            ok: false,
            message: "",
            output: cause instanceof Error ? cause.message : String(cause),
          }
        }
      },

      gitMergeBase: async (input) => {
        const { directory, runID, branch, base, stash, rebase } = input as {
          directory: string
          branch: string
          base: string
          runID: string
          stash: boolean
          rebase?: boolean
        }
        return mutate(directory, async () => {
          if (busy.has(directory)) return { ok: false, output: "error: Another git action is still running here." }
          busy.add(directory)
          try {
            const repo = await commonDir(directory)
            if (!repo) return { ok: false, output: "error: Couldn't identify the repository." }
            // Stash selectors are shared by linked worktrees.
            return await queued(`stash:${repo}`, () => mergeBase(directory, runID, branch, base, stash, !!rebase))
          } finally {
            busy.delete(directory)
          }
        })
      },
      gitPull: async (input) => {
        const { directory, runID, stash } = input as { directory: string; runID: string; stash?: boolean }
        if (!stash) {
          const result = await run(directory, runID, ["pull", "--progress"])
          void registration.events.emit("changed", { directory })
          if (result.ok) await resumeFetching(directory, true)
          return result
        }
        const result: GitResult = await mutate(directory, async () => {
          if (busy.has(directory)) return { ok: false, output: "error: Another git action is still running here." }
          busy.add(directory)
          try {
            const repo = await commonDir(directory)
            if (!repo) return { ok: false, output: "error: Couldn't identify the repository." }
            // Stash selectors are shared by linked worktrees.
            return await queued(`stash:${repo}`, () => pullStashed(directory, runID))
          } finally {
            busy.delete(directory)
          }
        })
        if (result.ok || result.mergeStep === "reapply") await resumeFetching(directory, true)
        return result
      },

      gitPush: async (input) => {
        const { directory, runID } = input as { directory: string; runID: string }
        const result = await run(directory, runID, [...(await pushArgs(directory)), "--progress"])
        void registration.events.emit("changed", { directory })
        if (result.ok) await resumeFetching(directory, false)
        return result
      },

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

      sessionTextSearch: (input) => {
        const { query, scope } = input as { query: string; scope?: "all" | "project" }
        return searchSessionText(ctx, query, scope === "project" ? "project" : "all")
      },

      sessionTextRead: (input) => {
        const { sessionID, messageID } = input as { sessionID: string; messageID: string }
        return readSessionText(ctx, sessionID, messageID)
      },

      linearAvailable: async () => ({ available: await linearAvailable(ctx) }),

      linearTeams: (input) => linearTeams(ctx, !!(input as { fresh?: boolean }).fresh),

      linearAuth: () => linearAuth(ctx),

      linearSignIn: () => linearSignIn(ctx),

      linearSignInStatus: (input) => linearSignInStatus(ctx, (input as { attemptID: string }).attemptID),

      linearSignInComplete: async (input) => {
        const { attemptID, code } = input as { attemptID: string; code: string }
        try {
          await linearSignInComplete(ctx, attemptID, code.trim())
          return { ok: true, output: "" }
        } catch (error) {
          return { ok: false, output: error instanceof Error ? error.message : String(error) }
        }
      },

      linearSignInCancel: async (input) => {
        await linearSignInCancel(ctx, (input as { attemptID: string }).attemptID)
        return {}
      },

      // Linear's tickets come from the shared cache in linear.ts; their PRs are looked up fresh, since their review
      // state and checks are what the list is for.
      linearSprintPrs: async (input): Promise<SprintPullRequests> => {
        const { directories, force, hiddenTeams, poll } = input as {
          directories: string[]
          force?: boolean
          hiddenTeams?: string[]
          poll?: boolean
        }
        const [sprint, { folders }] = await Promise.all([
          linearSprint(ctx, !!force, hiddenTeams ?? [], !!poll),
          folderRepos(directories.filter((directory) => isAbsolute(directory)).slice(0, MAX_DIRECTORIES)),
        ])
        if (sprint.status !== "ok")
          return { status: sprint.status, message: sprint.message, cycles: [], tickets: [], folders }
        // Polls while the list fills in reuse the PRs looked up a moment ago, so only newly found ones go to GitHub.
        const found = await pullRequestsByRef(
          sprint.tickets.flatMap((ticket) => ticket.prs),
          !!poll,
        )
        if (found.status !== "ok")
          return {
            status: found.status,
            message: found.message,
            cycles: sprint.cycles,
            tickets: [],
            folders,
            at: sprint.at,
            ...(sprint.refreshing ? { refreshing: true } : {}),
          }
        const byKey = new Map(found.prs.map((pr) => [`${pr.repo.toLowerCase()}#${pr.number}`, pr]))
        const tickets: SprintTicket[] = sprint.tickets.flatMap((ticket) => {
          // Only open PRs are listed; a ticket whose PRs are all merged or closed drops out.
          const prs = ticket.prs.flatMap((ref) => {
            const pr = byKey.get(`${ref.repo.toLowerCase()}#${ref.number}`)
            return pr?.state === "open" ? [pr] : []
          })
          return prs.length > 0 ? [{ ...ticket, prs }] : []
        })
        return {
          status: "ok",
          cycles: sprint.cycles,
          tickets,
          folders,
          at: sprint.at,
          ...(sprint.refreshing ? { refreshing: true } : {}),
          ...(sprint.refreshError ? { refreshError: sprint.refreshError } : {}),
        }
      },

      githubPullRequestStatuses: (input) => {
        const { ids, merge } = input as { ids: string[]; merge?: boolean }
        return pullRequestStatuses(ids, merge)
      },

      githubBranchPullRequests: (input) => {
        const { folders } = input as { folders: { directory: string; branch: string }[] }
        return branchPullRequests(folders.filter((item) => isAbsolute(item.directory)).slice(0, MAX_DIRECTORIES))
      },

      // Starts fetching the repositories behind these folders that are due and answers at once, so a slow remote doesn't
      // hold one of the window's few connections. Each repository's folders are reported in a `fetched` event as soon
      // as its own fetch succeeds; `fetched` in the answer stays empty.
      gitFetch: async (input) => {
        const { directories, periodMs } = input as { directories: string[]; periodMs?: number }
        const period = Math.max(MIN_FETCH_PERIOD_MS, periodMs ?? FETCH_PERIOD_MS)
        const repos = await foldersByRepo(directories)
        const now = Date.now()
        const due = [...repos].filter(
          ([repo, folders]) =>
            !fetching.has(repo) &&
            !fetchDisabled.has(repo) &&
            now - (lastFetch.get(repo) ?? 0) >= period &&
            !folders.some((folder) => busy.has(folder)),
        )
        for (const [repo, folders] of due) {
          fetching.add(repo)
          lastFetch.set(repo, now)
          void fetchRepo(folders[0])
            .then(async (result) => {
              void noteWarnings(folders[0], result.output)
              if (!result.ok && AUTH_FAILURE.test(result.output)) fetchDisabled.add(repo)
              if (result.ok) await registration.events.emit("fetched", { directories: folders })
            })
            .catch(() => undefined)
            .finally(() => fetching.delete(repo))
        }
        return { fetched: [] }
      },

      // Reads the health of the repositories behind these folders that are due; returns one entry per checked repo.
      gitHealth: async (input) => {
        const { directories, branches, stashes, fresh } = input as {
          directories: string[]
          branches: number
          stashes: number
          fresh?: boolean
        }
        const repos = await foldersByRepo(directories)
        const now = Date.now()
        const due = [...repos].filter(([repo]) => {
          if (checkingHealth.has(repo)) return false
          if (fresh) return true
          if ((healthRetryAt.get(repo) ?? 0) > now) return false
          return !!healthWarnings.get(repo)?.pending || now - (lastHealth.get(repo) ?? 0) >= HEALTH_PERIOD_MS
        })
        const checked = await Promise.all(
          due.map(async ([repo, folders]) => {
            checkingHealth.add(repo)
            lastHealth.set(repo, now)
            try {
              const home = basename(repo) === ".git" ? dirname(repo) : undefined
              const directory = folders.find((folder) => folder === home) ?? folders[0]!
              const health = await readRepoHealth(repo, directory, { branches, stashes })
              if (health) healthRetryAt.delete(repo)
              else {
                lastHealth.delete(repo)
                healthRetryAt.set(repo, Date.now() + HEALTH_RETRY_MS)
              }
              return health
            } finally {
              checkingHealth.delete(repo)
            }
          }),
        )
        return { repos: checked.filter((health): health is RepoHealth => !!health) }
      },

      gitSwitch: async (input) => {
        const { directory, runID, branch, remote, stash } = input as {
          directory: string
          runID: string
          branch: string
          remote: boolean
          stash?: boolean
        }
        if (!stash) {
          const result = await run(directory, runID, await switchArgs(directory, branch, remote))
          void registration.events.emit("changed", { directory })
          return result
        }
        return mutate(directory, async () => {
          if (busy.has(directory)) return { ok: false, output: "error: Another git action is still running here." }
          busy.add(directory)
          try {
            const repo = await commonDir(directory)
            if (!repo) return { ok: false, output: "error: Couldn't identify the repository." }
            // Stash selectors are shared by linked worktrees.
            return await queued(`stash:${repo}`, () => switchStashed(directory, runID, branch, remote))
          } finally {
            busy.delete(directory)
          }
        })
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

      agentPrs: async (input) => {
        const { sessionIDs } = input as { sessionIDs: string[] }
        const prs: Record<string, AgentPr[]> = {}
        await Promise.all(
          [...new Set(sessionIDs)].slice(0, MAX_DIRECTORIES).map(async (sessionID) => {
            const offers = await storedOffers(sessionID)
            if (offers.length > 0) prs[sessionID] = offers
          }),
        )
        return { prs }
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
    })

    // A manual pull or push that worked proves the credentials, so background fetching may try again; a pull also
    // just fetched, so the next background fetch waits a full period.
    const resumeFetching = async (directory: string, fetched: boolean) => {
      const repo = await commonDir(directory)
      if (!repo) return
      fetchDisabled.delete(repo)
      if (fetched) lastFetch.set(repo, Date.now())
    }

    // A subagent's session has no tab of its own, so its pull requests belong to the session the user started.
    const rootSession = async (sessionID: string) => {
      let id = sessionID
      for (let depth = 0; depth < MAX_SESSION_DEPTH; depth++) {
        const parent = await ctx.session
          .get({ sessionID: id })
          .then((session) => session.parentID)
          .catch(() => undefined)
        if (!parent) break
        id = parent
      }
      return id
    }

    // Each session's recent offers are stored so a window that missed the live event (closed, still connecting, or
    // without the session's tab) can still act on them later. A PR offered again replaces its earlier offer.
    const storedOffers = async (sessionID: string) =>
      ((await ctx.storage.get(`${AGENT_PR_PREFIX}${sessionID}`)) as { prs?: AgentPr[] } | undefined)?.prs ?? []
    const showPr = async (sessionID: string, pr: { repo: string; number: number }, auto: boolean) => {
      const root = await rootSession(sessionID)
      const offer: AgentPr = { repo: pr.repo, number: pr.number, auto, at: Date.now() }
      const key = `${AGENT_PR_PREFIX}${root}`
      const fresh = await queued(key, async () => {
        const stored = await storedOffers(root)
        const same = (item: AgentPr) =>
          item.repo.toLowerCase() === offer.repo.toLowerCase() && item.number === offer.number
        // Noticing a PR the session already has, e.g. from a retried `gh pr create`, must not bring back a pill the
        // user dismissed. Asking to show it always offers it again.
        if (auto && stored.some(same)) return false
        const kept = stored.filter((item) => !same(item))
        await ctx.storage.set(key, { prs: [...kept, offer].slice(-AGENT_PRS_PER_SESSION), at: offer.at })
        return true
      })
      if (!fresh) return
      await registration.events.emit("openPr", { sessionID: root, ...offer })
      void pruneAgentPrs()
    }

    const pruneAgentPrs = async () => {
      const page = await ctx.storage.scan({ prefix: AGENT_PR_PREFIX, limit: 1_000 })
      if (page.entries.length <= AGENT_PR_SESSIONS_KEPT) return
      const at = (value: unknown) => (value as { at?: number } | undefined)?.at ?? 0
      const oldest = [...page.entries]
        .sort((a, b) => at(a.value) - at(b.value))
        .slice(0, page.entries.length - AGENT_PR_SESSIONS_KEPT)
      await Promise.all(oldest.map((entry) => ctx.storage.remove(entry.key)))
    }

    // `gh pr create --web`, or one run in the background, prints no PR link when the tool call ends. Asks `gh` a few
    // times for the PR of the branch checked out where the command ran, and offers it once one that new exists.
    const watchTimers = new Set<ReturnType<typeof setTimeout>>()
    const watchForPr = async (sessionID: string, workdir: string | undefined, since: number) => {
      const session = await ctx.session.get({ sessionID }).catch(() => undefined)
      const base = session?.location.directory
      const directory = workdir && isAbsolute(workdir) ? workdir : base && resolvePath(base, workdir ?? ".")
      if (!directory) return
      const check = async (attempt: number) => {
        const found = await currentBranchPr(directory)
        if (found && found.created >= since - CREATED_SLACK_MS) return void showPr(sessionID, found, true)
        const delay = PR_WATCH_DELAYS_MS[attempt + 1]
        if (delay === undefined) return
        const timer = setTimeout(() => {
          watchTimers.delete(timer)
          void check(attempt + 1)
        }, delay)
        watchTimers.add(timer)
      }
      const timer = setTimeout(() => {
        watchTimers.delete(timer)
        void check(0)
      }, PR_WATCH_DELAYS_MS[0])
      watchTimers.add(timer)
    }

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "show_pull_request",
        description:
          "Opens a GitHub pull request in the PR panel beside this session in OpenCode Desktop, so the user can follow its checks, reviews and comments. Call it after creating or pushing to a pull request, or when the user asks to see one.",
        input: {
          type: "object",
          properties: {
            pullRequest: {
              type: "string",
              description: "The pull request's URL, or owner/repo#number.",
            },
          },
          required: ["pullRequest"],
          additionalProperties: false,
        },
        options: { codemode: false },
        execute: async (input, context) => {
          const pr = parsePrReference((input as { pullRequest: string }).pullRequest)
          if (!pr) return { content: "Expected a GitHub pull request URL or owner/repo#number." }
          if ((await prExists(pr)) === false) {
            return { content: `${pr.repo}#${pr.number} isn't a pull request (it may be an issue, or not exist).` }
          }
          await showPr(context.sessionID, pr, false)
          return {
            content: `Added ${pr.repo}#${pr.number} as a PR tab beside this session. If OpenCode Desktop isn't open, the tab appears when the user opens this session there.`,
          }
        },
      })
    })

    // Offers pull requests the agent creates through `gh` or a GitHub MCP tool, without being asked.
    const started = new Map<string, number>()
    await ctx.tool.hook("execute.before", (event) => {
      // Interrupted calls never reach execute.after.
      if (started.size > 1_000) started.clear()
      started.set(event.id, Date.now())
    })
    await ctx.tool.hook("execute.after", (event) => {
      const since = started.get(event.id) ?? Date.now()
      started.delete(event.id)
      const input = event.input as { command?: unknown; workdir?: unknown } | undefined
      if ((event.tool === "shell" || event.tool === "bash") && typeof input?.command === "string") {
        if (!GH_PR_CREATE.test(input.command)) return
        // `gh pr create` prints the new PR's URL last. When it refuses a duplicate it fails, printing the existing
        // PR's URL, so a failed call is read too; a failure without a URL created nothing to watch for.
        const text = event.status === "completed" ? resultText(event.result) : event.error.message
        const urls = text.match(new RegExp(PR_URL.source, "gi"))
        const pr = urls ? parsePrReference(urls[urls.length - 1]!) : undefined
        if (pr) return void showPr(event.sessionID, pr, true)
        if (event.status !== "completed") return
        return void watchForPr(event.sessionID, typeof input.workdir === "string" ? input.workdir : undefined, since)
      }
      if (event.status !== "completed" || !CREATE_PR_TOOL.test(event.tool)) return
      const pr = parsePrReference(resultText(event.result))
      if (pr) void showPr(event.sessionID, pr, true)
    })

    const emit = (runID: string, text: string) => void registration.events.emit("output", { runID, text })

    // Runs a command in `directory`, streaming its output to the run's progress dialog.
    const stream = (directory: string, runID: string, command: "git" | "gh", args: string[]) =>
      new Promise<GitResult>((resolve) => {
        let output = ""
        const child =
          command === "git"
            ? spawn("git", ["-C", directory, ...args], { env: GIT_ENV })
            : spawn("gh", args, { cwd: directory, env: { ...GIT_ENV, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } })
        const timer = setTimeout(() => child.kill(), NETWORK_TIMEOUT_MS)
        const onData = (chunk: Buffer) => {
          const text = chunk.toString()
          output += text
          emit(runID, text)
        }
        child.stdout.on("data", onData)
        child.stderr.on("data", onData)
        const finish = (ok: boolean, extra?: string) => {
          clearTimeout(timer)
          if (command === "git") void noteWarnings(directory, output)
          resolve({ ok, output: extra ? `${output}${extra}` : output })
        }
        child.on("error", (error) =>
          finish(
            false,
            (error as NodeJS.ErrnoException).code === "ENOENT"
              ? `\n${command} is not installed or not on the PATH.`
              : `\n${error.message}`,
          ),
        )
        child.on("close", (code, signal) => finish(code === 0, signal ? `\nStopped (${signal}).` : undefined))
      })

    const run = async (directory: string, runID: string, args: string[]): Promise<GitResult> => {
      if (!isAbsolute(directory)) return { ok: false, output: "Not an absolute path." }
      if (busy.has(directory)) return { ok: false, output: "Another git action is still running here." }
      busy.add(directory)
      try {
        return await stream(directory, runID, "git", args)
      } finally {
        busy.delete(directory)
      }
    }

    // Stashes all local changes, untracked included, under `message` and returns the stash commit. Stash positions are
    // shared with other worktrees, so the stash is found by its unique message rather than as stash@{0}.
    // git can't stash some changes, such as a nested repository or a submodule's edits. Then nothing goes ahead: what was
    // stashed is put back so the folder is as it was, and the stash is only handed on as a backup if that fails.
    const stashAll = async (
      directory: string,
      message: string,
      step: (...args: string[]) => Promise<boolean>,
    ): Promise<string | { error: string; stashBackup?: string }> => {
      const read = (...args: string[]) => capture(directory, args)
      const operation = await operationInProgress(directory)
      if (operation) return { error: `error: Finish or abort the ${operation} first.` }
      if (!(await step("stash", "push", "--include-untracked", "-m", message))) return { error: "" }
      const list = await read("stash", "list", "--format=%H%x09%gs")
      const saved = list
        ?.split("\n")
        .find((line) => line.endsWith(`: ${message}`))
        ?.split("\t")[0]
      const left = await read("status", "--porcelain", "--untracked-files=normal")
      if (saved && left === "") return saved
      const paths = (left ?? "")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.slice(3))
      const unstashable = `error: git can't stash ${paths.length > 0 ? paths.join(", ") : "every change"}, so nothing else was done.`
      if (!saved) return { error: unstashable }
      if (await step("stash", "apply", "--index", saved))
        return { error: `${unstashable} Local changes are back in place.` }
      return {
        error: `${unstashable} Couldn't put the other local changes back; stash ${saved} (${message}) holds them.`,
        stashBackup: saved,
      }
    }

    const switchArgs = async (directory: string, branch: string, remote: boolean) => {
      if (!remote) return ["switch", branch]
      // A remote branch switches to its local counterpart, creating a tracking branch the first time.
      const local = branch.slice(branch.indexOf("/") + 1)
      const exists = await capture(directory, ["show-ref", "--verify", "--quiet", `refs/heads/${local}`])
      return exists === undefined ? ["switch", "--track", branch] : ["switch", local]
    }

    const switchStashed = async (directory: string, runID: string, branch: string, remote: boolean) => {
      const args = await switchArgs(directory, branch, remote)
      const status = await capture(directory, ["status", "--porcelain", "--untracked-files=normal"])
      if (status === undefined) return { ok: false, output: "error: Couldn't read git status." }
      if (!status) return stream(directory, runID, "git", args)
      const message = `Loom switch to ${args.at(-1)} (${randomUUID()})`
      let output = ""
      const step = async (...args: string[]) => {
        const result = await stream(directory, runID, "git", args)
        output += result.output + "\n"
        return result.ok
      }
      const saved = await stashAll(directory, message, step)
      if (typeof saved !== "string")
        return { ok: false, output: output + saved.error, ...(saved.stashBackup && { stashBackup: saved.stashBackup }) }
      if (!(await step(...args))) {
        // Still on the original branch, so the changes go back where they came from.
        if (await step("stash", "apply", "--index", saved)) return { ok: false, output }
        return {
          ok: false,
          output: `${output}error: Couldn't switch or restore local changes. Stash ${saved} (${message}) is preserved.`,
          stashBackup: saved,
        }
      }
      if (!(await step("stash", "apply", "--index", saved)))
        return {
          ok: false,
          output: `${output}error: Switched, but couldn't reapply local changes. Stash ${saved} (${message}) is preserved.`,
          mergeStep: "reapply" as const,
          stashBackup: saved,
        }
      return {
        ok: true,
        output: `${output}Reapplied local changes. Backup kept in stash ${saved} (${message}).`,
        stashBackup: saved,
      }
    }

    const pullStashed = async (directory: string, runID: string): Promise<GitResult> => {
      const status = await capture(directory, ["status", "--porcelain", "--untracked-files=normal"])
      if (status === undefined) return { ok: false, output: "error: Couldn't read git status." }
      if (!status) return stream(directory, runID, "git", ["pull", "--progress"])
      const before = (await capture(directory, ["rev-parse", "--verify", "HEAD"]))?.trim()
      if (!before) return { ok: false, output: "error: Couldn't read HEAD." }
      const message = `Loom pull (${randomUUID()})`
      let output = ""
      const step = async (...args: string[]) => {
        const result = await stream(directory, runID, "git", args)
        output += result.output + "\n"
        return result.ok
      }
      const saved = await stashAll(directory, message, step)
      if (typeof saved !== "string")
        return { ok: false, output: output + saved.error, ...(saved.stashBackup && { stashBackup: saved.stashBackup }) }
      if (!(await step("pull", "--progress"))) {
        // A pull that stopped before touching the branch, like a failed fetch, puts the changes back where they were.
        const head = (await capture(directory, ["rev-parse", "--verify", "HEAD"]))?.trim()
        if (head === before && !(await operationInProgress(directory))) {
          if (await step("stash", "apply", "--index", saved)) return { ok: false, output }
          return {
            ok: false,
            output: `${output}error: Couldn't pull or restore local changes. Stash ${saved} (${message}) is preserved.`,
            stashBackup: saved,
          }
        }
        return {
          ok: false,
          output: `${output}\nLocal edits remain in stash ${saved} (${message}).`,
          mergeStep: "merge",
          stashBackup: saved,
        }
      }
      if (!(await step("stash", "apply", "--index", saved)))
        return {
          ok: false,
          output: `${output}error: Pulled, but couldn't reapply local changes. Stash ${saved} (${message}) is preserved.`,
          mergeStep: "reapply",
          stashBackup: saved,
        }
      return {
        ok: true,
        output: `${output}Reapplied local changes. Backup kept in stash ${saved} (${message}).`,
        stashBackup: saved,
      }
    }

    const mergeBase = async (
      directory: string,
      runID: string,
      branch: string,
      base: string,
      allowStash: boolean,
      rebase: boolean,
    ): Promise<GitResult> => {
      const ref = `refs/remotes/origin/${base}`
      const read = (...args: string[]) => capture(directory, args)
      const fail = (reason: string) => ({ ok: false, output: `error: ${reason}` })
      if ((await read("symbolic-ref", "-q", "HEAD"))?.trim() !== `refs/heads/${branch}`)
        return fail("The checked-out branch changed. Reopen the folder menu.")
      if (base === "HEAD" || (await read("check-ref-format", ref)) === undefined) return fail("Invalid base branch.")
      const target = (await read("show-ref", "--verify", "--hash", ref))?.trim()
      if (!target) return fail(`Couldn't find origin/${base}.`)
      const missing = await read("rev-list", "--count", `HEAD..${target}`, "--")
      if (!missing) return fail("Couldn't compare branches.")
      if (missing.trim() === "0") return { ok: true, output: "Already up to date." }
      const status = await read("status", "--porcelain", "--untracked-files=normal")
      if (status === undefined) return fail("Couldn't read git status.")
      const verb = rebase ? "rebase" : "merge"
      if (status && !allowStash) return fail(`Local changes appeared. Reopen the menu to stash, ${verb} and reapply.`)
      const message = rebase
        ? `Loom rebase ${branch} onto ${base} (${randomUUID()})`
        : `Loom merge ${base} into ${branch} (${randomUUID()})`
      let saved: string | undefined
      let output = ""
      const step = async (...args: string[]) => {
        const result = await stream(directory, runID, "git", args)
        output += result.output + "\n"
        return result.ok
      }
      if (status) {
        const stashed = await stashAll(directory, message, step)
        if (typeof stashed !== "string")
          return {
            ok: false,
            output: output + stashed.error,
            ...(stashed.stashBackup && { stashBackup: stashed.stashBackup }),
          }
        saved = stashed
      }
      const check = await checkMergeCheckout(directory, target)
      const backup = saved ? `\nLocal edits remain in stash ${saved} (${message}).` : ""
      const stopped = { ok: false, mergeStep: "merge", ...(saved && { stashBackup: saved }) } as const
      if (!check.ok) return { ...stopped, output: output + check.output + backup }
      const merged = rebase
        ? // A user's rebase.updateRefs would also move other branches stacked on this one.
          await step("-c", "rebase.updateRefs=false", "rebase", "--no-autostash", target)
        : await step(
            "merge",
            branch === base ? "--ff" : "--no-ff",
            "--no-edit",
            "--no-autostash",
            "--no-overwrite-ignore",
            "-m",
            `Merge origin/${base} into ${branch}`,
            target,
          )
      if (!merged) return { ...stopped, output: output + backup }
      if (saved) {
        if (!(await step("stash", "apply", "--index", saved)))
          return {
            ok: false,
            output: `${output}error: ${rebase ? `Rebased onto ${base}` : `Merged ${base}`}, but couldn't reapply local edits. Stash ${saved} (${message}) is preserved.`,
            mergeStep: "reapply",
            stashBackup: saved,
          }
        // Stash positions are shared with other worktrees; Git cannot drop one conditionally by object ID.
        return {
          ok: true,
          output: `${output}Reapplied local changes. Backup kept in stash ${saved} (${message}).`,
          stashBackup: saved,
        }
      }
      return { ok: true, output }
    }

    const samePath = async (a: string, b: string) => {
      const [left, right] = await Promise.all([realpath(a).catch(() => a), realpath(b).catch(() => b)])
      return left === right
    }

    // Checks a PR out in a clean folder for review: refuses uncommitted changes and branches open in other
    // worktrees, checks out with `gh` (which handles forks and unfetched branches), then fetches the PR's base so the
    // Changes panel can compare against it.
    const reviewCheckout = async (
      directory: string,
      runID: string,
      repo: string,
      number: number,
    ): Promise<ReviewCheckout> => {
      const origin = await repoOf(directory)
      if (!origin || origin.toLowerCase() !== repo.toLowerCase()) {
        return { ok: false, reason: "mismatch", output: origin ?? "" }
      }
      const status = await capture(directory, ["status", "--porcelain", "--untracked-files=normal"])
      if (status === undefined) return { ok: false, reason: "error", output: "Couldn't read git status." }
      if (status.trim()) return { ok: false, reason: "dirty", output: status.trim() }

      const info = await reviewPullRequest(repo, number)
      if (!info.ok) return { ok: false, reason: "error", output: info.message }
      const pr = info.pr
      const branch = reviewBranchName(pr.branch, info.headOwner)
      // for-each-ref also matches refs below the pattern (`a` lists `a/b`), so keep only the exact branch.
      const ref = `refs/heads/${branch}`
      const worktree = (await capture(directory, ["for-each-ref", "--format=%(refname)%00%(worktreepath)", ref]))
        ?.split("\n")
        .map((line) => line.split("\0"))
        .find(([name]) => name === ref)?.[1]
      if (worktree && !(await samePath(worktree, directory))) {
        return { ok: false, reason: "worktree", output: "", branch, worktree }
      }

      const checkout = await stream(directory, runID, "gh", [
        "pr",
        "checkout",
        String(number),
        "--repo",
        repo,
        "--branch",
        branch,
      ])
      if (!checkout.ok) return { ok: false, reason: "error", output: checkout.output, branch }
      // A missing or protected base only costs the precise comparison, so a failed fetch doesn't fail the review.
      const fetched = await stream(directory, runID, "git", [
        "fetch",
        "--quiet",
        "origin",
        `+refs/heads/${pr.base}:refs/remotes/origin/${pr.base}`,
      ])
      // Only the base was fetched, so the next background fetch still runs on schedule.
      if (fetched.ok) await resumeFetching(directory, false)
      return { ok: true, output: checkout.output, branch, base: pr.base }
    }

    return () => {
      for (const timer of watchTimers) clearTimeout(timer)
      watchTimers.clear()
    }
  },
})
