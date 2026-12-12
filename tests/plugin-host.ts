import type { RpcClient } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import plugin from "../src/index"
import type { Loom } from "../src/rpc"

export type LoomEvent = { event: keyof (typeof Loom)["events"]; data: unknown }

/**
 * Starts the plugin with a stand-in host that implements only RPC registration and tool hooks. The handlers it
 * registers are returned typed as the sidebar's client sees them: called directly, a handler returns what the client
 * call would resolve to, so results are `unknown` until cast to their `src/rpc` types. Every emitted event lands in
 * `events`.
 */
export async function startPlugin() {
  let rpc: RpcClient<typeof Loom> | undefined
  const events: LoomEvent[] = []
  const host = {
    rpc: {
      register: async (_definition: unknown, handlers: unknown) => {
        rpc = handlers as RpcClient<typeof Loom>
        return {
          events: {
            emit: async (event: LoomEvent["event"], data: unknown) => {
              events.push({ event, data })
            },
          },
        }
      },
    },
    tool: { transform() {}, hook() {} },
  }
  await plugin.setup(host as unknown as Plugin.Context)
  if (!rpc) throw new Error("The plugin registered no RPC handlers")
  return { rpc, events }
}
