import type { ServerRef } from "@opencode/plugin/gui"

type SessionInfo = ReturnType<ServerRef["data"]["session"]["get"]>

/** A session the server has loaded. The SDK types `session.get` as always finding one, but it is undefined for others. */
export const loadedSession = (data: ServerRef["data"] | undefined, sessionID: string): SessionInfo | undefined =>
  data?.session.get(sessionID)
