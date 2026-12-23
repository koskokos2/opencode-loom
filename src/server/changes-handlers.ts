import { randomUUID } from "node:crypto"
import { basename, isAbsolute } from "node:path"
import { branchCommits, commitChanges, commitPromptContext, fetchPullRequest, rangeFiles } from "../git/commits"
import { resumeFetching } from "../git/fetch"
import { fileDiff, fileImage } from "../git/file-diff"
import { noteWarnings } from "../git/health"
import { capture } from "../git/run"
import { defaultBranchPush } from "../git/push-target"
import { shippingSnapshot, shipSnapshot } from "../git/shipping"
import { applyPatch, discardAll, listChanges, revert, stage, unstage } from "../git/working-copy"
import { remotesOf, repoOf } from "../github/repos"
import { DEFAULT_COMMIT_INSTRUCTIONS } from "../prompts"
import type { PrFetch } from "../rpc/git-types"
import type { TypedHandlers, Server } from "./context"

/** The Loom RPC's methods for the Changes panel: changed files, commits and diffs, staging, and committing. */
export const changesHandlers = ({ ctx, busy, queued, mutate, events, activity }: Server) =>
  ({
    gitChanges: (input, context) => {
      const { directory, since } = input
      if (!isAbsolute(directory)) throw new Error("Not an absolute path.")
      return listChanges(directory, context.signal, since)
    },

    gitCommits: (input, context) => {
      const { directory, base, baseSha, head } = input
      if (!isAbsolute(directory)) throw new Error("Not an absolute path.")
      return branchCommits(directory, context.signal, base, baseSha, head)
    },

    gitFetchPr: async (input): Promise<PrFetch> => {
      const { directory, repo, ...pr } = input
      if (!isAbsolute(directory)) return { ok: false, reason: "error", output: "Not an absolute path." }
      // A fork's clone usually has the PR's repo as `upstream` rather than `origin`.
      const find = async (fresh: boolean) =>
        (await remotesOf(directory, fresh)).find((item) => item.repo.toLowerCase() === repo.toLowerCase())
      // The remote may have been added since they were last read.
      const remote = (await find(false)) ?? (await find(true))
      if (!remote) return { ok: false, reason: "mismatch", output: (await repoOf(directory)) ?? "" }
      const fetched = await fetchPullRequest(directory, { ...pr, remote: remote.name })
      return fetched.ok ? fetched : { ...fetched, reason: "error" }
    },

    gitRangeFiles: async (input, context) => {
      const { directory, from, to } = input
      if (!isAbsolute(directory)) throw new Error("Not an absolute path.")
      return rangeFiles(directory, from, to, context.signal)
    },

    gitCompare: async (input, context) => {
      const { directory, sha } = input
      if (!isAbsolute(directory) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) return {}
      const output = await capture(directory, ["rev-list", "--left-right", "--count", `HEAD...${sha}`], context.signal)
      const match = /^(\d+)\s+(\d+)$/.exec(output?.trim() ?? "")
      if (!match) return {}
      const branch = (await capture(directory, ["branch", "--show-current"], context.signal))?.trim()
      return { ahead: Number(match[1]), behind: Number(match[2]), ...(branch ? { branch } : {}) }
    },

    gitFileDiff: (input, context) => {
      const value = input
      if (!isAbsolute(value.directory)) throw new Error("Not an absolute path.")
      return fileDiff(value, context.signal)
    },

    gitFileImage: (input, context) => {
      const value = input
      if (!isAbsolute(value.directory)) throw new Error("Not an absolute path.")
      return fileImage(value, context.signal)
    },

    gitStage: (input) => {
      const { directory, paths } = input
      return mutate(directory, () => stage(directory, paths))
    },

    gitUnstage: (input) => {
      const { directory, paths } = input
      return mutate(directory, () => unstage(directory, paths))
    },

    gitRevert: (input) => {
      const { directory, tracked, untracked } = input
      return mutate(directory, () => revert(directory, tracked, untracked))
    },

    gitDiscardAll: (input) => {
      const { directory } = input
      return mutate(directory, async () => {
        if (busy.has(directory)) return { ok: false, output: "Another git action is still running here." }
        busy.add(directory)
        try {
          return await activity.record(directory, "discard", () =>
            discardAll(directory, `Loom discard in ${basename(directory)} (${randomUUID()})`),
          )
        } finally {
          busy.delete(directory)
        }
      })
    },

    gitApplyPatch: (input) => {
      const { directory, patch, target } = input
      return mutate(directory, () => applyPatch(directory, patch, target))
    },

    gitCommit: async (input) => {
      const { directory, message, push } = input
      if (!isAbsolute(directory)) return { ok: false, committed: false, pushed: false, output: "Not an absolute path." }
      const res = await queued(directory, async () => {
        if (!input.snapshot)
          return activity.record(directory, push ? "commitPush" : "commit", () =>
            commitChanges(directory, message, !!push),
          )
        if (!push || busy.has(directory))
          return {
            ok: false,
            committed: false,
            pushed: false,
            output: "Cannot ship while another Git action is running.",
          }
        busy.add(directory)
        try {
          const token = input.snapshot
          return await activity.record(directory, "commitPush", () => shipSnapshot(directory, message, token))
        } finally {
          busy.delete(directory)
        }
      })
      void noteWarnings(directory, res.output)
      if (res.committed) void events.emit("changed", { directory })
      if (res.pushed) await resumeFetching(directory, false)
      return res
    },

    gitDraftCommit: async (input, context) => {
      const { directory, instructions } = input
      if (!isAbsolute(directory)) return { ok: false, message: "", output: "Not an absolute path." }
      const refused = input.shipping && (await defaultBranchPush(directory, "Nothing was committed or pushed"))
      if (refused) return { ok: false, message: "", output: refused }
      const snapshot = input.shipping ? await queued(directory, () => shippingSnapshot(directory)) : undefined
      if (input.shipping && !snapshot)
        return {
          ok: false,
          message: "",
          output:
            "The rocket needs a checked-out branch with a single tracked push destination. Use Commit and Push separately.",
        }
      const info = await commitPromptContext(directory, context.signal, snapshot)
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
        return { ok: true, message: cleaned, output: "", ...(snapshot ? { snapshot: snapshot.token } : {}) }
      } catch (cause: unknown) {
        return {
          ok: false,
          message: "",
          output: cause instanceof Error ? cause.message : String(cause),
        }
      }
    },
  }) satisfies Partial<TypedHandlers>
