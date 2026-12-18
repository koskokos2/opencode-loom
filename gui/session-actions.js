/** @param {WindowContext} ctx @param {TreeData} data */
function sessionActions(ctx, data) {
  const { Server, Dialog, Tabs } = ctx.services
  const pending = new Set()
  /** @param {string} action @param {Item} item @param {boolean} dialog */
  return async (action, item, dialog) => {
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
      } else {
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
        const response = await Server.RequestAsync("PATCH", path, input, { server: "local" })
        if (!response.ok) throw new Error("Could not update the session")
      }
      data.invalidate()
    } catch (error) {
      await Dialog.AlertAsync({
        title: "Session action failed",
        body: error instanceof Error ? error.message : "Please try again.",
      })
    } finally {
      pending.delete(item.id)
    }
  }
}

module.exports = { sessionActions }
