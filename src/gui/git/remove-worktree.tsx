import type { OpenCodeClient } from "@opencode/client"
import { failures } from "./failures"
import type { Accessor } from "solid-js"
import type { FailureReport, FailureState } from "../../git-recovery"
import type { GitState } from "../../rpc/git-types"
import { loomRpc } from "../../rpc-client"
import { serverError } from "../format"
import { basename } from "../paths"
import type { GuiContext } from "../plugin-context"
import type { SessionRow } from "../session-types"

const namePaths = (paths: readonly string[]) =>
  paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` +${paths.length - 3}` : "")

export type RemoveWorktreeDeps = {
  archivingHere: Set<string>
  ctx: GuiContext
  fixFailure: (report: FailureReport, options?: { comment?: string; in?: string }) => Promise<void>
  gitStates: Accessor<Partial<Record<string, GitState>>>
  newSession: (directory: string, options?: { skip?: string; keepCollapsed?: boolean }) => Promise<string | undefined>
  openSession: (id: string) => void
  running: (id: string) => boolean
  scheduleLoad: (withProjects: boolean) => void
  sessions: Accessor<SessionRow[] | undefined>
  setArchived: (sessionID: string, archived: boolean) => Promise<void> | undefined
  toFailureState: (state: GitState) => FailureState
  visited: string[]
  worktreeSessions: (client: OpenCodeClient, projectID: string, directory: string) => Promise<SessionRow[]>
}

export function createRemoveWorktree(deps: RemoveWorktreeDeps) {
  const {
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
  } = deps

  // Branches survive `git worktree remove`; commits only a detached HEAD reaches don't. The worktree's sessions are
  // archived so the folder leaves the list with it.
  const removeWorktree = async (client: OpenCodeClient, projectID: string, canonical: string, directory: string) => {
    const folder = basename(directory)
    // Git deletes whatever an ignored folder holds without a word, other worktrees and repositories included.
    const refuse = (description: string) =>
      void ctx.toast.show({ variant: "error", title: ctx.t("worktree.deleteFailed", { folder }), description })
    const inspect = async () => {
      const nested = await loomRpc(client)
        .gitNested({ directory })
        .catch(() => undefined)
      if (!nested) refuse(ctx.t("worktree.nestedFailed"))
      else if (nested.worktrees.length > 0)
        refuse(ctx.t("worktree.nestedWorktrees", { paths: namePaths(nested.worktrees) }))
      else return nested
    }
    const nested = await inspect()
    if (!nested) return
    const inFolder = await worktreeSessions(client, projectID, directory)
    const git = gitStates()[directory]
    const changes = git?.changes ?? 0
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("worktree.deleteTitle", { folder }),
      description: [
        ctx.t("worktree.deleteDescription", { path: directory }),
        git?.branch
          ? ctx.t("worktree.deleteKeepsBranch", { branch: git.branch })
          : git
            ? ctx.t("worktree.deleteDetached")
            : "",
        changes > 0 ? ctx.plural("worktree.deleteChanges", changes) : "",
        nested.repositories.length > 0
          ? ctx.t("worktree.deleteRepositories", { paths: namePaths(nested.repositories) })
          : "",
        nested.complete ? "" : ctx.t("worktree.deleteUnchecked"),
        inFolder.length > 0 ? ctx.plural("worktree.deleteSessions", inFolder.length) : "",
        inFolder.some((session) => running(session.id)) ? ctx.t("worktree.deleteRunning") : "",
      ]
        .filter(Boolean)
        .join(" "),
      confirm: ctx.t("worktree.deleteConfirm"),
      danger: true,
    })
    if (!ok) return
    const at = Date.now()
    let forcedRun = false
    // The dialog can stay open for long, so what's inside is checked again right before each try.
    const unchanged = async () => {
      const now = await inspect()
      if (!now) return false
      const known = now.repositories.every((path) => nested.repositories.includes(path))
      if (known && (now.complete || !nested.complete)) return true
      refuse(ctx.t("worktree.nestedChanged"))
      return false
    }
    const attempt = async (force: boolean) => {
      forcedRun = force
      const pending = ctx.toast.show({
        variant: "loading",
        title: ctx.t("worktree.deleting", { folder }),
        persistent: true,
      })
      try {
        await client.worktree.remove({ projectID, directory, force })
        return undefined
      } catch (cause) {
        return serverError(cause)
      } finally {
        pending.dismiss()
      }
    }
    if (!(await unchanged())) return
    // git refuses a worktree with changes until forced. The count above may be stale, so the server decides; the
    // first confirmation already covered changes it knew of.
    let failure = await attempt(false)
    if (failure?.forceRequired) {
      const forced =
        changes > 0 ||
        (await ctx.dialogs.confirm({
          title: ctx.t("worktree.dirtyTitle", { folder }),
          description: ctx.t("worktree.dirtyDescription"),
          confirm: ctx.t("worktree.deleteAnyway"),
          danger: true,
        }))
      if (!forced || !(await unchanged())) return
      failure = await attempt(true)
    }
    if (failure) {
      const message = failure.message
      const reveal = () =>
        ctx.toast.show({
          variant: "error",
          title: ctx.t("worktree.deleteFailed", { folder }),
          description: message,
          actions: [
            {
              label: ctx.t("git.fixInSession"),
              // The worktree may be half gone, so the session starts in the project's main folder.
              run: () =>
                void fixFailure(
                  {
                    action: `remove the linked worktree at ${directory}${forcedRun ? ", discarding its uncommitted changes as I confirmed" : ""}`,
                    source: "Loom's Delete worktree",
                    directory,
                    at,
                    state: git ? toFailureState(git) : undefined,
                    details: [
                      { label: "Main folder of the project", text: canonical },
                      {
                        label: "How Loom runs it",
                        text: `asks OpenCode to remove the worktree${forcedRun ? " with force" : ""}, which runs git worktree remove and unregisters it from OpenCode. The branch is kept. Afterwards Loom archives the worktree's ${inFolder.length} sessions.`,
                      },
                    ],
                    output: message,
                  },
                  { in: canonical },
                ),
            },
          ],
        })
      failures(ctx).report(directory, "remove", {
        title: ctx.t("worktree.deleteFailed", { folder }),
        detail: ctx.t("git.details"),
        reveal,
      })
      reveal()
      return
    }
    failures(ctx).report(directory, "remove")
    // The archive event would otherwise move on to a neighbour in the deleted folder.
    for (const session of inFolder) archivingHere.add(session.id)
    const archived = await Promise.allSettled(
      inFolder.map((session) => setArchived(session.id, true) ?? Promise.resolve()),
    )
    setTimeout(() => {
      for (const session of inFolder) archivingHere.delete(session.id)
    }, 5_000)
    const failed = archived.some((result) => result.status === "rejected")
    // The app keeps an archived session's tab, so another session on screen by now was opened by the user.
    const shown = ctx.sessions.current()
    const root = shown && shown.server.data.session.root(shown.id)
    if (!failed && inFolder.some((session) => session.id === shown?.id || session.id === root)) {
      const gone = new Set(inFolder.map((session) => session.id))
      const listed = new Set((sessions() ?? []).map((session) => session.id))
      const previous = [...visited].reverse().find((id) => !gone.has(id) && listed.has(id))
      if (previous) openSession(previous)
      else void newSession(canonical)
    }
    scheduleLoad(true)
    if (failed) ctx.toast.show({ variant: "error", title: ctx.t("archive.failed") })
    ctx.toast.show({ variant: "success", title: ctx.t("worktree.deleted", { folder }) })
  }
  return removeWorktree
}
