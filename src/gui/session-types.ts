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
