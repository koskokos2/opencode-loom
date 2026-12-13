import { afterAll, beforeAll } from "bun:test"
import { memoryStorage } from "../../support/plugin-host"
import { linearSignIn, linearSignInStatus, linearSprint } from "../../support/seams"

/** The plugin context the Linear functions take. */
export type LinearContext = Parameters<typeof linearSignIn>[0]

export type Team = { id: string; key: string; name: string }
export type Cycle = { id: string; title?: string; number?: number; endsAt: string }
export type Issue = {
  id: string
  title: string
  url: string
  status: string
  statusType: string
  assignee?: string | null
  updatedAt: string
  teamId?: string
}
export type IssuePage = { issues: Issue[]; hasNextPage?: boolean; cursor?: string }
export type ToolCall = { tool: string; input: Record<string, unknown>; context: Record<string, unknown> }
export type McpServer = {
  name: string
  title?: string
  status: { status: string; error?: string }
  integrationID?: string
}
export type Integration = {
  methods?: { id?: string; type: string; label?: string }[]
  connections?: Record<string, unknown>[]
}

// Far enough ahead that no cycle ends during a test, even with the clock moved forward.
export const FUTURE = "2099-01-01T00:00:00.000Z"

export const team = (key: string): Team => ({ id: `team-${key.toLowerCase()}`, key, name: `Team ${key}` })

export const issue = (id: string, fields: Partial<Issue> = {}): Issue => ({
  id,
  title: `Ticket ${id}`,
  url: `https://linear.app/acme/issue/${id}`,
  status: "In Progress",
  statusType: "started",
  assignee: "alice",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...fields,
})

export const prUrl = (repo: string, number: number) => `https://github.com/${repo}/pull/${number}`

/**
 * A Linear MCP server as OpenCode's registered tools show it. Every field can be changed between calls; a value that is
 * an Error makes that call throw it. `format` picks how the tools return their JSON.
 */
export function fakeLinear(prefix = "linear_") {
  const state = {
    prefix,
    format: "output" as "output" | "content" | "object" | "garbage" | "empty",
    user: { name: "Alice", email: "alice@example.com", teams: [team("WEB")] } as unknown,
    cycles: {} as Record<string, Cycle[] | Error>,
    issues: {} as Record<string, IssuePage[] | Error>,
    attachments: {} as Record<string, string[] | Error>,
    delayMs: 0,
    calls: [] as ToolCall[],
    inFlight: 0,
    maxInFlight: 0,
  }
  const reply = (value: unknown) => {
    if (state.format === "object") return { output: value }
    if (state.format === "garbage") return { output: "not json" }
    if (state.format === "empty") return {}
    const text = JSON.stringify(value)
    if (state.format === "content")
      return { content: [{ type: "text", text: text.slice(0, 5) }, { type: "text", text: text.slice(5) }, {}] }
    return { output: text }
  }
  const answer = (name: string, input: Record<string, unknown>): unknown => {
    if (name === "get_user") return state.user
    if (name === "list_cycles") return state.cycles[String(input.teamId)] ?? []
    if (name === "list_issues") {
      const pages = state.issues[String(input.team)] ?? [{ issues: [] }]
      if (pages instanceof Error) return pages
      const index = input.cursor === undefined ? 0 : pages.findIndex((page) => page.cursor === input.cursor) + 1
      return pages[index] ?? { issues: [] }
    }
    const urls = state.attachments[String(input.id)] ?? []
    return urls instanceof Error ? urls : { id: input.id, attachments: urls.map((url) => ({ url })) }
  }
  const tool = (name: string) => ({
    id: state.prefix + name,
    execute: async (input: Record<string, unknown>, context: Record<string, unknown>) => {
      state.calls.push({ tool: name, input, context })
      state.inFlight++
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight)
      try {
        if (state.delayMs) await Bun.sleep(state.delayMs)
        const value = answer(name, input)
        if (value instanceof Error) throw value
        return reply(value)
      } finally {
        state.inFlight--
      }
    },
  })
  return Object.assign(state, {
    tools: () => ["get_user", "list_cycles", "list_issues", "get_issue"].map(tool),
    called: (name: string) => state.calls.filter((call) => call.tool === name),
  })
}
export type FakeLinear = ReturnType<typeof fakeLinear>

/**
 * Two teams with a current cycle each. WEB lists a ticket with a PR (WEB-1), one without (WEB-2), a finished one with a
 * PR (WEB-3) and an unassigned one with a PR (WEB-4); API lists one ticket with a PR in another repository (API-1).
 */
export function sprintLinear() {
  const linear = fakeLinear()
  const web = team("WEB")
  const api = team("API")
  linear.user = { name: "Alice", teams: [web, api] }
  linear.cycles[web.id] = [{ id: "cycle-web", number: 7, endsAt: FUTURE }]
  linear.cycles[api.id] = [{ id: "cycle-api", title: "Hardening", endsAt: FUTURE }]
  linear.issues[web.id] = [
    {
      issues: [
        issue("WEB-1", { teamId: web.id }),
        issue("WEB-2", { teamId: web.id }),
        issue("WEB-3", { teamId: web.id, status: "Done", statusType: "completed" }),
        issue("WEB-4", { teamId: web.id, assignee: null }),
      ],
    },
  ]
  linear.issues[api.id] = [{ issues: [issue("API-1", { teamId: api.id, assignee: "bob" })] }]
  linear.attachments["WEB-1"] = [prUrl("acme/web", 7)]
  linear.attachments["WEB-2"] = ["https://linear.app/acme/document/notes"]
  linear.attachments["WEB-3"] = [prUrl("acme/web", 5)]
  linear.attachments["WEB-4"] = [prUrl("acme/web", 8)]
  linear.attachments["API-1"] = [prUrl("acme/api", 3)]
  return linear
}

/** OpenCode's sessions, as far as the helper session needs them. */
export function fakeSessions() {
  const state = {
    existing: new Set<string>(),
    created: [] as Record<string, unknown>[],
    updates: [] as Record<string, unknown>[],
  }
  let next = 0
  return Object.assign(state, {
    create: async (input: Record<string, unknown>) => {
      const id = `ses_helper${next++}`
      state.created.push(input)
      state.existing.add(id)
      return { id }
    },
    get: async ({ sessionID }: { sessionID: string }) => {
      if (!state.existing.has(sessionID)) throw new Error("Session not found")
      return { id: sessionID }
    },
    update: async (input: Record<string, unknown>) => {
      state.updates.push(input)
    },
  })
}
export type FakeSessions = ReturnType<typeof fakeSessions>

/** OpenCode's integrations: their sign-in methods and connections, and its OAuth sign-in flow. */
export function fakeIntegrations(integrations: Record<string, Integration> = {}) {
  const state = {
    integrations,
    attempt: { attemptID: "att_1", url: "https://linear.example/oauth", mode: "auto", time: { expires: 1_000 } } as {
      attemptID: string
      url: string
      mode: string
      paste?: boolean
      time: { expires: number }
    },
    status: { status: "pending" } as { status: string; message?: string },
    completeError: undefined as Error | undefined,
    cancelError: undefined as Error | undefined,
    calls: [] as { method: string; input: Record<string, unknown> }[],
  }
  const record = (method: string, input: Record<string, unknown>) => state.calls.push({ method, input })
  return Object.assign(state, {
    api: {
      get: async (input: { integrationID: string }) => {
        record("get", input)
        const found = state.integrations[input.integrationID] as Integration | undefined
        if (!found) throw new Error("No such integration")
        return { data: found }
      },
      oauth: {
        connect: async (input: Record<string, unknown>) => (record("connect", input), { data: state.attempt }),
        status: async (input: Record<string, unknown>) => (record("status", input), state.status),
        complete: async (input: Record<string, unknown>) => {
          record("complete", input)
          if (state.completeError) throw state.completeError
        },
        cancel: async (input: Record<string, unknown>) => {
          record("cancel", input)
          if (state.cancelError) throw state.cancelError
        },
      },
    },
  })
}
export type FakeIntegrations = ReturnType<typeof fakeIntegrations>

export const server = (fields: Partial<McpServer> = {}): McpServer => ({
  name: "linear",
  status: { status: "connected" },
  integrationID: "int_linear",
  ...fields,
})

export const oauthIntegration = (connections: Record<string, unknown>[] = []): Integration => ({
  methods: [
    { type: "key", label: "API key" },
    { id: "oauth", type: "oauth", label: "Sign in" },
  ],
  connections,
})

/** A host context built by hand; each piece defaults to a Linear server that's connected with its tools. */
export function linearHost(
  options: {
    linear?: FakeLinear | null
    servers?: McpServer[] | (() => Promise<unknown>)
    integrations?: FakeIntegrations
    sessions?: FakeSessions
    storage?: ReturnType<typeof memoryStorage>
    extraTools?: { id: string; execute: (...args: never[]) => unknown }[]
  } = {},
) {
  const linear = options.linear === undefined ? fakeLinear() : options.linear
  const sessions = options.sessions ?? fakeSessions()
  const integrations = options.integrations ?? fakeIntegrations({ int_linear: oauthIntegration() })
  const storage = options.storage ?? memoryStorage()
  const servers = options.servers ?? [server()]
  const ctx = {
    tool: { list: async () => [...(options.extraTools ?? []), ...(linear?.tools() ?? [])] },
    mcp: { list: typeof servers === "function" ? servers : async () => ({ data: servers }) },
    integration: integrations.api,
    session: sessions,
    storage,
  } as unknown as LinearContext
  return { ctx, linear, sessions, integrations, storage }
}

let resets = 0
/**
 * Clears what the plugin remembers about Linear across every instance in this process (teams, cycles, links and
 * results) the way the plugin itself does: a completed sign-in.
 */
export async function resetLinear() {
  const integrations = fakeIntegrations({ int_reset: oauthIntegration() })
  integrations.attempt = { ...integrations.attempt, attemptID: `att_reset${resets++}` }
  integrations.status = { status: "complete" }
  const { ctx } = linearHost({ linear: null, servers: [server({ integrationID: "int_reset" })], integrations })
  const started = await linearSignIn(ctx)
  if (started.status !== "ok") throw new Error("Could not reset the Linear state")
  await linearSignInStatus(ctx, started.attemptID)
}

/** Polls the sprint list until its refresh has finished, and returns the final result. */
export async function settled(ctx: LinearContext, hidden: string[] = []) {
  for (let i = 0; i < 500; i++) {
    const result = await linearSprint(ctx, false, hidden, true)
    if (result.status !== "ok" || !result.refreshing) return result
    await Bun.sleep(2)
  }
  throw new Error("The sprint refresh did not finish")
}

/** Replaces `Date.now` for this file's tests so caches can be aged; `advance` moves it forward. */
export function useClock() {
  const realNow = Date.now
  let offset = 0
  beforeAll(() => {
    Date.now = () => realNow() + offset
  })
  afterAll(() => {
    Date.now = realNow
  })
  return {
    advance: (ms: number) => void (offset += ms),
    reset: () => void (offset = 0),
  }
}
