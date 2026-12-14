import { createHash } from "node:crypto"
import { isAbsolute } from "node:path"
import { Schema } from "effect"
import { decode } from "../decode"
import { backupIds, inspectBackup, restoreBackup, revision } from "../git/backups"
import { commonDir } from "../git/fetch"
import { Activity, type ActivityEntry } from "../rpc/activity-types"
import type { GitResult } from "../rpc/git-types"
import type { ServerCore, TypedHandlers } from "./context"

const history = Schema.Array(Activity)
const reasonFor = (output: string) => {
  if (/conflict/i.test(output)) return "Conflict"
  if (/would be overwritten|not clean/i.test(output)) return "Local changes"
  if (/rejected|non-fast-forward/i.test(output)) return "Rejected"
  if (/authentication|permission denied/i.test(output)) return "Authentication or permissions"
  return "Git action failed"
}

export function createActivityHandlers({ ctx, queued, mutate, busy }: ServerCore) {
  const keyFor = async (directory: string) => {
    const repo = isAbsolute(directory) ? await commonDir(directory) : undefined
    if (!repo) throw new Error("Couldn't identify the repository.")
    return `activity:${createHash("sha256").update(repo).digest("hex")}`
  }
  const read = async (key: string) => decode(history, await ctx.storage.get(key)) ?? []
  const append = async (entry: ActivityEntry) => {
    const key = await keyFor(entry.directory)
    await queued(key, async () => ctx.storage.set(key, [entry, ...(await read(key))].slice(0, 100)))
  }
  // Acquire the folder lock before reading HEAD so history reads cannot reorder writes.
  const record = async <T extends GitResult>(
    directory: string,
    action: string,
    task: () => Promise<T>,
    restore?: string,
  ): Promise<T> => {
    if (!isAbsolute(directory)) return task()
    const at = Date.now()
    const before = await revision(directory)
    const result = await task()
    const after = await revision(directory)
    // Reporting a completed mutation as failed invites repeating it.
    await append({
      directory,
      action,
      at,
      duration: Date.now() - at,
      ok: result.ok,
      before: before.head,
      after: after.head,
      from: before.branch,
      to: after.branch,
      ...(result.stashBackup ? { backup: result.stashBackup } : {}),
      ...(restore && result.ok ? { restored: restore } : {}),
      ...(action === "recover" && result.ok ? { destination: result.output } : {}),
      ...(!result.ok ? { reason: reasonFor(result.output) } : {}),
    }).catch(() => undefined)
    return result
  }
  const entriesFor = async (directory: string) =>
    (await read(await keyFor(directory))).filter((entry) => entry.directory === directory)
  const available = async (directory: string, sha: string) =>
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) &&
    (await entriesFor(directory)).some((entry) => entry.backup === sha) &&
    (await backupIds(directory)).has(sha)
  const handlers = {
    gitActivity: async ({ directory }) => {
      if (!isAbsolute(directory)) throw new Error("Not an absolute path.")
      const [entries, ids] = await Promise.all([entriesFor(directory), backupIds(directory)])
      return {
        entries: entries.map((entry) => ({ ...entry, ...(entry.backup ? { available: ids.has(entry.backup) } : {}) })),
      }
    },
    gitInspectBackup: async ({ directory, sha }) => {
      if (!(await available(directory, sha))) throw new Error("Backup no longer available.")
      return inspectBackup(directory, sha)
    },
    gitRestoreBackup: ({ directory, sha, separate }) =>
      mutate(directory, async () => {
        if (busy.has(directory)) return { ok: false, output: "Another git action is still running here." }
        busy.add(directory)
        try {
          if (!(await available(directory, sha))) return { ok: false, output: "Backup no longer available." }
          return await record(
            directory,
            separate ? "recover" : "restore",
            () => restoreBackup(directory, sha, separate),
            sha,
          )
        } finally {
          busy.delete(directory)
        }
      }),
  } satisfies Partial<TypedHandlers>
  return { record, handlers }
}
