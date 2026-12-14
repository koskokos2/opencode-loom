import { isAbsolute } from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { Loom } from "../rpc"
import type { GitResult } from "../rpc/git-types"
import type { SchemaType } from "../rpc/schema-type"
import { createActivityHandlers } from "./activity-handlers"

declare const register: Plugin.Context["rpc"]["register"]
type Registration = Awaited<ReturnType<typeof register<typeof Loom>>>
/** Every handler the plugin registers for the Loom RPC, by method. */
export type LoomHandlers = Parameters<typeof register<typeof Loom>>[1]
type Methods = (typeof Loom)["methods"]
/** A method's input as its JSON Schema in the contract describes it, which is what the GUI sends. */
export type InputOf<K extends keyof Methods> = SchemaType<Methods[K]["input"]>
/** The handlers, each with its input typed from the contract. */
export type TypedHandlers = {
  [K in keyof LoomHandlers]: LoomHandlers[K] extends (input: never, ...rest: infer Rest) => infer Out
    ? (input: InputOf<K>, ...rest: Rest) => Out
    : never
}
/**
 * The handlers as the RPC registers them. The SDK types a JSON Schema input as `unknown`; these handlers take what the
 * method's schema describes, which is what the GUI sends.
 */
export const asLoomHandlers = (handlers: TypedHandlers): LoomHandlers =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each handler's input is typed from its schema
  handlers as LoomHandlers
/** The Loom RPC's events. Handlers are created before the RPC is registered, so they emit through this. */
export type Events = Registration["events"]

/** What the plugin's handlers share. */
export type Server = ReturnType<typeof createServer>
export type ServerCore = ReturnType<typeof createCore>

export function createServer(ctx: Plugin.Context, registration: () => Registration) {
  const core = createCore(ctx, registration)
  return { ...core, activity: createActivityHandlers(core) }
}

function createCore(ctx: Plugin.Context, registration: () => Registration) {
  const events: Events = { emit: (...args) => registration().events.emit(...args) }
  const busy = new Set<string>()
  // Staging changes for one folder run in click order, so quick toggles never race for git's index lock.
  const queues = new Map<string, Promise<unknown>>()
  const queued = <T>(directory: string, task: () => Promise<T>): Promise<T> => {
    const next = (queues.get(directory) ?? Promise.resolve()).then(task, task)
    queues.set(
      directory,
      next.catch(() => undefined),
    )
    return next
  }
  const mutate = (directory: string, task: () => Promise<GitResult>) =>
    isAbsolute(directory)
      ? queued(directory, task).then((result) => {
          void events.emit("changed", { directory })
          return result
        })
      : Promise.resolve({ ok: false, output: "Not an absolute path." })
  return { ctx, busy, queued, mutate, events }
}
