const { progressToast } = require("./busy-buttons")
const { decodeSession } = require("./sessions")
const { createWorktree } = require("./worktrees")
const { createArchive } = require("./archive")
const { createFork } = require("./fork")
const { moveTargets } = require("./move-targets")

const CREATE = "new-worktree"

/** @param {WindowContext} ctx @param {TreeData} data @param {(folder:Folder,force:boolean)=>void} expand */
function sessionActions(ctx, data, expand) {
  const { Server, Dialog, Menu, System, Tabs, Toast } = ctx.services
  const pending = new Set()
  const archive = createArchive(ctx, data)
  const fork = createFork(ctx)
  // A queued move can outlive this window. Check the inbox first so a move
  // delivered between the two reads is caught by the location check.
  /** @param {string} path @param {string} id @param {string} source */
  async function checkMove(path, id, source) {
    const inbox = await Server.RequestAsync("GET", path + "/inbox", undefined, { server: "local" })
    /** @type {unknown} */
    const pendingMoves = inbox.json
    if (
      !inbox.ok ||
      !pendingMoves ||
      typeof pendingMoves !== "object" ||
      !("data" in pendingMoves) ||
      !Array.isArray(pendingMoves.data)
    )
      throw new Error("Could not check for pending moves. Try again.")
    for (const entry of /** @type {unknown[]} */ (pendingMoves.data)) {
      if (entry && typeof entry === "object" && "type" in entry && entry.type === "move")
        throw new Error("A move is already queued for this session. Wait for the current step to finish.")
    }
    const reply = await Server.RequestAsync("GET", path, undefined, { server: "local" })
    /** @type {unknown} */
    const json = reply.json
    const session =
      reply.ok && json && typeof json === "object" && "data" in json ? decodeSession(json.data) : undefined
    if (session?.id !== id || session.directory !== source) {
      data.index.refresh()
      throw new Error("The session moved or is no longer listed. Refresh and try again.")
    }
  }
  /** @param {boolean} dialog @param {UiEvent|undefined} e */
  function anchor(dialog, e) {
    return e?.x !== undefined && e.y !== undefined
      ? { x: e.x, y: e.y }
      : {
          align: /** @type {const} */ ("end"),
          anchorKey: Dialog.IsOpen("compare-edits")
            ? "loom-compare-heading"
            : dialog
              ? "loom-picker-search"
              : "loom-filter-options",
        }
  }
  /** @param {Folder} folder @param {string} path @param {Item} item @param {()=>void} close */
  async function move(folder, path, item, close) {
    const { project, options: targets } = moveTargets(data, folder, System.Now())
    const choice = await Dialog.SelectAsync({
      title: `Move “${item.title}” to`,
      placeholder: "Search folders",
      options: [...(project ? [{ value: CREATE, label: "New worktree" }] : []), ...targets],
    })
    if (!choice) return
    close()
    const create = choice === CREATE && project
    const target = create ? undefined : data.groups().groups.find((group) => group.path === choice)
    if (!create && !target) return
    if (
      create &&
      !(await Dialog.ConfirmAsync({
        title: "Move to a new worktree?",
        body: `${item.title} → New worktree with detached HEAD\nA running session moves after its current step. File edits stay in the original folder.`,
        confirmLabel: "Move",
      }))
    )
      return
    await checkMove(path, item.id, folder.path)
    let directory = target?.path
    if (create) {
      const finish = progressToast(Toast, "Creating worktree", folder.path)
      directory = await createWorktree(Server, create.id, folder.path).finally(finish)
      void data.refresh()
      try {
        await checkMove(path, item.id, folder.path)
      } catch (error) {
        throw new Error(
          `Created ${directory}. ${error instanceof Error ? error.message : "Could not verify the session."}`,
          { cause: error },
        )
      }
    }
    if (!directory) return
    const response = await Server.RequestAsync("POST", path + "/move", { directory }, { server: "local" })
    if (!response.ok) {
      void data.refresh()
      throw new Error(
        (create ? "Created a worktree, but could not move the session to " : "Could not move the session to ") +
          directory,
      )
    }
    if (item.busy || item.status === "busy")
      Toast.Show({ title: "Session will move after this step", description: directory })
    if (target) expand(target, true)
  }
  /** @param {string} action @param {Item} item @param {Folder} folder @param {boolean} dialog */
  async function perform(action, item, folder, dialog) {
    if (!Server.IsLive() || pending.has(item.id)) return
    pending.add(item.id)
    try {
      // Cancelling a choice goes back to Sessions, so that closes only once there is one.
      const close = () => {
        if (dialog) Dialog.Close()
      }
      if (action !== "fork" && action !== "move") close()
      const path = "/api/session/" + Server.EncodeUri(item.id)
      if (action === "fork") await fork(path, close)
      else if (action === "move") await move(folder, path, item, close)
      else if (action === "archive") await archive(item, path)
      else if (action === "rename") {
        const title = await Dialog.PromptAsync({
          title: "Rename session",
          initial: item.title,
          confirmLabel: "Rename",
        })
        if (!title?.trim() || title.trim() === item.title) return
        const response = await Server.RequestAsync("PATCH", path, { title: title.trim() }, { server: "local" })
        if (!response.ok) throw new Error("Could not update the session")
      } else return
      if (action === "rename") data.index.update(item.id)
      else data.index.refresh()
    } catch (error) {
      await Dialog.AlertAsync({
        title: "Session action failed",
        body: error instanceof Error ? error.message : "Please try again.",
      })
    } finally {
      pending.delete(item.id)
    }
  }
  /** @param {UiEvent|undefined} e @param {Item} item @param {Folder} folder @param {boolean} unread @param {boolean} dialog */
  async function menu(e, item, folder, unread, dialog) {
    const actions = options(e, item, folder, unread, dialog)
    const id = await Menu.OpenAsync({ ...anchor(dialog, e), items: actions.items })
    if (id) return actions.run(id)
  }
  /** @param {UiEvent|undefined} e @param {Item} item @param {Folder} folder @param {boolean} unread @param {boolean} dialog */
  function options(e, item, folder, unread, dialog) {
    const pins = data.pins.Get()
    const local = pins.local.includes(item.id)
    const global = pins.global.includes(item.id)
    /** @type {MenuEntry[]} */
    const items = [
      { id: "read", title: unread ? "Mark as read" : "Mark as unread" },
      { kind: "separator" },
      ...(Server.IsLive()
        ? [
            { id: "rename", title: "Rename" },
            { id: "move", title: "Move" },
            { id: "fork", title: "Fork" },
          ]
        : []),
      ...(folder.path ? [{ id: "changes", title: "Changes" }] : []),
      { kind: "separator" },
      {
        id: local ? "unpin" : "local",
        title: local ? "Unpin" : "Pin",
      },
      {
        id: global ? "unpin" : "global",
        title: global ? "Unpin globally" : "Pin globally",
      },
      ...(Server.IsLive()
        ? /** @type {MenuEntry[]} */ ([{ kind: "separator" }, { id: "archive", title: "Archive" }])
        : []),
    ]
    return { items, run: (/** @type {string} */ id) => run(id, item, folder, unread, dialog) }
  }
  /** @param {string} id @param {Item} item @param {Folder} folder @param {boolean} unread @param {boolean} dialog */
  async function run(id, item, folder, unread, dialog) {
    if (id === "changes") return data.changes.working(folder.path, item.id)
    if (id === "read") {
      const ids = new Set(data.marks.Get().unread)
      if (unread) ids.delete(item.id)
      else ids.add(item.id)
      data.marks.Set({ unread: Array.from(ids) })
      if (unread && item.idle && data.index.unread().has(item.id)) {
        const reply = await Server.RequestAsync(
          "POST",
          "/api/session/" + Server.EncodeUri(item.id) + "/view",
          { idle: item.idle },
          { server: "local" },
        )
        if (reply.ok) data.index.update(item.id)
        else await Dialog.AlertAsync({ title: "Could not mark session read" })
      }
    }
    if (id === "fork" || id === "rename" || id === "archive" || id === "move") await perform(id, item, folder, dialog)
    if (id !== "local" && id !== "global" && id !== "unpin") return
    pin(item, id)
  }
  /** @param {Item} item @param {"local"|"global"|"unpin"} id */
  function pin(item, id) {
    const pins = data.pins.Get()
    const next = { local: pins.local.filter((s) => s !== item.id), global: pins.global.filter((s) => s !== item.id) }
    if (id !== "unpin") next[id].push(item.id)
    data.pins.Set(next)
  }
  return {
    menu,
    options,
    pin,
    closeDraft(/** @type {string} */ id) {
      if (Tabs.List().some((tab) => tab.id === id && tab.kind === "draft" && tab.server === "local")) Tabs.Close(id)
    },
    archive: (/** @type {Item} */ item, /** @type {Folder} */ folder, /** @type {boolean} */ dialog) =>
      perform("archive", item, folder, dialog),
    move: (/** @type {Item} */ item, /** @type {Folder} */ folder) => perform("move", item, folder, true),
  }
}

module.exports = { sessionActions }
