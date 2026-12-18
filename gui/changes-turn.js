/** @param {unknown} json @returns {import("../src/changes-panel/modes").TurnFile[]} */
function turnFiles(json) {
  if (!json || typeof json !== "object" || !("data" in json) || !Array.isArray(json.data))
    throw Error("Missing session diff")
  const count = (/** @type {unknown} */ n) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0)
  /** @type {import("../src/changes-panel/modes").TurnFile[]} */
  const files = []
  for (const item of /** @type {unknown[]} */ (json.data)) {
    if (
      !item ||
      typeof item !== "object" ||
      ("more" in item && item.more) ||
      !("file" in item) ||
      typeof item.file !== "string" ||
      !("patch" in item) ||
      typeof item.patch !== "string"
    )
      continue
    const status = "status" in item ? item.status : undefined
    files.push({
      path: item.file,
      status: status === "added" ? "A" : status === "deleted" ? "D" : "M",
      added: count("additions" in item && item.additions),
      deleted: count("deletions" in item && item.deletions),
      patch: item.patch,
    })
  }
  return files
}
/** @param {WindowContext} ctx @param {string} id */
async function lastTurn(ctx, id) {
  const { Server, Sessions } = ctx.services
  const session = Sessions.Routed()
  if (session?.serverId !== "local" || session.id !== id) throw Error("Session changed")
  const response = await Server.RequestAsync(
    "GET",
    "/api/session/" + Server.EncodeUri(id) + "/diff?context=20",
    undefined,
    { server: "local" },
  )
  if (!response.ok) throw Error("Session diff unavailable")
  return turnFiles(response.json)
}
module.exports = { turnFiles, lastTurn }
