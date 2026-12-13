import { basename, dirname, isAbsolute } from "node:path"
import { pushArgs } from "../git/commits"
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
} from "../git/fetch"
import { resumeFetching } from "../git/fetch"
import {
  checkingHealth,
  HEALTH_PERIOD_MS,
  HEALTH_RETRY_MS,
  healthRetryAt,
  healthWarnings,
  lastHealth,
  noteWarnings,
  readRepoHealth,
} from "../git/health"
import { capture, readGitInfo } from "../git/run"
import {
  type BaseHint,
  checkGitStatus,
  compareBase,
  compareFork,
  parseStatus,
  readWatcher,
  worktreeHome,
} from "../git/status"
import {
  GIT_STATE_BATCH_SIZE,
  GIT_STATUS_PRIORITY,
  type GitBranch,
  type GitCheck,
  type GitResult,
  type RepoHealth,
} from "../rpc/git-types"
import type { LoomHandlers, Server } from "./context"
import type { RepoOperations } from "./repo-operations"

const MAX_REMOTE_BRANCHES = 2_000

/**
 * The Loom RPC's methods for the sidebar's folder rows: git state, branches, background fetch and repository health,
 * and pull, push, switch and merge.
 */
export const folderHandlers = (
  { busy, queued, mutate, events }: Server,
  { run, switchArgs, switchStashed, pullStashed, mergeBase }: RepoOperations,
) =>
  ({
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
                // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the watcher is read
                if (signal.aborted) return
                const status = parseStatus(directory, output, check.watcher.config === "configured")
                const state = await compareBase(await compareFork(status, hint, signal), hint, signal)
                return { check, state }
              },
            )
            if (requestID && !context.signal.aborted) {
              void events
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
      const [gitDir, commonGitDir, top] = (dirs ?? "").trim().split("\n")
      const main = commonGitDir && basename(commonGitDir) === ".git" ? basename(dirname(commonGitDir)) : undefined
      const home =
        gitDir && commonGitDir && top && gitDir !== commonGitDir
          ? worktreeHome(reflog ?? "", head, branches, { top, main })
          : undefined
      return {
        branches,
        ...(head ? { current: head } : {}),
        ...(defaultBranch ? { defaultBranch } : {}),
        ...(home ? { home } : {}),
      }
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
            if (result.ok) await events.emit("fetched", { directories: folders })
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
            const directory = folders.find((folder) => folder === home) ?? folders[0]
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

    gitPull: async (input) => {
      const { directory, runID, stash } = input as { directory: string; runID: string; stash?: boolean }
      if (!stash) {
        const result = await run(directory, runID, ["pull", "--progress"])
        void events.emit("changed", { directory })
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
      void events.emit("changed", { directory })
      if (result.ok) await resumeFetching(directory, false)
      return result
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
        void events.emit("changed", { directory })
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
  }) satisfies Partial<LoomHandlers>
