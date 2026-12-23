/** @typedef {Pick<ModelEntry,"providerId"|"modelId"|"name"|"providerName">} LocalModel */

/** @param {unknown} value @returns {Record<string,unknown>[]} */
function entries(value) {
  if (!value || typeof value !== "object" || !("data" in value) || !Array.isArray(value.data)) return []
  const data = /** @type {unknown[]} */ (value.data)
  return data.flatMap((entry) => (entry && typeof entry === "object" ? [{ ...entry }] : []))
}

/** The models Desktop would list for a server, from that server's replies.
 * @param {unknown} models @param {unknown} [providers] @returns {LocalModel[]} */
function decodeModels(models, providers) {
  const names = new Map(entries(providers).map((provider) => [provider.id, provider.name]))
  return entries(models).flatMap(({ providerID, id, name, enabled, status }) => {
    if (typeof providerID !== "string" || typeof id !== "string" || enabled === false || status === "deprecated")
      return []
    const providerName = names.get(providerID)
    return [
      {
        providerId: providerID,
        modelId: id,
        name: (typeof name === "string" && name.replace("(latest)", "").trim()) || id,
        providerName: typeof providerName === "string" ? providerName : undefined,
      },
    ]
  })
}

/** Whether `Models` and `Composer` speak for the local server, where new sessions open. They follow the window.
 * @param {WindowContext} ctx */
const onLocalServer = (ctx) => (ctx.services.Servers.Current() || "local") === "local"

/** @param {WindowContext} ctx @returns {Promise<{models:LocalModel[],reply:unknown}>} */
async function readLocalModels({ services: { Server } }) {
  /** @param {string} path */
  const get = (path) => Server.RequestAsync("GET", path, undefined, { server: "local" })
  const [models, providers] = await Promise.all([get("/api/model"), get("/api/provider").catch(() => undefined)])
  if (!models.ok) throw new Error("Could not read the local server's models")
  return { models: decodeModels(models.json, providers?.ok ? providers.json : undefined), reply: models.json }
}

module.exports = { decodeModels, onLocalServer, readLocalModels }
