import { isAbsolute } from "node:path"
import { pullRequestsByRef } from "../github/pr-lists"
import { currentName } from "../github/repo-names"
import { folderRepos, foldersFor, LISTED_FRESH_MS } from "../github/repos"
import {
  linearAuth,
  linearAvailable,
  linearSignIn,
  linearSignInCancel,
  linearSignInComplete,
  linearSignInStatus,
  linearSprint,
  linearTeams,
  retryLinearDiscovery,
} from "../linear"
import type { SprintPullRequests, SprintTicket } from "../rpc/linear-types"
import type { TypedHandlers, Server } from "./context"
import { MAX_DIRECTORIES } from "./limits"

/** The Loom RPC's Linear methods: sign-in, teams and the sprint's tickets with their pull requests. */
export const linearHandlers = ({ ctx }: Server) =>
  ({
    linearAvailable: async () => ({ available: await linearAvailable(ctx) }),

    linearTeams: (input) => linearTeams(ctx, !!input.fresh),

    linearAuth: () => linearAuth(ctx),

    linearSignIn: () => linearSignIn(ctx),

    linearSignInStatus: (input) => linearSignInStatus(ctx, input.attemptID),

    linearSignInComplete: async (input) => {
      const { attemptID, code } = input
      try {
        await linearSignInComplete(ctx, attemptID, code.trim())
        return { ok: true, output: "" }
      } catch (error) {
        return { ok: false, output: error instanceof Error ? error.message : String(error) }
      }
    },

    linearSignInCancel: async (input) => {
      await linearSignInCancel(ctx, input.attemptID)
      return {}
    },

    // Linear's tickets come from the shared cache in linear.ts; their PRs are looked up fresh, since their review
    // state and checks are what the list is for.
    linearSprintPrs: async (input): Promise<SprintPullRequests> => {
      const { force, hiddenTeams, poll } = input
      const directories = input.directories.filter((directory) => isAbsolute(directory)).slice(0, MAX_DIRECTORIES)
      const [sprint, known] = await Promise.all([
        linearSprint(ctx, !!force, hiddenTeams ?? [], !!poll),
        folderRepos(directories, poll ? undefined : LISTED_FRESH_MS),
      ])
      const { folders } = known
      if (sprint.status !== "ok") {
        const retry = sprint.status === "unavailable" && (await retryLinearDiscovery(ctx, !!poll))
        return {
          status: sprint.status,
          ...(sprint.message !== undefined ? { message: sprint.message } : {}),
          cycles: [],
          tickets: [],
          folders,
          ...(retry ? { refreshing: true } : {}),
        }
      }
      // Polls while the list fills in reuse the PRs looked up a moment ago, so only newly found ones go to GitHub.
      const found = await pullRequestsByRef(
        sprint.tickets.flatMap((ticket) => ticket.prs),
        !!poll,
      )
      if (found.status !== "ok")
        return {
          status: found.status,
          ...(found.message !== undefined ? { message: found.message } : {}),
          cycles: sprint.cycles,
          tickets: [],
          folders,
          at: sprint.at,
          ...(sprint.refreshing ? { refreshing: true } : {}),
          ...(sprint.progress ? { progress: sprint.progress } : {}),
        }
      // A ticket can link to a repository by a name from before it was renamed, or by both.
      const keyOf = (ref: { repo: string; number: number }) => `${currentName(ref.repo).toLowerCase()}#${ref.number}`
      const byKey = new Map(found.prs.map((pr) => [keyOf(pr), pr]))
      const tickets: SprintTicket[] = sprint.tickets.flatMap((ticket) => {
        // Only open PRs are listed; a ticket whose PRs are all merged or closed drops out.
        const prs = [...new Set(ticket.prs.map(keyOf))].flatMap((key) => {
          const pr = byKey.get(key)
          return pr?.state === "open" ? [pr] : []
        })
        return prs.length > 0 ? [{ ...ticket, prs }] : []
      })
      const refreshError = sprint.refreshError || found.message
      return {
        status: "ok",
        cycles: sprint.cycles,
        tickets,
        folders: (
          await foldersFor(
            directories,
            known,
            tickets.flatMap((ticket) => ticket.prs),
          )
        ).folders,
        at: sprint.at,
        ...(sprint.refreshing ? { refreshing: true } : {}),
        ...(sprint.progress ? { progress: sprint.progress } : {}),
        ...(refreshError ? { refreshError } : {}),
      }
    },
  }) satisfies Partial<TypedHandlers>
