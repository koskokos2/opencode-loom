const { decodeSession } = require("./sessions")
const { createWorktree } = require("./worktrees")

/** @param {WindowContext} ctx @param {TreeData} data @param {(folder:Folder,force:boolean)=>void} expand @param {ReturnType<typeof import("./agent-preview").installPreview>} preview
 * @param {ReturnType<typeof import("./checkpoints").installCheckpoints>} since */
function sessionActions(ctx, data, expand, preview, since) {
  const { Server, Dialog, Tabs, Menu, Sessions, Toast } = ctx.services
  const pending = new Set()
  /** @type {string[]} */
  let visited = []
  function current() {
    const session = Sessions.Routed()
    return session?.serverId === "local" ? session.id : undefined
  }
  function remember() {
    const id = current()
    if (id) visited = [id, ...visited.filter((other) => other !== id)].slice(0, 50)
  }
  remember()
  Sessions.RoutedChanged.Connect(remember)
  /** @param {Folder} folder @param {string} id */
  function leaveTarget(folder, id) {
    const mode = data.prefs.afterArchive.Get().go
    if (mode === "stay" || current() !== id) return
    const listed = new Set(data.index.list().map((s) => s.id))
    const previous = mode === "previous" && visited.find((other) => other !== id && listed.has(other))
    const rows = folder.items.filter((item) => !item.draft)
    const i = rows.findIndex((item) => item.id === id)
    const target = previous || rows[i + 1]?.id || rows[i - 1]?.id
    return () => {
      if (current() && current() !== id) return
      if (target) Tabs.Open({ server: "local", sessionId: target })
      else Tabs.Open({ server: "local", directory: folder.path })
    }
  }
  /** @param {string} path @param {string} id */
  async function unarchive(path, id) {
    try {
      const response = await Server.RequestAsync("PATCH", path, { archived: false }, { server: "local" })
      if (!response.ok) throw new Error()
      data.index.refresh()
      Tabs.Open({ server: "local", sessionId: id })
    } catch {
      Toast.Error("Could not unarchive session")
    }
  }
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
  /** @param {Folder} folder @param {string} path @param {Item} item @param {boolean} dialog @param {UiEvent|undefined} e */
  async function move(folder, path, item, dialog, e) {
    const targets = data.groups().groups.filter((g) => g.path && g.path !== folder.path)
    const project = data.projects().find((p) => p.directories.includes(folder.path))
    const choice = await Menu.OpenAsync({
      ...anchor(dialog, e),
      items: [
        ...(project ? [{ id: "create", title: "New worktree" }] : []),
        ...targets.map((g, i) => ({ id: String(i), title: g.path })),
      ],
    })
    if (!choice) return
    const target = targets.find((_, i) => String(i) === choice)
    const create = choice === "create" && project
    if (!create && !target) return
    if (dialog) Dialog.Close()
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
      directory = await createWorktree(Server, create.id, folder.path)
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
  /** @param {string} action @param {Item} item @param {Folder} folder @param {boolean} dialog @param {UiEvent|undefined} e */
  async function perform(action, item, folder, dialog, e) {
    if (!Server.IsLive() || pending.has(item.id)) return
    pending.add(item.id)
    try {
      if (dialog && action !== "move") Dialog.Close()
      const path = "/api/session/" + Server.EncodeUri(item.id)
      if (action === "fork") {
        const response = await Server.RequestAsync("POST", path + "/fork", {}, { server: "local" })
        /** @type {unknown} */
        const json = response.json
        if (
          !response.ok ||
          !json ||
          typeof json !== "object" ||
          !("data" in json) ||
          !json.data ||
          typeof json.data !== "object" ||
          !("id" in json.data) ||
          typeof json.data.id !== "string"
        )
          throw new Error("Could not fork the session")
        Tabs.Open({ sessionId: json.data.id, server: "local" })
      } else if (action === "move") await move(folder, path, item, dialog, e)
      else {
        let input
        if (action === "rename") {
          const title = await Dialog.PromptAsync({
            title: "Rename session",
            initial: item.title,
            confirmLabel: "Rename",
          })
          if (!title?.trim() || title.trim() === item.title) return
          input = { title: title.trim() }
        } else if (action === "archive") input = { archived: true }
        else return
        const leave = action === "archive" ? leaveTarget(folder, item.id) : undefined
        const response = await Server.RequestAsync("PATCH", path, input, { server: "local" })
        if (!response.ok) throw new Error("Could not update the session")
        if (action === "archive") {
          leave?.()
          Toast.Show({
            title: "Archived " + item.title,
            actions: [{ label: "Undo", run: () => void unarchive(path, item.id) }],
          })
        }
      }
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
  /** @param {UiEvent|undefined} e @param {Item} item @param {Folder} folder @param {boolean} unread @param {boolean} dialog @param {boolean} [result] */
  async function menu(e, item, folder, unread, dialog, result = false) {
    const actions = options(e, item, folder, unread, dialog)
    const id = await Menu.OpenAsync({
      ...anchor(dialog, e),
      items: result ? [{ id: "since", title: "Since I last looked" }, ...actions.items] : actions.items,
    })
    if (id === "since") return since({ directory: folder.path, id: item.id })
    if (id) return actions.run(id)
  }
  /** @param {UiEvent|undefined} e @param {Item} item @param {Folder} folder @param {boolean} unread @param {boolean} dialog */
  function options(e, item, folder, unread, dialog) {
    const pins = data.pins.Get()
    const local = pins.local.includes(item.id)
    const global = pins.global.includes(item.id)
    /** @type {MenuEntry[]} */
    const items = [
      ...(!dialog && preview.enabled() ? [{ id: "activity", title: "Agent activity" }] : []),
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
    return { items, run: (/** @type {string} */ id) => run(id, e, item, folder, unread, dialog) }
  }
  /** @param {string} id @param {UiEvent|undefined} e @param {Item} item @param {Folder} folder @param {boolean} unread @param {boolean} dialog */
  async function run(id, e, item, folder, unread, dialog) {
    if (id === "activity") return preview.show(item.id)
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
    if (id === "fork" || id === "rename" || id === "archive" || id === "move")
      await perform(id, item, folder, dialog, e)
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
    archive: (/** @type {Item} */ item, /** @type {Folder} */ folder, /** @type {boolean} */ dialog) =>
      perform("archive", item, folder, dialog, undefined),
    move: (/** @type {Item} */ item, /** @type {Folder} */ folder) => perform("move", item, folder, true, undefined),
  }
}

module.exports = { sessionActions }
