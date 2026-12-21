/** @param {{waiting:number,running:number,unread:number,pr:number}} sizes @param {boolean} counts @param {number} available */
function foldedGroups(sizes, counts, available = 200) {
  const kinds = /** @type {const} */ (["waiting", "running", "unread", "pr"])
  const folded = new Set(kinds.filter((kind) => counts || (kind !== "pr" && sizes[kind] > 3)))
  const widths = { waiting: 18, running: 16, unread: 13, pr: 20 }
  const width = () =>
    kinds.reduce((sum, kind) => {
      const n = sizes[kind]
      if (!n) return sum
      const marks = folded.has(kind) ? widths[kind] + 4 + String(n).length * 7 : widths[kind] * n
      return sum + marks + 6
    }, 0)
  for (const kind of /** @type {const} */ (["running", "unread", "pr", "waiting"])) {
    if (width() <= available) break
    if (sizes[kind] > 1) folded.add(kind)
  }
  return folded
}
module.exports = { foldedGroups }
