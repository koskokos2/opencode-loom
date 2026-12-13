import type { RpcCallOptions, RpcClient } from "@opencode/client"
import type { ServerRef } from "@opencode/plugin/gui"
import { Loom } from "./rpc"
import type { InputOf } from "./server/context"
import type { ServerHandlers } from "./server/handlers"

type Methods = (typeof Loom)["methods"]

/**
 * The Loom RPC as the GUI calls it: each method takes the input its JSON Schema describes and resolves with what its
 * server handler returns. The SDK types both as `unknown` for JSON Schema methods.
 */
export type LoomClient = Omit<RpcClient<typeof Loom>, keyof Methods> & {
  readonly [K in keyof Methods]: (
    ...args: undefined extends InputOf<K>
      ? [input?: InputOf<K>, options?: RpcCallOptions]
      : [input: InputOf<K>, options?: RpcCallOptions]
  ) => Promise<Awaited<ReturnType<ServerHandlers[K]>>>
}

/** The Loom RPC client for a server's SDK client. */
export function loomRpc(client: ServerRef["client"]): LoomClient
export function loomRpc(client: ServerRef["client"] | undefined): LoomClient | undefined
export function loomRpc(client: ServerRef["client"] | undefined): LoomClient | undefined {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the server answers each method with its handler's result
  return client?.rpc(Loom) as LoomClient | undefined
}
