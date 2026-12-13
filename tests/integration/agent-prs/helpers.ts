import type { GhRule } from "../../support/fake-gh"
import type { LoomEvent } from "../../support/plugin-host"
import type { AgentPr } from "../../support/seams"

export type OpenPr = AgentPr & { sessionID: string }

/** GitHub's answer to the plugin's check that a pull request exists. */
export const prExistsRule: GhRule = {
  args: ["graphql", "/pullRequest\\(number:\\$number\\)/"],
  json: { data: { repository: { pullRequest: { number: 1 } } } },
}

export const openPrs = (events: LoomEvent[]) =>
  events.filter((event) => event.event === "openPr").map((event) => event.data as OpenPr)

/**
 * Sessions as the host's `session.get` returns them: each one maps to its parent, or to null for a session the user
 * started. Every session works in `directory`. Unknown sessions are rejected, as the host does.
 */
export function sessionTree(parents: Record<string, string | null>, directory = "/work/acme-web") {
  const asked: string[] = []
  return {
    asked,
    get: async ({ sessionID }: { sessionID: string }) => {
      asked.push(sessionID)
      if (!(sessionID in parents)) throw new Error(`No session ${sessionID}`)
      const parentID = parents[sessionID]
      return { id: sessionID, location: { directory }, ...(parentID ? { parentID } : {}) }
    },
  }
}

export async function waitFor(check: () => boolean, ms = 5_000) {
  const started = performance.now()
  while (!check()) {
    if (performance.now() - started > ms) throw new Error("Timed out")
    await Bun.sleep(5)
  }
}

/** Lets pending promise callbacks run, for asserting that something did not happen. */
export const settle = () => Bun.sleep(50)
