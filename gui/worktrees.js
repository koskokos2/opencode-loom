const { progressToast } = require("./busy-buttons")
const { decodeSession } = require("./sessions")
const { busyInside, sameCheckout } = require("./git-model")
const { departures } = require("./worktree-leave")

/** @param {ServerService} server @param {string} projectID @param {string} from */
async function createWorktree(server, projectID, from) {
  const result = await server.RequestAsync(
    "POST",
    "/api/worktree",
    { projectID, from, branch: "HEAD" },
    { server: "local" },
  )
  /** @type {unknown} */
  const json = result.json
  if (
    !result.ok ||
    !json ||
    typeof json !== "object" ||
    !("directory" in json) ||
    typeof json.directory !== "string" ||
    !json.directory
  )
    throw new Error(reasonOf(json) || "Could not create a worktree")
  return json.directory
}
/** @param {string} parent @param {string} path */
function inside(parent, path) {
  const base = parent.replace(/\\/g, "/").replace(/\/+$/, "")
  const folder = path.replace(/\\/g, "/").replace(/\/+$/, "")
  return !!base && (base === folder || folder.startsWith(base + "/"))
}
/** @param {ServerService} server @param {string} projectID @param {string} directory */
async function sessionsIn(server, projectID, directory) {
  const ids = []
  let cursor = ""
  const seen = new Set()
  do {
    const suffix = cursor
      ? "cursor=" + server.EncodeUri(cursor)
      : "project=" + server.EncodeUri(projectID) + "&parentID=null&archived=false"
    const result = await server.RequestAsync("GET", "/api/session?limit=100&" + suffix, undefined, { server: "local" })
    /** @type {unknown} */
    const page = result.json
    if (!result.ok || !page || typeof page !== "object" || !("data" in page) || !Array.isArray(page.data))
      throw new Error("Could not check the worktree’s sessions.")
    for (const raw of page.data) {
      const row = decodeSession(raw)
      if (row?.projectID === projectID && inside(directory, row.directory)) {
        if ((row.busy || 0) > (row.idle || 0))
          throw new Error("Wait for active sessions to finish before removing this worktree.")
        ids.push(row.id)
      }
    }
    const info = "cursor" in page ? page.cursor : undefined
    cursor = info && typeof info === "object" && "next" in info && typeof info.next === "string" ? info.next : ""
    if (seen.has(cursor)) throw new Error("Could not finish checking sessions.")
    seen.add(cursor)
  } while (cursor)
  return [...new Set(ids)].sort()
}
/** @param {unknown} json */
function needsForce(json) {
  if (!json || typeof json !== "object") return false
  const detail = "data" in json ? json.data : json
  return !!detail && typeof detail === "object" && "forceRequired" in detail && detail.forceRequired === true
}
/** @param {unknown} json */
function reasonOf(json) {
  if (!json || typeof json !== "object") return ""
  const detail = "data" in json ? json.data : json
  return detail && typeof detail === "object" && "message" in detail && typeof detail.message === "string"
    ? detail.message
    : ""
}
/** @param {string[]} paths */
const namePaths = (paths) => paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` +${paths.length - 3}` : "")

/** @param {string[]} lines */
const nameWork = (lines) => lines.slice(0, 8).join("\n") + (lines.length > 8 ? `\n+${lines.length - 8} more` : "")

/** What deleting the folder would delete besides its own files. Git says nothing about what an ignored folder holds,
 * and the project's list can be out of date, so the server looks. Another worktree inside stops the deletion.
 * @param {TreeData} data @param {string} directory */
async function nestedIn(data, directory) {
  const nested = await data.rpc("gitNested", { directory }).catch(() => undefined)
  if (!nested) throw new Error("Loom couldn’t check the folder for other worktrees, so nothing was deleted.")
  // A project's main folder is a repository of its own, which the confirmation names.
  const listed = data
    .projects()
    .flatMap((p) => p.directories.filter((d) => d !== directory && d !== p.canonical && inside(directory, d)))
  const others = nested.worktrees.length ? nested.worktrees : listed
  if (others.length)
    throw new Error(
      `Another worktree is inside this folder: ${namePaths(others)}. Move or delete it first. Nothing was deleted.`,
    )
  return nested
}

/** What the forced confirmation says about submodules. @param {NonNullable<RpcResults["gitNested"]["submodules"]>} found */
function submoduleNotes({ unsaved, complete }) {
  return [
    "Git only deletes a worktree with submodules by force, without checking for unsaved work.",
    unsaved.length && `This work in its submodules will be lost:\n${nameWork(unsaved)}`,
    !complete && "Loom couldn’t check every submodule, so they may hold unsaved work.",
    complete && !unsaved.length && "Loom found no unsaved work in the submodules.",
  ]
    .filter(Boolean)
    .join("\n")
}

/** @param {WindowContext} ctx @param {TreeData} data @param {(directory:string)=>boolean} locked
 * @param {Pick<ReturnType<typeof import("./git-actions").installGit>,"failures"|"fix"|"show">} git */
function worktrees(ctx, data, locked, git) {
  const { Composer, Server, Dialog, Toast, Tabs, Sessions, System } = ctx.services
  const pending = new Set()
  let disposed = false
  const isDisposed = () => disposed
  ctx.Disposing.Connect(() => {
    disposed = true
  })
  /** @param {string} directory */
  const projectFor = (directory) => data.projects().find((p) => p.directories.includes(directory))
  /** @param {string} directory */
  function linked(directory) {
    const project = projectFor(directory)
    return !!project?.canonical && directory !== project.canonical && Server.IsLive()
  }
  const departing = departures(ctx)
  /** Moves the window from a deleted folder to the project's main one. A draft with anything in it stays open, and so
   * does a session if any couldn't be archived.
   * @param {string} directory @param {string} main @param {boolean} partly */
  function leave(directory, main, partly) {
    const draft = Tabs.List().find((tab) => tab.active && tab.kind === "draft")
    if (partly && !draft) return
    const shown = draft ? { serverId: draft.server, directory: draft.directory } : Sessions.Routed()
    if (shown?.serverId !== "local" || !inside(directory, shown.directory)) return
    const empty = draft && Composer.IsEmpty()
    Tabs.Open({ server: "local", directory: main })
    if (empty) Tabs.Close(draft.id)
  }
  /** @param {Project} project @param {string} directory
   * @param {(title:string)=>()=>void} progress Reports what is running until its result is called. */
  async function remove(project, directory, progress) {
    const { canonical, id: projectID } = project
    if (!canonical || canonical === directory) return
    const main = canonical
    async function inspect() {
      if (locked(directory) || projectFor(directory)?.canonical !== canonical)
        throw new Error("Check for another Git action in this folder before continuing.")
      const nested = await nestedIn(data, directory)
      const [result, ids] = await Promise.all([
        data.rpc("gitState", { directories: [directory], fresh: true }),
        sessionsIn(Server, projectID, directory),
      ])
      const state = result.states.find((s) => s.directory === directory)
      // The project's main folder can be a bare repository, which has no status to read.
      if (!state) throw new Error("Could not verify this worktree. Refresh Git status and try again.")
      if (busyInside(directory, data.projects(), data.index.list(), new Set(data.agents.running.keys())))
        throw new Error("Wait for active sessions to finish before removing this worktree.")
      return { state, ids, nested }
    }
    const { state, ids, nested } = await inspect()
    const details = [
      directory,
      state.branch ? `The branch ${state.branch} will be kept.` : "Detached HEAD: commits may become unreachable.",
      ids.length === 1 ? "1 session will be archived." : ids.length ? `${ids.length} sessions will be archived.` : "",
      state.changes === 1
        ? "1 file has local changes."
        : state.changes
          ? `${state.changes} files have local changes.`
          : "",
      nested.repositories.length &&
        `Other Git repositories inside it are deleted too, with any commits not pushed: ${namePaths(nested.repositories)}.`,
      !nested.complete && "Loom couldn’t look through every subfolder for other worktrees and repositories.",
    ]
      .filter(Boolean)
      .join("\n")
    let finish = () => {}
    let { submodules } = nested
    /** @param {boolean} force */
    async function attempt(force) {
      if (isDisposed() || Dialog.AnyOpen()) return
      const notes = [
        details,
        submodules && submoduleNotes(submodules),
        "Uncommitted and untracked files will be permanently deleted.",
      ]
      const ok = await Dialog.ConfirmAsync({
        title: force ? "Discard local changes and delete this worktree?" : "Delete linked worktree?",
        body: force ? notes.filter(Boolean).join("\n") : details,
        confirmLabel: force ? "Discard and delete" : "Delete worktree",
        destructive: true,
      })
      if (!ok) return
      finish = progress("Deleting worktree")
      const fresh = await inspect()
      if (disposed) return
      if (
        !sameCheckout(state, fresh.state) ||
        state.changes !== fresh.state.changes ||
        (nested.complete && !fresh.nested.complete) ||
        fresh.nested.repositories.some((path) => !nested.repositories.includes(path)) ||
        (force && JSON.stringify(submodules) !== JSON.stringify(fresh.nested.submodules)) ||
        JSON.stringify(ids) !== JSON.stringify(fresh.ids)
      )
        throw new Error("The worktree changed. Check it before deleting.")
      submodules = fresh.nested.submodules
      return Server.RequestAsync("DELETE", "/api/worktree", { directory, projectID, force }, { server: "local" })
    }
    let forced = false
    let result = await attempt(false)
    // OpenCode doesn't report that git needs force when submodules are the reason.
    if (result && !result.ok && (needsForce(result.json) || submodules)) {
      forced = true
      finish()
      result = await attempt(true)
    }
    if (!result) return
    git.failures.delete(JSON.stringify([directory, "remove"]))
    if (!result.ok) return failed(reasonOf(result.json) || "OpenCode could not remove the worktree.")
    /** @param {string} output */
    function failed(output) {
      const at = System.Now()
      /** @type {import("./git-actions").Run} */
      const failure = {
        plan: { directory, action: "remove" },
        title: "Delete worktree",
        runID: System.RandomId(),
        at,
        state,
        output,
        done: { ok: false, output },
        fixIn: main,
        report: {
          action: `remove the linked worktree at ${directory}${forced ? ", discarding its uncommitted changes as I confirmed" : ""}`,
          source: "Loom's Delete worktree",
          directory,
          at,
          output,
          details: [
            { label: "Main folder of the project", text: main },
            {
              label: "How Loom runs it",
              text: `asks OpenCode to remove the worktree${forced ? " with force" : ""}, which runs git worktree remove and unregisters it from OpenCode. The branch is kept. Afterwards Loom archives the worktree's ${ids.length} sessions.`,
            },
          ],
        },
      }
      git.failures.set(JSON.stringify([directory, "remove"]), failure)
      if (git.failures.size > 20) git.failures.delete(git.failures.keys().next().value || "")
      Toast.Show({
        variant: "error",
        title: `Couldn't delete ${directory.split(/[\\/]/).pop()}`,
        description: output.slice(0, 220),
        persistent: true,
        actions: [
          { label: "Fix in new session", run: () => git.fix(failure) },
          { label: "Show output", variant: "secondary", run: () => git.show(failure) },
        ],
      })
    }
    let skipped = 0
    let moves = 0
    const remaining = new Set(ids)
    while (remaining.size) {
      // The session on screen goes last, once it's known whether the others could be archived.
      const [first] = remaining
      const id = [...remaining].find((other) => !departing.shows(other)) ?? first
      remaining.delete(id)
      try {
        const path = "/api/session/" + Server.EncodeUri(id)
        const check = await Server.RequestAsync("GET", path, undefined, { server: "local" })
        /** @type {unknown} */
        const body = check.json
        const row =
          check.ok && body && typeof body === "object" && "data" in body ? decodeSession(body.data) : undefined
        if (!check.ok) {
          skipped++
          continue
        }
        if (!row || row.projectID !== projectID || !inside(directory, row.directory)) continue
        if ((row.busy || 0) > (row.idle || 0)) {
          skipped++
          continue
        }
        data.archiving.add(id)
        if (!skipped && !remaining.size)
          departing.expect(id, () => {
            if (disposed) return
            moves++
            Tabs.Open({ server: "local", directory: main })
          })
        const archived = await Server.RequestAsync("PATCH", path, { archived: true }, { server: "local" })
        if (archived.ok) departing.archived(id)
        else {
          departing.cancel(id)
          data.archiving.delete(id)
          skipped++
        }
      } catch {
        departing.cancel(id)
        data.archiving.delete(id)
        skipped++
      }
    }
    if (disposed) return
    if (!moves) leave(directory, main, skipped > 0)
    if (skipped) Toast.Error(`Worktree removed. Could not archive ${skipped} sessions.`)
    else Toast.Show({ title: "Worktree deleted", description: directory })
  }
  /** @param {string} id @param {string} directory */
  async function run(id, directory) {
    const project = projectFor(directory)
    if (!project || isDisposed() || !Server.IsLive() || pending.has(directory) || locked(directory)) return
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    pending.add(directory)
    let finish = () => {}
    const progress = (/** @type {string} */ title) => (finish = progressToast(Toast, title, directory))
    try {
      if (id === "worktree-remove") await remove(project, directory, progress)
      else if (id === "worktree-create") {
        progress("Creating worktree")
        const path = await createWorktree(Server, project.id, directory)
        if (!disposed) Tabs.Open({ server: "local", directory: path })
      }
    } catch (e) {
      if (!disposed) Toast.Error(e instanceof Error ? e.message : "Worktree action failed.")
    } finally {
      finish()
      pending.delete(directory)
      if (!disposed) void data.refresh()
    }
  }
  return { linked, run, busy: (/** @type {string} */ path) => pending.has(path) }
}
module.exports = { createWorktree, worktrees, sessionsIn }
