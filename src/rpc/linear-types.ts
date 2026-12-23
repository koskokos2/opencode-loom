import type { PullRequest } from "./github-types"

/** A pull request linked to a Linear ticket, which may already be merged or closed. */
export type SprintPullRequest = PullRequest & { state: "open" | "merged" | "closed" }

/**
 * How Loom reaches Linear. `status` is the Linear MCP server's (`none`: no such server). `method` is the sign-in
 * OpenCode connects it with and `account` that credential's label (or the environment variable's name); `viewer` is
 * who that is in Linear. `canSignIn`: the server offers OpenCode's OAuth sign-in.
 */
export type LinearAuth = {
  status: "none" | "connected" | "pending" | "disabled" | "needs_auth" | "failed"
  server?: string
  message?: string
  canSignIn?: boolean
  method?: "oauth" | "key" | "external" | "env"
  account?: string
  viewer?: { name: string; email?: string }
}

/** A started OAuth sign-in: open `url`; with `mode` "code" or `paste`, the browser may show a code to paste back. */
export type LinearSignIn =
  | { status: "ok"; attemptID: string; url: string; mode: "auto" | "code"; paste: boolean; expires: number }
  | { status: "unavailable" }

/** One of the user's Linear teams; `cycle` names its current cycle, when it has one. */
export type LinearTeamInfo = { id: string; key: string; name: string; cycle?: string }

/** A ticket in a current Linear cycle with the GitHub pull requests linked to it. */
export type SprintTicket = {
  id: string
  title: string
  url: string
  status: string
  /** Linear's status category: started or completed. */
  statusType: string
  assignee?: string
  /** The team's key. */
  team: string
  prs: SprintPullRequest[]
}

/** How far a running Linear refresh has got: reading the cycles' tickets, then looking up `total` tickets' links. */
export type SprintProgress = { step: "tickets" } | { step: "links"; done: number; total: number }

/**
 * The current cycle's tickets with linked pull requests, across the user's Linear teams. `unavailable`: no Linear MCP
 * server is connected; the `gh` statuses are as in PullRequests.
 */
export type SprintPullRequests = {
  status: "ok" | "unavailable" | "needs-auth" | "missing" | "logged-out" | "error"
  message?: string
  cycles: { team: string; name: string; endsAt: number }[]
  tickets: SprintTicket[]
  /** The listed folders whose `origin` is each repo. */
  folders: Record<string, string[]>
  /** When Linear's side was read. */
  at?: number
  /** A refresh is under way; asking again with `poll` soon returns newer data. */
  refreshing?: boolean
  /** While `refreshing`, how far Linear's side has got. */
  progress?: SprintProgress
  /** The last refresh failed, or part of it did; what it couldn't read is from before it. */
  refreshError?: string
}
