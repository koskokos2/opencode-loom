import { afterEach, beforeAll } from "bun:test"
import { ghCalls, graphqlQuery, resetGh, type GhCall } from "../../support/fake-gh"
import { startPlugin, type PluginHost } from "../../support/plugin-host"
import type { GitResult } from "../../support/seams"

export const SHA = "0123456789abcdef0123456789abcdef01234567"
export const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98"

/** Starts one plugin per test file and clears the fake `gh` and the collected events after each test. */
export function usePlugin() {
  const host = {} as PluginHost
  beforeAll(async () => {
    Object.assign(host, await startPlugin())
  })
  afterEach(() => {
    resetGh()
    host.events.length = 0
  })
  return host
}

/** Calls an RPC handler the way the sidebar does and returns its result as a `GitResult`. */
export const call = async <T = GitResult>(host: PluginHost, method: keyof PluginHost["rpc"], input: unknown) => {
  const handler = host.rpc[method] as unknown as (input: unknown, options: { signal: AbortSignal }) => Promise<unknown>
  return (await handler(input, host.signal())) as T
}

/** The `-f`/`-F` fields of a `gh api` call, keyed by name; `query` is left out. */
export function fields(ghCall: GhCall) {
  const values: Record<string, string> = {}
  ghCall.args.forEach((arg, i) => {
    const flag = ghCall.args[i - 1]
    if (flag !== "-f" && flag !== "-F") return
    const at = arg.indexOf("=")
    const name = arg.slice(0, at)
    if (name !== "query") values[name] = arg.slice(at + 1)
  })
  return values
}

/** The typed (`-F`) field names of a `gh api` call. */
export const typedFields = (ghCall: GhCall) =>
  ghCall.args.flatMap((arg, i) => (ghCall.args[i - 1] === "-F" ? [arg.slice(0, arg.indexOf("="))] : []))

/** The GraphQL operation a call ran, such as `resolveReviewThread`: the first field selected by its query. */
export const operation = (ghCall: GhCall) => /\{\s*(\w+)/.exec(graphqlQuery(ghCall) ?? "")?.[1]

export const operations = () => ghCalls().map(operation)
