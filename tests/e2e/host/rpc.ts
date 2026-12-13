// What `client.rpc(Loom)` returns in OpenCode, over the dev server's bridge to the plugin's server part: each method
// posts its input to `/__loom/rpc/<method>`, and `events.on` follows the events the server part emits.

type EventPayload = { type: string; data: unknown }
type Listener = (event: EventPayload) => void

const listeners = new Map<string, Set<Listener>>()
let source: EventSource | undefined
let pluginId = ""

const follow = () => {
  if (source) return
  source = new EventSource("/__loom/events")
  source.onmessage = (message) => {
    const { event, data } = JSON.parse(message.data as string) as { event: string; data: unknown }
    for (const listener of listeners.get(event) ?? []) listener({ type: `rpc.${pluginId}.${event}`, data })
  }
}

let inFlight = 0
/** RPC calls still waiting for the server, for the page's idle probe. */
export const rpcInFlight = () => inFlight

export function createRpc(definition: { id: string }) {
  pluginId = definition.id
  const events = {
    on: (name: string, handler: Listener, options?: { signal?: AbortSignal }) => {
      follow()
      let set = listeners.get(name)
      if (!set) listeners.set(name, (set = new Set()))
      set.add(handler)
      const off = () => void set.delete(handler)
      options?.signal?.addEventListener("abort", off, { once: true })
      return off
    },
    subscribe: () => {
      throw new Error("The stand-in host only supports events.on")
    },
  }
  return new Proxy({ events } as Record<string, unknown>, {
    get(target, method) {
      if (typeof method !== "string") return undefined
      if (method in target) return target[method]
      // Not a thenable: `await client.rpc(Loom)` must not try to call `then`.
      if (method === "then") return undefined
      return async (input?: unknown, options?: { signal?: AbortSignal }) => {
        inFlight++
        try {
          const response = await fetch(`/__loom/rpc/${method}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(input ?? {}),
            signal: options?.signal,
          })
          const body = (await response.json()) as { result?: unknown; error?: string }
          if (!response.ok) throw new Error(body.error ?? `RPC ${method} failed`)
          return body.result
        } finally {
          inFlight--
        }
      }
    },
  })
}
