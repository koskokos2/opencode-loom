// A mark's button: its 14px box with 3px either side.
const BUTTON = 20

/** The space between groups. Marks are spaced by their buttons; counts need a little more. @param {Set<string>} folded */
const groupGap = (folded) => (folded.size ? 4 : 0)

/** @param {{waiting:number,error:number,running:number,unread:number,pr:number}} sizes @param {boolean} counts @param {number} available */
function foldedGroups(sizes, counts, available = 200) {
  const kinds = /** @type {const} */ (["waiting", "error", "running", "unread", "pr"])
  const folded = new Set(kinds.filter((kind) => counts || (kind !== "pr" && sizes[kind] > 3)))
  const width = () =>
    kinds.reduce((sum, kind) => {
      const n = sizes[kind]
      if (!n) return sum
      const marks = folded.has(kind) ? BUTTON + 4 + String(n).length * 7 : BUTTON * n
      return sum + marks + groupGap(folded)
    }, 0)
  for (const kind of /** @type {const} */ (["running", "unread", "pr", "error", "waiting"])) {
    if (width() <= available) break
    if (sizes[kind] > 1) folded.add(kind)
  }
  return folded
}
module.exports = { foldedGroups, groupGap }
