/** @param {{waiting:number,error:number,running:number,unread:number,pr:number}} sizes @param {boolean} counts @param {number} available */
function foldedGroups(sizes, counts, available = 200) {
  const kinds = /** @type {const} */ (["waiting", "error", "running", "unread", "pr"])
  const folded = new Set(kinds.filter((kind) => counts || (kind !== "pr" && sizes[kind] > 3)))
  const widths = { waiting: 18, error: 18, running: 16, unread: 13, pr: 20 }
  const width = () =>
    kinds.reduce((sum, kind) => {
      const n = sizes[kind]
      if (!n) return sum
      const marks = folded.has(kind) ? widths[kind] + 4 + String(n).length * 7 : widths[kind] * n
      return sum + marks + 6
    }, 0)
  for (const kind of /** @type {const} */ (["running", "unread", "pr", "error", "waiting"])) {
    if (width() <= available) break
    if (sizes[kind] > 1) folded.add(kind)
  }
  return folded
}

// Drawn widths of the marks, which are narrower than the 14px folder and pin icons below them.
const MARKS = { waiting: 12, error: 12, running: 10, unread: 7, pr: 14 }

/** Left padding that centres the strip's first mark over the rows' icons. They start 8px in, and each mark's button
 * already pads it by 3px. @param {keyof typeof MARKS} first */
const leadInset = (first) => 5 + (14 - MARKS[first]) / 2

module.exports = { foldedGroups, leadInset }
