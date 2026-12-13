import type { RpcClient } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import { plugin, type Loom } from "./seams"

export type LoomEvent = { event: keyof (typeof Loom)["events"]; data: unknown }
export type LoomRpc = RpcClient<typeof Loom>

/** A tool the plugin added through `ctx.tool.transform`. */
export type AddedTool = {
  name: string
  description: string
  input: unknown
  execute: (input: unknown, context: { sessionID: string }) => Promise<{ content: string }>
}
export type ToolHook = (event: Record<string, unknown>) => void

/** The plugin's key-value storage, in memory. */
export function memoryStorage(initial: Record<string, unknown> = {}) {
  const entries = new Map(Object.entries(initial))
  return {
    entries,
    get: async (key: string) => entries.get(key),
    set: async (key: string, value: unknown) => void entries.set(key, value),
    remove: async (key: string) => void entries.delete(key),
    scan: async ({ prefix = "", limit = Infinity }: { prefix?: string; limit?: number } = {}) => ({
      entries: [...entries]
        .filter(([key]) => key.startsWith(prefix))
        .slice(0, limit)
        .map(([key, value]) => ({ key, value })),
    }),
  }
}

/**
 * Parts of OpenCode's plugin context a test can replace. Each defaults to a stand-in that behaves like a host with
 * nothing configured: no sessions, no MCP servers or tools, no model, and empty storage.
 */
export type HostOverrides = {
  storage?: ReturnType<typeof memoryStorage>
  session?: { get: (input: { sessionID: string }) => Promise<unknown> }
  generateText?: (input: { prompt: string }, options?: { signal?: AbortSignal }) => Promise<unknown>
  toolList?: () => Promise<unknown>
  mcp?: Record<string, unknown>
  integration?: Record<string, unknown>
  /** Any other context domain, merged over the defaults last. */
  extra?: Record<string, unknown>
}

/**
 * Starts the plugin with a stand-in host. The RPC handlers it registers are returned typed as the sidebar's client
 * sees them: called directly, a handler returns what the client call would resolve to, so results are `unknown` until
 * cast to their `src/rpc` types. Every emitted event lands in `events`; tools and tool hooks it adds are captured.
 * `dispose` runs the cleanup `setup` returned.
 */
export async function startPlugin(overrides: HostOverrides = {}) {
  let rpc: LoomRpc | undefined
  const events: LoomEvent[] = []
  const tools: AddedTool[] = []
  const hooks: Record<string, ToolHook[]> = {}
  const storage = overrides.storage ?? memoryStorage()
  const host = {
    rpc: {
      register: async (_definition: unknown, handlers: unknown) => {
        rpc = handlers as LoomRpc
        return {
          events: {
            emit: async (event: LoomEvent["event"], data: unknown) => {
              events.push({ event, data })
            },
          },
        }
      },
    },
    tool: {
      transform: async (edit: (editor: { add: (tool: AddedTool) => void }) => void) =>
        edit({ add: (tool) => tools.push(tool) }),
      hook: async (name: string, handler: ToolHook) => {
        ;(hooks[name] ??= []).push(handler)
      },
      list: overrides.toolList ?? (async () => []),
    },
    storage,
    session: overrides.session ?? { get: async () => Promise.reject(new Error("No such session")) },
    experimental: {
      generate: {
        text: overrides.generateText ?? (async () => Promise.reject(new Error("No model configured"))),
      },
    },
    mcp: overrides.mcp ?? { list: async () => [] },
    integration: overrides.integration ?? {},
    ...overrides.extra,
  }
  const cleanup = await plugin.setup(host as unknown as Plugin.Context)
  if (!rpc) throw new Error("The plugin registered no RPC handlers")
  /** Runs every handler the plugin registered for a tool hook, as OpenCode does around a tool call. */
  const runHook = (name: string, event: Record<string, unknown>) => {
    for (const handler of hooks[name] ?? []) handler(event)
  }
  const signal = () => ({ signal: new AbortController().signal })
  /** Shuts the plugin down the way OpenCode does when it unloads it. */
  const dispose = async () => {
    if (typeof cleanup === "function") await cleanup()
  }
  return { rpc, events, tools, hooks, runHook, storage, signal, dispose }
}

export type PluginHost = Awaited<ReturnType<typeof startPlugin>>
