/** The session and those above it, nearest first. `known` is an earlier answer for the same session, kept if Desktop has
 * since let go of a parent.
 * @param {SessionsService} sessions @param {string|undefined} id @param {string[]} [known] */
function family(sessions, id, known = []) {
  /** @type {string[]} */
  const ids = []
  for (let next = id; next && !ids.includes(next); next = sessions.Get(next, "local")?.parentId) ids.push(next)
  return known[0] === id && known.length > ids.length ? known : ids
}
module.exports = { family }
