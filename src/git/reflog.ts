import type { ActivityEntry } from "../rpc/activity-types"
import { capture } from "./run"

export type ActivityRow = ActivityEntry & { reflog?: boolean; subject?: string }

// A reflog message can contain a clone URL or a whole command. Only expose known actions and checkout refs.
function actionFor(message: string) {
  if (message.startsWith("commit (amend)")) return "amend"
  if (/^commit(?: |:)/.test(message)) return "commit"
  if (message.startsWith("checkout:")) return "switch"
  if (message.startsWith("merge ")) return "merge"
  if (message.startsWith("rebase ")) return "rebase"
  if (message.startsWith("cherry-pick:")) return "cherryPick"
  if (message.startsWith("revert:")) return "revert"
  if (message.startsWith("clone:")) return "clone"
  if (message.startsWith("reset:")) return "reset"
  if (/^pull(?: |:)/.test(message)) return "pull"
  return "head"
}

export async function readReflog(directory: string): Promise<ActivityRow[]> {
  // HEAD belongs to this checkout. Branch reflogs and the stash stack are shared across worktrees.
  const output = await capture(directory, [
    "reflog",
    "show",
    "-101",
    "--no-show-signature",
    "--no-notes",
    "--no-color",
    "--date=unix",
    "--format=%H%x00%gD%x00%gs%x00%s",
    "HEAD",
    "--",
  ])
  if (!output) return []
  const lines = output
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\0"))
  const rows: ActivityRow[] = []
  for (const [index, fields] of lines.slice(0, 100).entries()) {
    if (fields.length !== 4) continue
    const [after, selector, message, subject] = fields
    const seconds = selector.match(/@\{(\d+)\}$/)?.[1]
    if (!seconds) continue
    const before = lines[index + 1]?.[0] ?? ""
    const action = actionFor(message)
    const checkout = /^checkout: moving from (\S+) to (\S+)$/.exec(message)
    rows.push({
      directory,
      action,
      at: Number(seconds) * 1000,
      duration: 0,
      ok: true,
      before,
      after,
      from: checkout?.[1] ?? "",
      to: checkout?.[2] ?? "",
      reflog: true,
      subject: subject.slice(0, 180),
    })
  }
  return rows
}

function sameOperation(entry: ActivityEntry, row: ActivityRow) {
  if (entry.after !== row.after || (!entry.ok && entry.before === entry.after)) return false
  if (row.at > entry.at + entry.duration || row.at + 1000 <= entry.at) return false
  // Several branches can point at the same commit, even before and after a checkout.
  if (row.action === "switch") {
    return (
      (entry.action === "switch" || entry.action === "review") &&
      (!entry.to || entry.to === row.to) &&
      (!entry.from || entry.from === row.from)
    )
  }
  return entry.action === row.action || (entry.action === "commitPush" && row.action === "commit")
}

export function mergeActivity(saved: readonly ActivityEntry[], recent: ActivityRow[]): ActivityRow[] {
  const remaining = new Set(saved)
  const rows = recent.map((row) => {
    const match = saved.find((entry) => remaining.has(entry) && sameOperation(entry, row))
    if (!match) return { at: row.at, item: row }
    remaining.delete(match)
    return { at: row.at, item: { ...match, subject: row.subject } }
  })
  // Preserve reflog order within each second, even when a matching Loom operation has millisecond precision.
  return [...Array.from(remaining, (item) => ({ at: item.at, item })), ...rows]
    .sort((a, b) => b.at - a.at)
    .map(({ item }) => item)
}
