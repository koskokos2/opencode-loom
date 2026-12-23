const { progressToast } = require("./busy-buttons")

const WHOLE = "whole-conversation"
const PAGES = 10

/** @param {unknown} raw */
function decodePrompt(raw) {
  if (!raw || typeof raw !== "object" || !("type" in raw) || raw.type !== "user") return
  if (!("id" in raw) || typeof raw.id !== "string" || !("text" in raw) || typeof raw.text !== "string") return
  const time = "time" in raw && raw.time && typeof raw.time === "object" ? raw.time : undefined
  const created = time && "created" in time && typeof time.created === "number" ? time.created : 0
  if (raw.text.trim()) return { id: raw.id, text: raw.text, created }
}

/** The session's prompts, newest first. @param {ServerService} server @param {string} path */
async function prompts(server, path) {
  const found = []
  let cursor = ""
  for (let page = 0; page < PAGES; page++) {
    const query = cursor ? "cursor=" + server.EncodeUri(cursor) : "order=desc&type=user"
    const reply = await server.RequestAsync("GET", `${path}/message?limit=100&${query}`, undefined, { server: "local" })
    /** @type {unknown} */
    const json = reply.json
    if (!reply.ok || !json || typeof json !== "object" || !("data" in json) || !Array.isArray(json.data))
      throw new Error("Could not read the session’s messages")
    for (const raw of json.data) {
      const prompt = decodePrompt(raw)
      if (prompt) found.push(prompt)
    }
    const info = "cursor" in json ? json.cursor : undefined
    cursor = info && typeof info === "object" && "next" in info && typeof info.next === "string" ? info.next : ""
    if (!cursor) break
  }
  return found
}

/** @param {WindowContext} ctx */
function createFork(ctx) {
  const { Composer, Dialog, I18n, Server, Sessions, Tabs, Toast } = ctx.services
  /** @type {TaskHandle|undefined} */
  let timer
  ctx.Disposing.Connect(() => timer?.cancel())
  // Tabs.Open returns before Desktop switches, so wait for the fork's own composer.
  /** @param {string} id @param {string} text */
  function restore(id, text) {
    let attempts = 0
    timer?.cancel()
    function follow() {
      const session = Sessions.Routed()
      if (session?.serverId === "local" && session.id === id && Composer.Active()) return Composer.SetText(text)
      if (++attempts < 50) timer = task.delay(0.1, follow)
    }
    timer = task.delay(0.05, follow)
  }
  // The fork keeps the history above the chosen prompt and opens with that
  // prompt back in its composer.
  /** @param {string} path @param {()=>void} close */
  return async function fork(path, close) {
    const list = await prompts(Server, path)
    const choice = await Dialog.SelectAsync({
      title: "Fork from message",
      placeholder: "Choose where the fork starts",
      options: [
        { value: WHOLE, label: "Whole conversation" },
        ...list.map(({ id, text, created }) => ({
          value: id,
          label: text.replace(/\s+/g, " ").trim().slice(0, 200),
          description: created ? I18n.Date(created, "monthDayTime") : undefined,
        })),
      ],
    })
    if (!choice) return
    close()
    const finish = progressToast(Toast, "Forking session")
    const prompt = list.find((entry) => entry.id === choice)
    const response = await Server.RequestAsync("POST", path + "/fork", prompt ? { before: prompt.id } : {}, {
      server: "local",
    }).finally(finish)
    /** @type {unknown} */
    const json = response.json
    const data = response.ok && json && typeof json === "object" && "data" in json ? json.data : undefined
    if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string")
      throw new Error("Could not fork the session")
    Tabs.Open({ sessionId: data.id, server: "local" })
    if (prompt) restore(data.id, prompt.text)
  }
}
module.exports = { createFork, prompts }
