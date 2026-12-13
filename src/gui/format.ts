// The client throws the server's declared errors as plain objects, e.g. `{ _tag, data: { message } }`.
export const serverError = (cause: unknown): { message: string; forceRequired: boolean } => {
  const data = typeof cause === "object" && cause !== null && "data" in cause ? cause.data : undefined
  if (typeof data === "object" && data !== null && "message" in data && typeof data.message === "string")
    return { message: data.message, forceRequired: "forceRequired" in data && !!data.forceRequired }
  return { message: cause instanceof Error ? cause.message : String(cause), forceRequired: false }
}

export const formatElapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (value: number) => String(value).padStart(2, "0")
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${pad(Math.floor((seconds % 3600) / 60))}m`
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`
}

export const RELATIVE_TIME_TICK_MS = 15_000
export const relativeTime = (time: number, now: number) => {
  const minutes = Math.round((now - time) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d`
  return `${Math.round(days / 30)}mo`
}

export const DAY_MS = 24 * 60 * 60 * 1000
