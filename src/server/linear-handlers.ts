import { isAbsolute } from "node:path"
import { pullRequestsByRef } from "../github/pr-lists"
import { folderRepos } from "../github/repos"
import {
  linearAuth,
  linearAvailable,
  linearSignIn,
  linearSignInCancel,
  linearSignInComplete,
  linearSignInStatus,
  linearSprint,
  linearTeams,
} from "../linear"
import type { SprintPullRequests, SprintTicket } from "../rpc/linear-types"
import type { LoomHandlers, Server } from "./context"
import { MAX_DIRECTORIES } from "./limits"

/** The Loom RPC's Linear methods: sign-in, teams and the sprint's tickets with their pull requests. */
export const linearHandlers = ({ ctx }: Server) =>
  ({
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
  }) satisfies Partial<LoomHandlers>
