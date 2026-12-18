/** @param {ServerService} server @param {string} directory */
async function newSession(server, directory) {
  const response = await server.RequestAsync("POST", "/api/session", { location: { directory } }, { server: "local" })
  /** @type {unknown} */
  const result = response.json
  if (
    !response.ok ||
    !result ||
    typeof result !== "object" ||
    !("data" in result) ||
    !result.data ||
    typeof result.data !== "object" ||
    !("id" in result.data) ||
    typeof result.data.id !== "string" ||
    !result.data.id
  )
    throw new Error("Could not create a local session.")
  return result.data.id
}
module.exports = { newSession }
