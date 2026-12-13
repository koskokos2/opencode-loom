import type { OpenCodeClient } from "@opencode/client"

export type SessionRow = {
  id: string
  title: string
  projectID: string
  directory: string
  /** Last activity: when the latest run started or ended, else when the session was created. */
  updated: number
  idle: number | undefined
  viewed: number | undefined
  /** When the current or last run started. */
  busy: number | undefined
  /** Never prompted: no title yet and no run, as left by a new session that was opened and not used. */
  empty: boolean
  /** The model the session last ran with, if any. */
  model: { providerID: string; modelID: string } | undefined
}

export type WorktreeGroup = {
  directory: string
  updated: number
  sessions: SessionRow[]
}

export type ProjectRow = {
  id: string
  name: string
  canonical: string
  active: number
  directories: string[]
}

export type ProjectGroup = {
  id: string
  name: string
  canonical: string | undefined
  updated: number
  worktrees: WorktreeGroup[]
}

export type ProjectInfo = Awaited<ReturnType<OpenCodeClient["project"]["list"]>>[number]
export type SessionInfo = Awaited<ReturnType<OpenCodeClient["session"]["get"]>>
export type Narrow = {
  session?: (session: SessionRow) => boolean
  folder?: (directory: string) => boolean
  focus?: boolean
  all?: boolean
}
export type StripKind = "waiting" | "running" | "unread"
export type ShowKind = StripKind | "other"
export type SidePanels = { ids: readonly string[]; selected?: string }

export const MAX_SESSIONS = 400

export const PAGE_SIZE = 100
