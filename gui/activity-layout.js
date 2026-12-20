// Rune exposes the panel width but not the sidebar slot bounds. Allow 200
// points for controls inside the standard 226-point row, including gaps.
/** @param {{waiting:number,running:number,unread:number,pr:number}} sizes @param {boolean} counts */
function foldedGroups(sizes, counts) {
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
  for (const kind of /** @type {const} */ (["running", "unread", "pr"])) {
    if (width() <= 200) break
    if (sizes[kind] > 1) folded.add(kind)
  }
  return folded
}
module.exports = { foldedGroups }
