import { randomUUID } from "node:crypto"
import { basename, isAbsolute } from "node:path"
import { branchCommits, commitChanges, commitPromptContext, fetchPullRequest, rangeFiles } from "../git/commits"
import { resumeFetching } from "../git/fetch"
import { fileDiff, fileImage } from "../git/file-diff"
import { noteWarnings } from "../git/health"
import { capture } from "../git/run"
import { applyPatch, discardAll, listChanges, revert, stage, unstage } from "../git/working-copy"
import { remotesOf, repoOf } from "../github/repos"
import { DEFAULT_COMMIT_INSTRUCTIONS } from "../prompts"
import { type DiffMode } from "../rpc/git-types"
import type { LoomHandlers, Server } from "./context"

/** The Loom RPC's methods for the Changes panel: changed files, commits and diffs, staging, and committing. */
export const changesHandlers = ({ ctx, busy, queued, mutate, events }: Server) =>
  ({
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
      const output = await capture(directory, ["rev-list", "--left-right", "--count", `HEAD...${sha}`], context.signal)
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
      if (!isAbsolute(directory)) return { ok: false, committed: false, pushed: false, output: "Not an absolute path." }
      const res = await queued(directory, () => commitChanges(directory, message, !!push))
      void noteWarnings(directory, res.output)
      if (res.committed) void events.emit("changed", { directory })
      if (res.pushed) await resumeFetching(directory, false)
      return res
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
  }) satisfies Partial<LoomHandlers>
