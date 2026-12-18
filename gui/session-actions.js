/** @param {WindowContext} ctx @param {TreeData} data @param {(folder:Folder,force:boolean)=>void} expand */
function sessionActions(ctx, data, expand) {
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
  /** @param {Folder} folder @param {string} path @param {Item} item @param {UiEvent|undefined} e */
  async function move(folder, path, item, e) {
    const targets = data.groups().groups.filter((g) => g.path && g.path !== folder.path)
    const project = data.projects().find((p) => p.directories.includes(folder.path))
    const choice = await Menu.OpenAsync({
      ...(e ? { x: e.x, y: e.y } : { anchorKey: "loom-options" }),
      items: [
        ...(project ? [{ id: "create", title: "New worktree" }] : []),
        ...targets.map((g, i) => ({ id: String(i), title: g.path })),
      ],
    })
    if (!choice) return
    const target = targets.find((_, i) => String(i) === choice)
    const create = choice === "create" && project
    if (!create && !target) return
    if (
      !(await Dialog.ConfirmAsync({
        title: create ? "Move to a new worktree?" : "Move session?",
        body: `${item.title} → ${target?.path || "New worktree from HEAD"}\nA running session moves after its current step. File edits stay in the original folder.`,
        confirmLabel: "Move",
      }))
    )
      return
    if (!data.index.list().some((row) => row.id === item.id && row.directory === folder.path))
      throw new Error("The session moved or is no longer listed. Refresh and try again.")
    let directory = target?.path
    if (create) {
      const result = await Server.RequestAsync(
        "POST",
        "/api/worktree",
        { projectID: create.id, from: folder.path, branch: "HEAD" },
        { server: "local" },
      )
      /** @type {unknown} */
      const json = result.json
      if (
        !result.ok ||
        !json ||
        typeof json !== "object" ||
        !("directory" in json) ||
        typeof json.directory !== "string"
      )
        throw new Error("Could not create a worktree")
      directory = json.directory
      void data.refresh()
    }
    if (!directory) return
    const response = await Server.RequestAsync("POST", path + "/move", { directory }, { server: "local" })
    if (!response.ok) throw new Error("Could not move the session to " + directory)
    if (target) expand(target, true)
  }
  /** @param {string} action @param {Item} item @param {Folder} folder @param {boolean} dialog @param {UiEvent|undefined} e */
  async function perform(action, item, folder, dialog, e) {
    if (!Server.IsLive() || pending.has(item.id)) return
    pending.add(item.id)
    try {
      if (dialog) Dialog.Close()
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
      } else if (action === "move") await move(folder, path, item, e)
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
        } else if (action === "archive") {
          if (!(await Dialog.ConfirmAsync({ title: "Archive session?", body: item.title, confirmLabel: "Archive" })))
            return
          input = { archived: true }
        } else return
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
  /** @param {UiEvent|undefined} e @param {Item} item @param {Folder} folder @param {boolean} unread @param {boolean} dialog */
  return async (e, item, folder, unread, dialog) => {
    const id = await Menu.OpenAsync({
      ...(e ? { x: e.x, y: e.y } : { anchorKey: "loom-options" }),
      items: [
        { id: "read", title: unread ? "Mark read" : "Mark unread" },
        ...(Server.IsLive()
          ? [
              { id: "rename", title: "Rename" },
              { id: "fork", title: "Fork" },
              { id: "move", title: "Move session" },
              { id: "archive", title: "Archive" },
            ]
          : []),
        { id: "local", title: "Pin to folder" },
        { id: "global", title: "Pin to sidebar" },
        ...(item.pinned ? [{ id: "unpin", title: "Unpin" }] : []),
      ],
    })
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
    const pins = data.pins.Get()
    const next = { local: pins.local.filter((s) => s !== item.id), global: pins.global.filter((s) => s !== item.id) }
    if (id !== "unpin") next[id].push(item.id)
    data.pins.Set(next)
  }
}

module.exports = { sessionActions }
