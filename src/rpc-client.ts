import type { RpcCallOptions, RpcClient, RpcEventPayload } from "@opencode/client"
import type { ServerRef } from "@opencode/plugin/gui"
import { Loom } from "./rpc"
import type { SchemaType } from "./rpc/schema-type"
import type { InputOf } from "./server/context"
import type { ServerHandlers } from "./server/handlers"

type Methods = (typeof Loom)["methods"]

/**
 * The Loom RPC as the GUI calls it: each method takes the input its JSON Schema describes and resolves with what its
 * server handler returns. The SDK types both as `unknown` for JSON Schema methods.
 */
export type LoomClient = Omit<RpcClient<typeof Loom>, keyof Methods | "events"> & {
  readonly events: LoomEvents
} & {
  readonly [K in keyof Methods]: (
    ...args: undefined extends InputOf<K>
      ? [input?: InputOf<K>, options?: RpcCallOptions]
      : [input: InputOf<K>, options?: RpcCallOptions]
  ) => Promise<Awaited<ReturnType<ServerHandlers[K]>>>
}

type Events = (typeof Loom)["events"]

/** The RPC's events, with each one's data typed from its JSON Schema. */
type LoomEvents = {
  readonly on: <Name extends keyof Events>(
    name: Name,
    handler: (
      event: Omit<RpcEventPayload<typeof Loom, Name>, "data"> & { data: SchemaType<Events[Name]["schema"]> },
    ) => unknown,
    options?: Pick<RpcCallOptions, "signal">,
  ) => () => void
}

/** The Loom RPC client for a server's SDK client. */
export function loomRpc(client: ServerRef["client"]): LoomClient
export function loomRpc(client: ServerRef["client"] | undefined): LoomClient | undefined
export function loomRpc(client: ServerRef["client"] | undefined): LoomClient | undefined {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the server answers each method with its handler's result
  return client?.rpc(Loom) as LoomClient | undefined
}
