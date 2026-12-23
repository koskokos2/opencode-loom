import type { ConvoRead } from "./types"

type ReadRow = { key: string; read: readonly ConvoRead[] }
export const READ_PRS_KEPT = 100
/** Read marks saved for all PRs together, about 600 KB. */
export const READ_MARKS_KEPT = 10_000

/**
 * The saved read marks with a PR's changed. The PR moves to the end, and once there are too many marks the PRs changed
 * longest ago lose theirs, so a PR with a very long conversation still keeps all of its own.
 */
export function changeReadMarks(
  list: readonly ReadRow[],
  key: string,
  change: { read?: readonly ConvoRead[]; unread?: readonly string[] },
): { key: string; read: ConvoRead[] }[] {
  const before = list.find((row) => row.key === key)?.read ?? []
  const added = change.read ?? []
  const dropped = new Set([...(change.unread ?? []), ...added.map((entry) => entry.id)])
  const read = [...before.filter((entry) => !dropped.has(entry.id)), ...added].slice(-READ_MARKS_KEPT)
  const rows = [...list.filter((row) => row.key !== key), ...(read.length > 0 ? [{ key, read }] : [])].slice(
    -READ_PRS_KEPT,
  )
  let total = rows.reduce((sum, row) => sum + row.read.length, 0)
  let first = 0
  while (total > READ_MARKS_KEPT) total -= rows[first++].read.length
  return rows.slice(first).map((row) => ({ key: row.key, read: row.read.map(({ id, at }) => ({ id, at })) }))
}
