import type { Plugin } from "@opencode/plugin"
import { Schema } from "effect"
import { decode, decodeJson } from "./decode"
import { runTool } from "./tool-call"
import {
  Attachment,
  Attempt,
  AttemptStatus,
  Connection,
  CycleRow,
  dataOf,
  IntegrationInfo,
  IssueLinks,
  IssuePage,
  IssueRow,
  Items,
  itemsOf,
  McpServerInfo,
  STORAGE_VERSION,
  StoredCache,
  TeamRow,
  UserReply,
} from "./linear-schema"
import type { LinearAuth, LinearSignIn, LinearTeamInfo, SprintProgress } from "./rpc/linear-types"

// The sprint list reads Linear through the user's own Linear MCP server, so it needs no API key of its own. Plugins
// can't call another server's tools directly, but the registered tools in `ctx.tool.list()` carry their `execute`, and
// an MCP tool runs once its permission check can find a real session. So the plugin keeps one archived helper session
// whose rules allow only the read tools below, and calls them with it.

type Context = Plugin.Context

const TOOLS = ["get_user", "list_cycles", "list_issues", "get_issue"] as const
type ToolName = (typeof TOOLS)[number]
type ToolInfo = Awaited<ReturnType<Context["tool"]["list"]>>[number]
type Tools = { prefix: string; ids: Record<ToolName, string>; run: Record<ToolName, ToolInfo["execute"]> }
const byTool = <V>(value: (name: ToolName, index: number) => V) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the entries cover every name in TOOLS
  Object.fromEntries(TOOLS.map((name, index) => [name, value(name, index)])) as Record<ToolName, V>

const STORAGE_KEY = "linear.sprint"
const TOOLS_TTL_MS = 60_000
const TEAMS_TTL_MS = 6 * 60 * 60_000
// A cycle can be completed early or a new one started; teams without one are checked again sooner.
const CYCLE_TTL_MS = 60 * 60_000
const NO_CYCLE_TTL_MS = 30 * 60_000
// A ticket without links is looked up again as soon as it changes, since Linear's GitHub integration changes a ticket
// when its PR opens; one with links only after LINKS_TTL_MS, as any comment or edit changes `updatedAt` too.
const LINKS_TTL_MS = 30 * 60_000
const NO_LINKS_TTL_MS = 10 * 60_000
// How long a learned "this team's cycle lists that sub-team's tickets" holds before the sub-team is queried again.
const SUBTEAMS_TTL_MS = 6 * 60 * 60_000
const CALLS_IN_FLIGHT = 4
// A Linear call that never answers would hold a call slot, and keep the Sprint list refreshing, for good.
const CALL_TIMEOUT_MS = 30_000
const ISSUE_PAGE = 250
const MAX_ISSUE_PAGES = 4
// A result this recent is returned as it is, without starting a refresh.
const RESULT_FRESH_MS = 15_000
// Only tickets in progress can carry an open pull request; backlog, triage, todo, done and canceled ones are skipped.
const LINKABLE_STATES = new Set(["started"])
const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i

export type LinearTicket = {
  id: string
  title: string
  url: string
  status: string
  statusType: string
  assignee?: string
  team: string
  prs: { repo: string; number: number; url: string }[]
}
export type LinearCycle = { team: string; name: string; endsAt: number }
/**
 * `at`: when Linear's side was read. `refreshing`: a refresh is under way, so asking again soon returns newer data.
 * `progress`: how far that refresh has got. `refreshError`: the last refresh failed and this is the result from before it.
 */
export type LinearSprint =
  | {
      status: "ok"
      cycles: LinearCycle[]
      tickets: LinearTicket[]
      at: number
      refreshing?: boolean
      progress?: SprintProgress
      refreshError?: string
    }
  | { status: "unavailable" | "needs-auth" | "error"; message?: string }
type SprintResult = Extract<LinearSprint, { status: "ok" }>

type Cache = {
  v: number
  owner?: string
  session?: { id: string; tools: string }
  teams?: { at: number; list: { id: string; key: string; name: string }[]; viewer?: { name: string; email?: string } }
  cycles: Partial<Record<string, { at: number; cycle?: { id: string; name: string; endsAt: number } }>>
  links: Partial<Record<string, LinkEntry>>
  // Sub-teams whose tickets each team's cycle was seen to list, so they needn't be queried on their own.
  subteams?: Partial<Record<string, { at: number; ids: string[] }>>
  // The last result, so the list shows right away after a restart while a refresh runs.
  lastResult?: { key: string; value: SprintResult }
}

type LinkEntry = { updatedAt: string; at: number; team?: string; prs: LinearTicket["prs"] }

const empty = (): Cache => ({ v: STORAGE_VERSION, cycles: {}, links: {} })

// Shared by every folder's plugin instance in this process, so all windows reuse one cache and one helper session.
let cache: Cache | undefined
let loading: Promise<Cache> | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined
// Keyed by the hidden teams, so each choice of teams has its own refresh and result.
const refreshes = new Map<string, { first: Promise<LinearSprint>; progress: SprintProgress }>()
const last = new Map<string, LinearSprint>()
const refreshErrors = new Map<string, string>()
const toolCache = new WeakMap<Context, { at: number; epoch: number; lookup: Promise<Tools | undefined> }>()
// Bumped when the user signs in again, so every folder's instance looks its tools up anew.
let toolsEpoch = 0
let sessionChecked: string | undefined

const load = (ctx: Context) => {
  if (cache) return Promise.resolve(cache)
  loading ??= ctx.storage
    .get(STORAGE_KEY)
    .then((value) => {
      // A cache from another version, or one that no longer reads, starts over.
      const stored: Partial<Cache> | undefined = decode(StoredCache, value)
      cache = stored ? { ...empty(), ...stored } : empty()
      return cache
    })
    .catch(() => (cache = empty()))
  return loading
}

const save = (ctx: Context) => {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    // The round trip drops the fields left undefined, which JSON can't hold.
    const json = cache && decodeJson(Schema.Json, JSON.stringify(cache))
    if (json !== undefined) void ctx.storage.set(STORAGE_KEY, json).catch(() => undefined)
  }, 2_000)
}

// Share concurrent discovery, but never cache a miss: the server may register tools just after startup.
const findTools = (ctx: Context): Promise<Tools | undefined> => {
  const cached = toolCache.get(ctx)
  if (cached && cached.epoch === toolsEpoch && Date.now() - cached.at < TOOLS_TTL_MS) return cached.lookup
  const epoch = toolsEpoch
  const lookup = discoverTools(ctx).then(
    (tools) => {
      if (epoch !== toolsEpoch) return findTools(ctx)
      if (!tools && toolCache.get(ctx)?.lookup === lookup) toolCache.delete(ctx)
      return tools
    },
    (error: unknown) => {
      if (toolCache.get(ctx)?.lookup === lookup) toolCache.delete(ctx)
      throw error
    },
  )
  toolCache.set(ctx, { at: Date.now(), epoch, lookup })
  return lookup
}

// The Linear server is whichever MCP namespace offers all four tools, preferring one named after Linear.
const discoverTools = async (ctx: Context): Promise<Tools | undefined> => {
  const list = await ctx.tool.list()
  const byId = new Map(list.map((tool) => [tool.id, tool]))
  const prefixes = new Set<string>()
  for (const tool of list) if (tool.id.endsWith("_list_cycles")) prefixes.add(tool.id.slice(0, -"list_cycles".length))
  // The tools a prefix names, when every one of them is registered.
  const toolsWith = (prefix: string): Tools | undefined => {
    const found = TOOLS.map((name) => byId.get(prefix + name))
    if (!found.every((tool) => tool !== undefined)) return undefined
    return {
      prefix,
      ids: byTool((name) => prefix + name),
      run: byTool((_, index) => found[index].execute),
    }
  }
  const candidates = [...prefixes].flatMap((prefix) => toolsWith(prefix) ?? [])
  return candidates.find((candidate) => /linear/i.test(candidate.prefix)) ?? candidates.at(0)
}

// How OpenCode names a server's tools: its name with anything but letters, digits, `_` and `-` replaced.
const toolNamespace = (server: string) => server.replace(/[^a-zA-Z0-9_-]/g, "_")

// The MCP server behind the Linear tools; while it's signed out it has no tools, so then the one `known` from before or
// one named after Linear. Throws when the servers can't be read, which says nothing about whether there is one.
const findServer = async (ctx: Context, tools: Tools | undefined, known?: unknown) => {
  const reply = decode(Schema.Array(Schema.Unknown), dataOf(await ctx.mcp.list()))
  if (!reply) throw new Error("OpenCode didn't return its MCP servers")
  const servers = reply.flatMap((server) => decode(McpServerInfo, server) ?? [])
  return (
    (tools && servers.find((server) => `${toolNamespace(server.name)}_` === tools.prefix)) ??
    servers.find((server) => server.name === known) ??
    servers.find((server) => /linear/i.test(`${server.name} ${server.title ?? ""}`))
  )
}

/** Whether a Linear MCP server is configured, even one still waiting for its sign-in. */
export const linearAvailable = async (ctx: Context) => {
  const tools = await findTools(ctx).catch(() => undefined)
  const server = await findServer(ctx, tools).catch(() => undefined)
  return server ? server.status.status !== "disabled" : !!tools
}

const integrationOf = async (ctx: Context, server: McpServerInfo | undefined) => {
  if (!server?.integrationID) return undefined
  const info = decode(IntegrationInfo, dataOf(await ctx.integration.get({ integrationID: server.integrationID })))
  if (!info) throw new Error("OpenCode didn't return the Linear connection")
  return info
}

const Owner = Schema.Array(Schema.Unknown)
const UNREAD = "Could not check the Linear connection."

// OpenCode can change connections outside Loom. Check the current connection
// before serving even a fresh result, without calling any Linear read tools.
// A read that fails says nothing about the account, so the known one stays until a read shows another.
const inspectAccount = async (ctx: Context) => {
  const epoch = toolsEpoch
  const state = await load(ctx)
  const known = state.owner === undefined ? undefined : decodeJson(Owner, state.owner)
  let tools = await findTools(ctx).catch(() => undefined)
  const server = await findServer(ctx, tools, known?.[0]).catch(() => null)
  if (server === null) {
    // Tools remembered from before a sign-out would hide it now.
    toolCache.delete(ctx)
    tools = await findTools(ctx).catch(() => undefined)
    if (epoch !== toolsEpoch) return undefined
    return { tools, unread: true, state: cache }
  }
  const read = await integrationOf(ctx, server).catch(() => null)
  if (epoch !== toolsEpoch) return undefined
  const integration = read ?? undefined
  const connection = decode(Connection, integration?.connections?.at(-1))
  const owner =
    server &&
    JSON.stringify([
      server.name,
      server.integrationID,
      connection?.type === "credential" ? [connection.method, connection.id ?? connection.label] : connection?.name,
    ])
  const blocked = server ? server.status.status !== "connected" : !!state.owner
  const changed =
    read === null
      ? !!known && (known[0] !== server?.name || known[1] !== (server?.integrationID ?? null))
      : state.owner !== owner && (state.owner !== undefined || (!!connection && !!(state.lastResult || state.teams)))
  if (blocked) {
    toolCache.delete(ctx)
    if (server?.status.status !== "pending" && (state.owner || state.teams || state.lastResult || refreshes.size))
      replaceAccount(ctx, state)
    tools = undefined
  } else if (changed) {
    replaceAccount(ctx, state)
    if (cache && read !== null) cache.owner = owner
    tools = await findTools(ctx).catch(() => undefined)
    if (toolsEpoch !== epoch + 1) return undefined
  } else if (read !== null) state.owner = owner
  return { tools, server, integration, connection, state: cache }
}

/** How Loom reaches Linear: the MCP server, its status, the sign-in it uses and who that is in Linear. */
export const linearAuth = async (ctx: Context): Promise<LinearAuth> => {
  const info = await inspectAccount(ctx)
  if (info?.unread) throw new Error(UNREAD)
  if (!info?.server || info.state !== cache) return { status: "none" }
  const { tools, server, integration, connection } = info
  const oauth = integration?.methods?.find((method) => method.type === "oauth" && method.id)
  let viewer: LinearAuth["viewer"]
  if (tools && info.state) {
    const state = info.state
    viewer = state.teams?.viewer
    if (!viewer) {
      const linear = await connect(ctx, tools).catch(() => undefined)
      if (linear) await teamsOf(linear.call, linear.state, Date.now()).catch(() => undefined)
      if (state === cache) viewer = state.teams?.viewer
    }
  }
  const status = server.status.status
  return {
    status:
      status === "connected" || status === "pending" || status === "disabled" || status === "needs_auth"
        ? status
        : "failed",
    server: server.title || server.name,
    ...(server.status.error ? { message: server.status.error } : {}),
    canSignIn: !!oauth,
    ...(connection
      ? {
          method: connection.type === "env" ? "env" : connection.method,
          account: connection.type === "env" ? connection.name : connection.label,
        }
      : {}),
    ...(viewer ? { viewer } : {}),
  }
}

// Sign-in attempts by id, with the integration each belongs to.
const attempts = new Map<string, string>()

/** Starts the MCP server's own OAuth sign-in; the caller opens `url` in the browser. */
export const linearSignIn = async (ctx: Context): Promise<LinearSignIn> => {
  const server = await findServer(ctx, await findTools(ctx).catch(() => undefined))
  const integration = await integrationOf(ctx, server).catch(() => undefined)
  const method = integration?.methods?.find((item) => item.type === "oauth" && item.id)
  if (!server?.integrationID || !method?.id) return { status: "unavailable" }
  const reply = await ctx.integration.oauth.connect({ integrationID: server.integrationID, methodID: method.id })
  const attempt = decode(Attempt, dataOf(reply))
  if (!attempt) throw new Error("OpenCode didn't return a sign-in link")
  attempts.set(attempt.attemptID, server.integrationID)
  return {
    status: "ok",
    attemptID: attempt.attemptID,
    url: attempt.url,
    mode: attempt.mode,
    paste: !!attempt.paste,
    expires: attempt.time.expires,
  }
}

// A new sign-in can be a different Linear account, so nothing cached for the old one is kept.
const replaceAccount = (ctx: Context, state: Cache) => {
  // Outstanding calls still hold the previous object. Never let them write
  // their viewer, tickets or links into the new account's cache.
  cache = { ...empty(), session: state.session }
  toolsEpoch++
  sessionChecked = undefined
  last.clear()
  refreshes.clear()
  refreshErrors.clear()
  save(ctx)
}

/** Where a sign-in stands; `complete` also clears what was cached for the previous sign-in. */
export const linearSignInStatus = async (
  ctx: Context,
  attemptID: string,
): Promise<{ status: "pending" | "complete" | "failed" | "expired"; message?: string }> => {
  const integrationID = attempts.get(attemptID)
  if (!integrationID) return { status: "expired" }
  const result = decode(AttemptStatus, dataOf(await ctx.integration.oauth.status({ integrationID, attemptID }))) ?? {
    status: "failed",
    message: "OpenCode didn't say where the sign-in stands",
  }
  if (attempts.get(attemptID) !== integrationID) return { status: "expired" }
  if (result.status !== "pending") attempts.delete(attemptID)
  if (result.status === "complete") replaceAccount(ctx, await load(ctx))
  return result.message ? { status: result.status, message: result.message } : { status: result.status }
}

/** Finishes a sign-in with the code, or the redirect URL, that the browser showed. */
export const linearSignInComplete = async (ctx: Context, attemptID: string, code: string) => {
  const integrationID = attempts.get(attemptID)
  if (!integrationID) throw new Error("This sign-in has expired. Start it again.")
  await ctx.integration.oauth.complete({ integrationID, attemptID, code })
}

export const linearSignInCancel = async (ctx: Context, attemptID: string) => {
  const integrationID = attempts.get(attemptID)
  attempts.delete(attemptID)
  if (integrationID) await ctx.integration.oauth.cancel({ integrationID, attemptID }).catch(() => undefined)
}

// Calls that arrive together share one lookup: each would otherwise create its own helper session before any of
// them is stored.
let helperSessionRun: Promise<string> | undefined
const helperSession = (ctx: Context, tools: Tools, state: Cache) => {
  helperSessionRun ??= findHelperSession(ctx, tools, state).finally(() => (helperSessionRun = undefined))
  return helperSessionRun
}

// Reuses the stored helper session while it still exists, refreshing its rules when the tools' names change.
const findHelperSession = async (ctx: Context, tools: Tools, state: Cache) => {
  const signature = TOOLS.map((name) => tools.ids[name]).join(",")
  const permissions = TOOLS.map((name) => ({ action: tools.ids[name], resource: "*", effect: "allow" as const }))
  const stored = state.session
  if (stored && sessionChecked === stored.id && stored.tools === signature) return stored.id
  if (stored) {
    const exists = await ctx.session
      .get({ sessionID: stored.id })
      .then((info) => !!info)
      .catch(() => false)
    if (exists) {
      if (stored.tools !== signature) {
        await ctx.session.update({ sessionID: stored.id, permissions })
        state.session = { id: stored.id, tools: signature }
        save(ctx)
      }
      sessionChecked = stored.id
      return stored.id
    }
  }
  const session = await ctx.session.create({ title: "Loom · Linear sprint", permissions })
  // Archived sessions stay out of every session list but still satisfy the tools' permission check.
  await ctx.session.update({ sessionID: session.id, archived: true }).catch(() => undefined)
  state.session = { id: session.id, tools: signature }
  sessionChecked = session.id
  save(ctx)
  return session.id
}

const limiter = (size: number) => {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(task: () => Promise<T>) => {
    if (active >= size) await new Promise<void>((resolve) => queue.push(resolve))
    active++
    try {
      return await task()
    } finally {
      active--
      queue.shift()?.()
    }
  }
}

const caller = (tools: Tools, sessionID: string) => {
  const limit = limiter(CALLS_IN_FLIGHT)
  let calls = 0
  return (name: ToolName, input: Record<string, unknown>) =>
    limit(() =>
      runTool(
        { id: tools.ids[name], execute: tools.run[name] },
        input,
        { session: sessionID, message: "msg_loomlinear", call: `call_loomlinear${(calls++).toString(36)}` },
        CALL_TIMEOUT_MS,
      ),
    )
}

type Call = ReturnType<typeof caller>
// Settings, its account row and the Sprint list can all ask at once; they share one lookup.
const teamsLoading = new WeakMap<Cache, Promise<NonNullable<Cache["teams"]>["list"]>>()
const teamsOf = async (call: Call, state: Cache, now: number) => {
  if (state.teams && now - state.teams.at < TEAMS_TTL_MS) return state.teams.list
  const pending = teamsLoading.get(state)
  if (pending) return pending
  const request = call("get_user", { query: "me" })
    .then((reply) => {
      const me = decode(UserReply, reply)
      const list = itemsOf(TeamRow, me?.teams)
      const viewer = me?.name ? { name: me.name, ...(me.email ? { email: me.email } : {}) } : undefined
      state.teams = { at: Date.now(), list, ...(viewer ? { viewer } : {}) }
      return list
    })
    .finally(() => teamsLoading.delete(state))
  teamsLoading.set(state, request)
  return request
}

const cycleOf = async (call: Call, state: Cache, teamID: string, now: number) => {
  const known = state.cycles[teamID]
  const valid =
    known &&
    (known.cycle ? now < known.cycle.endsAt && now - known.at < CYCLE_TTL_MS : now - known.at < NO_CYCLE_TTL_MS)
  if (valid) return known.cycle
  const found = decode(Items, await call("list_cycles", { teamId: teamID, type: "current" }))
  const current = decode(CycleRow, found?.at(0))
  const cycle = current
    ? {
        id: current.id,
        name: current.title || (typeof current.number === "number" ? `Cycle ${current.number}` : ""),
        endsAt: Date.parse(current.endsAt),
      }
    : undefined
  state.cycles[teamID] = { at: now, cycle }
  return cycle
}

const ISSUE_FIELDS = ["id", "title", "url", "status", "statusType", "assignee", "updatedAt", "teamId"]

const issuesOf = async (call: Call, teamID: string, cycleID: string) => {
  const issues: IssueRow[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_ISSUE_PAGES; page++) {
    const reply = await call("list_issues", {
      team: teamID,
      cycle: cycleID,
      // Only in-progress tickets can carry an open PR; Linear filters the rest out, which cuts the response by most.
      state: "started",
      limit: ISSUE_PAGE,
      fields: ISSUE_FIELDS,
      ...(cursor ? { cursor } : {}),
    })
    const result = decode(IssuePage, reply)
    issues.push(...itemsOf(IssueRow, result?.issues))
    if (!result?.hasNextPage || !result.cursor) break
    cursor = result.cursor
  }
  return issues
}

const linksStale = (known: LinkEntry | undefined, issue: IssueRow, now: number, force: boolean): boolean => {
  if (!known) return true
  const age = now - known.at
  if (known.prs.length > 0) return age > LINKS_TTL_MS
  return known.updatedAt !== issue.updatedAt || force || age > NO_LINKS_TTL_MS
}

const linksOf = async (call: Call, id: string) => {
  const issue = decode(IssueLinks, await call("get_issue", { id }))
  const seen = new Set<string>()
  const prs: LinearTicket["prs"] = []
  for (const attachment of itemsOf(Attachment, issue?.attachments)) {
    const match = PR_URL.exec(attachment.url)
    if (!match) continue
    const repo = `${match[1]}/${match[2]}`
    const number = Number(match[3])
    const key = `${repo.toLowerCase()}#${number}`
    if (seen.has(key)) continue
    seen.add(key)
    prs.push({ repo, number, url: match[0] })
  }
  return prs
}

const connect = async (ctx: Context, tools: Tools) => {
  const epoch = toolsEpoch
  const state = await load(ctx)
  const sessionID = await helperSession(ctx, tools, state)
  if (epoch !== toolsEpoch) return undefined
  return { state, call: caller(tools, sessionID) }
}

const failure = (ctx: Context, error: unknown) => {
  // The tools may have been renamed or the helper session removed; look both up again next time.
  toolCache.delete(ctx)
  sessionChecked = undefined
  return { status: "error" as const, message: error instanceof Error ? error.message : String(error) }
}

/** The user's Linear teams with each one's current cycle; `fresh` reloads the team list itself. */
export const linearTeams = async (
  ctx: Context,
  fresh = false,
): Promise<
  { status: "ok"; teams: LinearTeamInfo[] } | { status: "unavailable" | "needs-auth" | "error"; message?: string }
> => {
  try {
    const account = await inspectAccount(ctx)
    if (!account?.tools || account.state !== cache) return missing(account)
    const linear = await connect(ctx, account.tools)
    if (!linear) return { status: "unavailable" }
    const now = Date.now()
    if (fresh) linear.state.teams = undefined
    const teams = await teamsOf(linear.call, linear.state, now)
    if (linear.state !== cache) return { status: "unavailable" }
    const withCycles = await Promise.all(
      teams.map(async (team) => {
        const cycle = await cycleOf(linear.call, linear.state, team.id, now).catch(() => undefined)
        return { ...team, ...(cycle ? { cycle: cycle.name } : {}) }
      }),
    )
    if (linear.state !== cache) return { status: "unavailable" }
    save(ctx)
    return { status: "ok", teams: withCycles }
  } catch (error) {
    return failure(ctx, error)
  }
}

// Without tools, a configured server that's waiting for its sign-in is told apart from no server at all.
const missing = (account: Awaited<ReturnType<typeof inspectAccount>>) => {
  if (account?.unread) return { status: "error" as const, message: UNREAD }
  return {
    status: account?.server?.status.status === "needs_auth" ? ("needs-auth" as const) : ("unavailable" as const),
  }
}

// Only a visible Sprint list drives retries. Stop polling if a server never registers all four tools.
const connectingUntil = new WeakMap<Context, number>()
export const retryLinearDiscovery = async (ctx: Context, poll: boolean) => {
  const server = await findServer(ctx, undefined).catch(() => undefined)
  if (server?.status.status !== "pending" && server?.status.status !== "connected") return false
  if (!poll) connectingUntil.set(ctx, Date.now() + 15_000)
  return Date.now() < (connectingUntil.get(ctx) ?? 0)
}

// Reads the current cycles' in-progress tickets, publishes a result as soon as they're in (with the links known so far),
// then looks up stale links, publishing again as each one resolves. Resolves `first` with that first result.
const refresh = (ctx: Context, tools: Tools, key: string, hidden: ReadonlySet<string>, force: boolean) => {
  const epoch = toolsEpoch
  const stale = () => epoch !== toolsEpoch
  let resolveFirst!: (value: LinearSprint) => void
  const first = new Promise<LinearSprint>((resolve) => (resolveFirst = resolve))
  const running: { first: Promise<LinearSprint>; progress: SprintProgress } = { first, progress: { step: "tickets" } }
  const run = async () => {
    const linear = await connect(ctx, tools)
    if (!linear || stale()) return resolveFirst({ status: "unavailable" })
    const { state, call } = linear
    const now = Date.now()

    const allTeams = await teamsOf(call, state, now)
    if (stale()) return resolveFirst({ status: "unavailable" })
    const teams = allTeams.filter((team) => !hidden.has(team.id))
    const cycles = (
      await Promise.all(
        teams.map(async (team) => {
          const cycle = await cycleOf(call, state, team.id, now)
          return cycle ? { team, cycle } : undefined
        }),
      )
    ).filter((entry) => entry !== undefined)

    // A team's cycle also lists its sub-teams' tickets. A sub-team seen in a shown parent's results recently isn't
    // queried on its own; the parent's query brings its tickets.
    const queried = new Set(cycles.map(({ team }) => team.id))
    if (stale()) return resolveFirst({ status: "unavailable" })
    const covered = (teamID: string) =>
      Object.entries(state.subteams ?? {}).some(
        ([parent, entry]) =>
          parent !== teamID &&
          queried.has(parent) &&
          !!entry &&
          now - entry.at < SUBTEAMS_TTL_MS &&
          entry.ids.includes(teamID),
      )
    const asked = cycles.filter(({ team }) => !covered(team.id))
    const perTeam = await Promise.all(
      asked.map(async ({ team, cycle }) => ({ team, issues: await issuesOf(call, team.id, cycle.id) })),
    )
    if (stale()) return resolveFirst({ status: "unavailable" })
    const subteams = { ...state.subteams }
    for (const { team, issues } of perTeam) {
      const ids = [
        ...new Set(issues.flatMap((issue) => (issue.teamId && issue.teamId !== team.id ? [issue.teamId] : []))),
      ]
      subteams[team.id] = { at: now, ids }
    }
    state.subteams = subteams

    // One ticket can come back under several teams. Each counts once, under its own team when the user is a member of
    // it (and not at all while that team is hidden), else under the team whose cycle listed it.
    const byID = new Map(allTeams.map((team) => [team.id, team]))
    const owned = new Map<string, { team: (typeof teams)[number]; issue: IssueRow }>()
    for (const { team, issues } of perTeam)
      for (const issue of issues) {
        if (!LINKABLE_STATES.has(issue.statusType)) continue
        const own = issue.teamId ? byID.get(issue.teamId) : undefined
        if (own && hidden.has(own.id)) continue
        if (!owned.has(issue.id) || own) owned.set(issue.id, { team: own ?? team, issue })
      }
    const linkable = [...owned.values()]

    const fetched = new Set(teams.map((team) => team.id))
    // Hidden teams keep their entries, so showing one again doesn't look all its tickets up anew.
    const links: Cache["links"] = Object.fromEntries(
      Object.entries(state.links).filter(([, entry]) => entry?.team !== undefined && !fetched.has(entry.team)),
    )
    const needsLinks: typeof linkable = []
    for (const item of linkable) {
      const known = state.links[item.issue.id]
      // A stale ticket shows the links it had until its lookup returns.
      if (known) links[item.issue.id] = { ...known, team: item.team.id }
      if (linksStale(known, item.issue, now, force)) needsLinks.push(item)
    }

    let pending = needsLinks.length
    const publish = (): SprintResult => {
      running.progress = { step: "links", done: needsLinks.length - pending, total: needsLinks.length }
      const value: SprintResult = {
        status: "ok",
        cycles: cycles.map(({ team, cycle }) => ({ team: team.key, name: cycle.name, endsAt: cycle.endsAt })),
        tickets: linkable.flatMap(({ team, issue }) => {
          const prs = links[issue.id]?.prs ?? []
          if (prs.length === 0) return []
          return [
            {
              id: issue.id,
              title: issue.title,
              url: issue.url,
              status: issue.status,
              statusType: issue.statusType,
              ...(issue.assignee ? { assignee: issue.assignee } : {}),
              team: team.key,
              prs,
            },
          ]
        }),
        at: now,
        ...(pending > 0 ? { refreshing: true } : {}),
      }
      last.set(key, value)
      return value
    }
    refreshErrors.delete(key)
    resolveFirst(publish())

    await Promise.all(
      needsLinks.map(async ({ team, issue }) => {
        const known = state.links[issue.id]
        const prs = await linksOf(call, issue.id).catch(() => undefined)
        if (stale()) return
        // A failed lookup keeps what was known, timed so the next refresh tries again.
        links[issue.id] = prs
          ? { updatedAt: issue.updatedAt, at: Date.now(), team: team.id, prs }
          : { updatedAt: "", at: 0, team: team.id, prs: known?.prs ?? [] }
        pending--
        publish()
      }),
    )
    // A fetched team's entries are rebuilt from its current cycle, so tickets that left it don't pile up.
    if (stale()) return
    state.links = links
    state.lastResult = { key, value: publish() }
    save(ctx)
  }
  const done = run()
    .catch((error: unknown) => {
      if (stale()) return resolveFirst({ status: "unavailable" })
      const result = failure(ctx, error)
      refreshErrors.set(key, result.message)
      resolveFirst(result)
    })
    .finally(() => {
      if (refreshes.get(key) === running) refreshes.delete(key)
    })
  refreshes.set(key, running)
  void done
  return first
}

/**
 * The in-progress tickets in the current cycle of each of the user's Linear teams, other than `hidden` team ids, that
 * have a GitHub pull request linked. Answers from the last result when there is one, starting a refresh in the
 * background when it's older than RESULT_FRESH_MS or `force` is set; `refreshing` then says to ask again shortly. `poll`
 * asks for the latest result without starting a refresh.
 */
export const linearSprint = async (
  ctx: Context,
  force = false,
  hidden: readonly string[] = [],
  poll = false,
): Promise<LinearSprint> => {
  const key = [...new Set(hidden)].sort().join(",")
  const account = await inspectAccount(ctx)
  if (!account?.tools || account.state !== cache) return missing(account)
  const state = cache
  const known = last.get(key) ?? (state?.lastResult?.key === key ? state.lastResult.value : undefined)
  const shown = (value: LinearSprint, refreshing: boolean): LinearSprint => {
    if (value.status !== "ok") return value
    const refreshError = refreshErrors.get(key)
    const progress = refreshes.get(key)?.progress
    return {
      ...value,
      refreshing: refreshing || !!value.refreshing,
      ...(progress ? { progress } : {}),
      ...(refreshError ? { refreshError } : {}),
    }
  }
  const running = refreshes.get(key)
  if (running) return known ? shown(known, true) : running.first
  if (poll && known && known.status !== "unavailable") return shown(known, false)
  const fresh = known?.status === "ok" && Date.now() - known.at < RESULT_FRESH_MS
  if (known && fresh && !force) return shown(known, false)
  const first = refresh(ctx, account.tools, key, new Set(hidden), force)
  // With something to show already, it shows now and the refresh carries on behind it.
  return known?.status === "ok" ? shown(known, true) : first
}
