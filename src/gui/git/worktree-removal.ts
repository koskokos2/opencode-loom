import type { OpenCodeClient } from "@opencode/client"
import type { Accessor } from "solid-js"
import type { FailureReport, FailureState } from "../../git-recovery"
import type { GitState } from "../../rpc/git-types"
import { isInside } from "../paths"
import type { GuiContext } from "../plugin-context"
import { PAGE_SIZE } from "../session-types"
import type { SessionInfo, SessionRow } from "../session-types"
import type { createMoves } from "../sessions/moves"
import type { createActivity } from "../sidebar/activity"
import type { createSessionMarks } from "../sidebar/session-marks"
import type { createGitState } from "./git-state"
import { createRemoveWorktree } from "./remove-worktree"

export type WorktreeRemovalDeps = {
  activeID: ReturnType<typeof createSessionMarks>["activeID"]
  archivingHere: ReturnType<typeof createMoves>["archivingHere"]
  ctx: GuiContext
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  gitStates: ReturnType<typeof createGitState>["gitStates"]
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  openSession: (id: string) => void
  running: ReturnType<typeof createActivity>["running"]
  scheduleLoad: (withProjects: boolean) => void
  sessionRow: (info: SessionInfo) => SessionRow
  sessions: Accessor<SessionRow[] | undefined>
  setArchived: ReturnType<typeof createMoves>["setArchived"]
  visited: ReturnType<typeof createMoves>["visited"]
}

export function createWorktreeRemoval(deps: WorktreeRemovalDeps) {
  const {
    activeID,
    archivingHere,
    ctx,
    fixFailure,
    gitStates,
    newSession,
    openSession,
    running,
    scheduleLoad,
    sessionRow,
    sessions,
    setArchived,
    visited,
  } = deps

  const deletingWorktrees = new Set<string>()

  // Unarchived top-level sessions in the worktree or a folder under it, including ones past the sidebar's limit.
  const worktreeSessions = async (client: OpenCodeClient, projectID: string, directory: string) => {
    const found = (sessions() ?? []).filter((session) => isInside(directory, session.directory))
    let cursor: string | undefined
    try {
      do {
        const page = await client.session.list(
          cursor
            ? { cursor, limit: PAGE_SIZE }
            : { limit: PAGE_SIZE, project: projectID, parentID: null, archived: false },
        )
        for (const info of page.data) {
          if (info.parentID || info.time.archived) continue
          const row = sessionRow(info)
          if (isInside(directory, row.directory)) found.push(row)
        }
        cursor = page.cursor.next ?? undefined
      } while (cursor)
    } catch {
      // The loaded sessions still cover the folder as the sidebar shows it.
    }
    return [...new Map(found.map((session) => [session.id, session])).values()]
  }

  const toFailureState = (state: GitState): FailureState => {
    const { directory: _, watched: __, ...rest } = state
    return rest
  }
  const removeWorktree = createRemoveWorktree({
    activeID,
    archivingHere,
    ctx,
    fixFailure,
    gitStates,
    newSession,
    openSession,
    running,
    scheduleLoad,
    sessions,
    setArchived,
    toFailureState,
    visited,
    worktreeSessions,
  })
  return { deletingWorktrees, removeWorktree, toFailureState }
}
