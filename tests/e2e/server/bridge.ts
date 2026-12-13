// The server half of the stand-in host: runs the plugin's real server part (the default export of src/index.ts) the way
// OpenCode would, and answers the page over HTTP. The page's RPC client posts each call to `/__loom/rpc/<method>`, and
// events the plugin emits stream back on `/__loom/events`. Test-only routes rebuild the fixture and read its git state.
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Plugin as VitePlugin } from "vite"
import type { Plugin } from "@opencode/plugin"
import { execFileSync } from "node:child_process"
import { ghCalls } from "../../support/fake-gh"
import { plugin } from "../../support/seams"
import { buildFixture, type Fixture } from "./fixture"

// Connect middleware and timers ignore a callback's promise; this runs the async work on its own, as before.
const detached =
  <A extends unknown[]>(run: (...args: A) => Promise<unknown>) =>
  (...args: A): void =>
    void run(...args)

type Handler = (input: unknown, context: { signal: AbortSignal }) => Promise<unknown>

const memoryStorage = () => {
  const entries = new Map<string, unknown>()
  return {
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

async function startServerPlugin(emit: (event: string, data: unknown) => void) {
  let handlers: Record<string, Handler> | undefined
  const host = {
    rpc: {
      register: async (_definition: unknown, registered: Record<string, Handler>) => {
        handlers = registered
        return { events: { emit: async (event: string, data: unknown) => emit(event, data) } }
      },
    },
    tool: { transform: async () => {}, hook: async () => {}, list: async () => [] },
    storage: memoryStorage(),
    session: { get: async () => Promise.reject(new Error("No such session")) },
    experimental: { generate: { text: async () => Promise.reject(new Error("No model configured")) } },
    mcp: { list: async () => [] },
    integration: {},
  }
  await plugin.setup(host as unknown as Plugin.Context)
  if (!handlers) throw new Error("The plugin registered no RPC handlers")
  return handlers
}

const readBody = async (req: IncomingMessage) => {
  let body = ""
  for await (const chunk of req) body += chunk
  return body ? (JSON.parse(body) as unknown) : undefined
}
const json = (res: ServerResponse, value: unknown, status = 200) => {
  res.statusCode = status
  res.setHeader("content-type", "application/json")
  res.end(JSON.stringify(value ?? null))
}

// Commands the read-only inspection route accepts, so a test can check what an action did to a folder.
const READ_ONLY_GIT = new Set(["log", "status", "rev-parse", "diff", "branch", "rev-list"])

export function loomBridge(): VitePlugin {
  let fixture: Fixture | undefined
  const clients = new Set<ServerResponse>()
  const broadcast = (event: string, data: unknown) => {
    const message = `data: ${JSON.stringify({ event, data })}\n\n`
    for (const client of clients) client.write(message)
  }
  const handlers = startServerPlugin(broadcast)

  return {
    name: "loom-e2e-bridge",
    configureServer(server) {
      server.middlewares.use("/__loom/fixture", (_req, res) => json(res, (fixture ??= buildFixture())))
      server.middlewares.use("/__loom/reset", (_req, res) => json(res, (fixture = buildFixture())))
      server.middlewares.use("/__loom/gh-calls", (_req, res) => json(res, ghCalls()))
      server.middlewares.use(
        "/__loom/git",
        detached(async (req, res) => {
          const { folder, args } = (await readBody(req)) as { folder: keyof Fixture["folders"]; args: string[] }
          const directory = fixture?.folders[folder]
          if (!directory || !READ_ONLY_GIT.has(args[0] ?? "")) return json(res, { error: "Not allowed" }, 400)
          try {
            json(res, { output: execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim() })
          } catch (cause) {
            json(res, { error: cause instanceof Error ? cause.message : String(cause) }, 500)
          }
        }),
      )
      server.middlewares.use("/__loom/events", (req, res) => {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        })
        res.write(": connected\n\n")
        clients.add(res)
        req.on("close", () => clients.delete(res))
      })
      server.middlewares.use(
        "/__loom/rpc",
        detached(async (req, res) => {
          const method = (req.url ?? "").replace(/^\//, "").split("?")[0]
          const handler = (await handlers)[method] as Handler | undefined
          if (!handler) return json(res, { error: `No RPC method ${method}` }, 404)
          const controller = new AbortController()
          res.on("close", () => {
            if (!res.writableEnded) controller.abort()
          })
          try {
            const result = await handler(await readBody(req), { signal: controller.signal })
            json(res, { result })
          } catch (cause) {
            json(res, { error: cause instanceof Error ? cause.message : String(cause) }, 500)
          }
        }),
      )
    },
  }
}
