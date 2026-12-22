const { hasDetails } = require("./folder-details")

/** The gap above a folder or group. @param {TreeRow[]} rows @param {number} i */
function spacing(rows, i) {
  return !i || (rows[i - 1].collection && rows[i - 1].open) || rows[i - 1].global
    ? 0
    : rows[i - 1].open === false
      ? 3
      : 10
}
/** The height of a folder's name at the chosen size. @param {TreeData} data */
const nameLine = (data) => Math.ceil(data.prefs.folderSize.Get().px * 1.25)
/** @param {TreeData} data @param {string} path */
const folderHeight = (data, path) => Math.max(30, nameLine(data) + 10 + (hasDetails(data, path) ? 17 : 0))
const SESSION = 26
const MORE = 24
const PINS_END = 20

// Desktop reports a drag in the dragged row's own coordinates and nothing about
// the rows it passes, so finding the one underneath takes every row's height.
/** @param {TreeData} data @param {TreeRow[]} rows @param {number} i */
function rowHeight(data, rows, i) {
  const { collection, open, more, group, global } = rows[i]
  if (collection) return spacing(rows, i) + (open ? 24 : nameLine(data) + 26)
  if (open !== undefined) return spacing(rows, i) + folderHeight(data, group.path)
  if (more !== undefined) return MORE
  return SESSION + (global && !rows.at(i + 1)?.global ? PINS_END : 0)
}

/** The row `y` points below the top of the folder drawn at row `from`.
 * @param {TreeData} data @param {TreeRow[]} rows @param {number} from @param {number} y */
function rowAt(data, rows, from, y) {
  let i = from
  let rest = y + spacing(rows, from)
  while (rest < 0 && i > 0) rest += rowHeight(data, rows, --i)
  while (i < rows.length && rest >= rowHeight(data, rows, i)) rest -= rowHeight(data, rows, i++)
  return rest < 0 || i >= rows.length ? undefined : i
}
module.exports = { spacing, nameLine, folderHeight, rowHeight, rowAt }
