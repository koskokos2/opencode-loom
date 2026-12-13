import type { Plugin } from "@opencode/plugin"
import type { LinearAuth, LinearSignIn, LinearTeamInfo } from "./rpc/linear-types"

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
const STORAGE_VERSION = 1
const TOOLS_TTL_MS = 60_000
// While no Linear tools are registered (signed out or still connecting), they're looked for again sooner.
const NO_TOOLS_TTL_MS = 10_000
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
 * `refreshError`: the last refresh failed and this is the result from before it.
 */
export type LinearSprint =
  | {
      status: "ok"
      cycles: LinearCycle[]
      tickets: LinearTicket[]
      at: number
      refreshing?: boolean
      refreshError?: string
    }
  | { status: "unavailable" | "needs-auth" | "error"; message?: string }
type SprintResult = Extract<LinearSprint, { status: "ok" }>

type Cache = {
  v: number
  session?: { id: string; tools: string }
  teams?: { at: number; list: { id: string; key: string; name: string }[]; viewer?: { name: string; email?: string } }
  cycles: Record<string, { at: number; cycle?: { id: string; name: string; endsAt: number } }>
  links: Record<string, { updatedAt: string; at: number; team?: string; prs: LinearTicket["prs"] }>
  // Sub-teams whose tickets each team's cycle was seen to list, so they needn't be queried on their own.
  subteams?: Record<string, { at: number; ids: string[] }>
  // The last result, so the list shows right away after a restart while a refresh runs.
  lastResult?: { key: string; value: SprintResult }
}

const empty = (): Cache => ({ v: STORAGE_VERSION, cycles: {}, links: {} })

// Shared by every folder's plugin instance in this process, so all windows reuse one cache and one helper session.
let cache: Cache | undefined
let loading: Promise<Cache> | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined
// Keyed by the hidden teams, so each choice of teams has its own refresh and result.
const refreshes = new Map<string, { first: Promise<LinearSprint> }>()
const last = new Map<string, LinearSprint>()
const refreshErrors = new Map<string, string>()
const toolCache = new WeakMap<Context, { at: number; epoch: number; tools?: Tools }>()
// Bumped when the user signs in again, so every folder's instance looks its tools up anew.
let toolsEpoch = 0
let sessionChecked: string | undefined

const load = (ctx: Context) => {
  if (cache) return Promise.resolve(cache)
  loading ??= ctx.storage
    .get(STORAGE_KEY)
    .then((value) => {
      const stored = value as Partial<Cache> | undefined
      cache = stored?.v === STORAGE_VERSION ? { ...empty(), ...stored } : empty()
      return cache
    })
    .catch(() => (cache = empty()))
  return loading
}

const save = (ctx: Context) => {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    if (cache) void ctx.storage.set(STORAGE_KEY, cache as never).catch(() => undefined)
  }, 2_000)
}

// The Linear server is whichever MCP namespace offers all four tools, preferring one named after Linear.
const findTools = async (ctx: Context): Promise<Tools | undefined> => {
  const cached = toolCache.get(ctx)
  const ttl = cached?.tools ? TOOLS_TTL_MS : NO_TOOLS_TTL_MS
  if (cached && cached.epoch === toolsEpoch && Date.now() - cached.at < ttl) return cached.tools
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
  const tools = candidates.find((candidate) => /linear/i.test(candidate.prefix)) ?? candidates.at(0)
  toolCache.set(ctx, { at: Date.now(), epoch: toolsEpoch, tools })
  return tools
}

const unwrap = <T>(value: unknown) =>
  (value && typeof value === "object" && "data" in value ? (value as { data: T }).data : value) as T
// How OpenCode names a server's tools: its name with anything but letters, digits, `_` and `-` replaced.
const toolNamespace = (server: string) => server.replace(/[^a-zA-Z0-9_-]/g, "_")

type McpServerInfo = {
  name: string
  title?: string
  status: { status: string; error?: string }
  integrationID?: string
}

// The MCP server behind the Linear tools; while it's signed out it has no tools, so then one named after Linear.
const findServer = async (ctx: Context, tools: Tools | undefined) => {
  const servers = unwrap<McpServerInfo[]>(await ctx.mcp.list())
  if (!Array.isArray(servers)) return undefined
  return (
    (tools && servers.find((server) => `${toolNamespace(server.name)}_` === tools.prefix)) ??
    servers.find((server) => /linear/i.test(`${server.name} ${server.title ?? ""}`))
  )
}

/** Whether a Linear MCP server is configured, even one still waiting for its sign-in. */
export const linearAvailable = async (ctx: Context) => {
  const tools = await findTools(ctx).catch(() => undefined)
  if (tools) return true
  return !!(await findServer(ctx, undefined).catch(() => undefined))
}

type IntegrationInfo = {
  methods?: { id?: string; type: string; label?: string }[]
  connections?: (
    | {
        type: "credential"
        id: string
        label: string
        method: "key" | "oauth" | "external"
        status?: { message?: string }
      }
    | { type: "env"; name: string; status?: { message?: string } }
  )[]
}

const integrationOf = async (ctx: Context, server: McpServerInfo | undefined) => {
  if (!server?.integrationID) return undefined
  return unwrap<IntegrationInfo>(
    await ctx.integration.get({ integrationID: server.integrationID }).catch(() => undefined),
  )
}

/** How Loom reaches Linear: the MCP server, its status, the sign-in it uses and who that is in Linear. */
export const linearAuth = async (ctx: Context): Promise<LinearAuth> => {
  const tools = await findTools(ctx).catch(() => undefined)
  const server = await findServer(ctx, tools).catch(() => undefined)
  if (!server) return { status: "none" }
  const integration = await integrationOf(ctx, server)
  const oauth = integration?.methods?.find((method) => method.type === "oauth" && method.id)
  // OpenCode connects with the integration's newest credential.
  const connection = integration?.connections?.at(-1)
  let viewer: LinearAuth["viewer"]
  if (tools) {
    const state = await load(ctx)
    viewer = state.teams?.viewer
    if (!viewer) {
      const linear = await connect(ctx).catch(() => undefined)
      if (linear) await teamsOf(linear.call, linear.state, Date.now()).catch(() => undefined)
      viewer = state.teams?.viewer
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
  const integration = await integrationOf(ctx, server)
  const method = integration?.methods?.find((item) => item.type === "oauth" && item.id)
  if (!server?.integrationID || !method?.id) return { status: "unavailable" }
  const attempt = unwrap<{
    attemptID: string
    url: string
    mode: "auto" | "code"
    paste?: boolean
    time: { expires: number }
  }>(await ctx.integration.oauth.connect({ integrationID: server.integrationID, methodID: method.id }))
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
const signedIn = async (ctx: Context) => {
  toolsEpoch++
  sessionChecked = undefined
  last.clear()
  refreshErrors.clear()
  const state = await load(ctx)
  state.teams = undefined
  state.cycles = {}
  state.links = {}
  state.subteams = undefined
  state.lastResult = undefined
  save(ctx)
}

/** Where a sign-in stands; `complete` also clears what was cached for the previous sign-in. */
export const linearSignInStatus = async (
  ctx: Context,
  attemptID: string,
): Promise<{ status: "pending" | "complete" | "failed" | "expired"; message?: string }> => {
  const integrationID = attempts.get(attemptID)
  if (!integrationID) return { status: "expired" }
  const result = unwrap<{ status: "pending" | "complete" | "failed" | "expired"; message?: string }>(
    await ctx.integration.oauth.status({ integrationID, attemptID }),
  )
  if (result.status !== "pending") attempts.delete(attemptID)
  if (result.status === "complete") await signedIn(ctx)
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

const outputOf = (result: { output?: unknown; content?: unknown }) => {
  if (result.output !== undefined && typeof result.output !== "string") return result.output
  const text =
    typeof result.output === "string"
      ? result.output
      : Array.isArray(result.content)
        ? result.content.map((part: { text?: string }) => part.text ?? "").join("")
        : ""
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const caller = (tools: Tools, sessionID: string) => {
  const limit = limiter(CALLS_IN_FLIGHT)
  let calls = 0
  return <T>(name: ToolName, input: Record<string, unknown>) =>
    limit(async () => {
      const result = await tools.run[name](input, {
        sessionID: sessionID as never,
        // Left unset so the permission check uses the helper session's own agent.
        agent: undefined as never,
        messageID: "msg_loomlinear" as never,
        id: `call_loomlinear${(calls++).toString(36)}` as never,
        signal: new AbortController().signal,
        progress: async () => {},
        // Linear's tools never call other tools, and a direct call has no host to route one through.
        tool: {
          call: (nested) => {
            throw new Error(`Linear tool ${name} cannot call ${nested} when called directly`)
          },
        },
      })
      return outputOf(result as never) as T
    })
}

type Call = ReturnType<typeof caller>
type IssueRow = {
  id: string
  title: string
  url: string
  status: string
  statusType: string
  assignee?: string | null
  updatedAt: string
  teamId?: string
}

// Settings, its account row and the Sprint list can all ask at once; they share one lookup.
let teamsLoading: Promise<NonNullable<Cache["teams"]>["list"]> | undefined
const teamsOf = async (call: Call, state: Cache, now: number) => {
  if (state.teams && now - state.teams.at < TEAMS_TTL_MS) return state.teams.list
  teamsLoading ??= call<{ name?: string; email?: string; teams?: { id: string; key: string; name: string }[] }>(
    "get_user",
    { query: "me" },
  )
    .then((me) => {
      const list = (me?.teams ?? []).map((team) => ({ id: team.id, key: team.key, name: team.name }))
      const viewer = me?.name ? { name: me.name, ...(me.email ? { email: me.email } : {}) } : undefined
      state.teams = { at: Date.now(), list, ...(viewer ? { viewer } : {}) }
      return list
    })
    .finally(() => (teamsLoading = undefined))
  return teamsLoading
}

const cycleOf = async (call: Call, state: Cache, teamID: string, now: number) => {
  const known = state.cycles[teamID]
  const valid =
    known &&
    (known.cycle ? now < known.cycle.endsAt && now - known.at < CYCLE_TTL_MS : now - known.at < NO_CYCLE_TTL_MS)
  if (valid) return known.cycle
  const found = await call<{ id: string; title?: string; number?: number; endsAt: string }[]>("list_cycles", {
    teamId: teamID,
    type: "current",
  })
  const current = Array.isArray(found) ? found[0] : undefined
  const cycle = current
    ? {
        id: current.id,
        name: current.title || (current.number !== undefined ? `Cycle ${current.number}` : ""),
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
    const result = await call<{ issues?: IssueRow[]; hasNextPage?: boolean; cursor?: string }>("list_issues", {
      team: teamID,
      cycle: cycleID,
      // Only in-progress tickets can carry an open PR; Linear filters the rest out, which cuts the response by most.
      state: "started",
      limit: ISSUE_PAGE,
      fields: ISSUE_FIELDS,
      ...(cursor ? { cursor } : {}),
    })
    issues.push(...(result?.issues ?? []))
    if (!result?.hasNextPage || !result.cursor) break
    cursor = result.cursor
  }
  return issues
}

const linksStale = (
  known: Cache["links"][string] | undefined,
  issue: IssueRow,
  now: number,
  force: boolean,
): boolean => {
  if (!known) return true
  const age = now - known.at
  if (known.prs.length > 0) return age > LINKS_TTL_MS
  return known.updatedAt !== issue.updatedAt || force || age > NO_LINKS_TTL_MS
}

const linksOf = async (call: Call, id: string) => {
  const issue = await call<{ attachments?: { url?: string }[] }>("get_issue", { id })
  const seen = new Set<string>()
  const prs: LinearTicket["prs"] = []
  for (const attachment of issue?.attachments ?? []) {
    const match = PR_URL.exec(attachment.url ?? "")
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

const connect = async (ctx: Context) => {
  const tools = await findTools(ctx)
  if (!tools) return undefined
  const state = await load(ctx)
  const sessionID = await helperSession(ctx, tools, state)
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
    const linear = await connect(ctx)
    if (!linear) return { status: await missing(ctx) }
    const now = Date.now()
    if (fresh) linear.state.teams = undefined
    const teams = await teamsOf(linear.call, linear.state, now)
    const withCycles = await Promise.all(
      teams.map(async (team) => {
        const cycle = await cycleOf(linear.call, linear.state, team.id, now).catch(() => undefined)
        return { ...team, ...(cycle ? { cycle: cycle.name } : {}) }
      }),
    )
    save(ctx)
    return { status: "ok", teams: withCycles }
  } catch (error) {
    return failure(ctx, error)
  }
}

// Without tools, a configured server that's waiting for its sign-in is told apart from no server at all.
const missing = async (ctx: Context) => {
  const server = await findServer(ctx, undefined).catch(() => undefined)
  return server?.status.status === "needs_auth" ? ("needs-auth" as const) : ("unavailable" as const)
}

// Reads the current cycles' in-progress tickets, publishes a result as soon as they're in (with the links known so far),
// then looks up stale links, publishing again as each one resolves. Resolves `first` with that first result.
const refresh = (ctx: Context, key: string, hidden: ReadonlySet<string>, force: boolean) => {
  let resolveFirst!: (value: LinearSprint) => void
  const first = new Promise<LinearSprint>((resolve) => (resolveFirst = resolve))
  const run = async () => {
    const linear = await connect(ctx)
    if (!linear) {
      const status = await missing(ctx)
      last.set(key, { status })
      return resolveFirst({ status })
    }
    const { state, call } = linear
    const now = Date.now()

    const allTeams = await teamsOf(call, state, now)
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
    const covered = (teamID: string) =>
      Object.entries(state.subteams ?? {}).some(
        ([parent, entry]) =>
          parent !== teamID && queried.has(parent) && now - entry.at < SUBTEAMS_TTL_MS && entry.ids.includes(teamID),
      )
    const asked = cycles.filter(({ team }) => !covered(team.id))
    const perTeam = await Promise.all(
      asked.map(async ({ team, cycle }) => ({ team, issues: await issuesOf(call, team.id, cycle.id) })),
    )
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
      Object.entries(state.links).filter(([, entry]) => entry.team !== undefined && !fetched.has(entry.team)),
    )
    const stale: typeof linkable = []
    for (const item of linkable) {
      const known = state.links[item.issue.id]
      // A stale ticket shows the links it had until its lookup returns.
      if (known) links[item.issue.id] = { ...known, team: item.team.id }
      if (linksStale(known, item.issue, now, force)) stale.push(item)
    }

    let pending = stale.length
    const publish = (): SprintResult => {
      const value: SprintResult = {
        status: "ok",
        cycles: cycles.map(({ team, cycle }) => ({ team: team.key, name: cycle.name, endsAt: cycle.endsAt })),
        tickets: linkable
          .filter(({ issue }) => (links[issue.id]?.prs.length ?? 0) > 0)
          .map(({ team, issue }) => ({
            id: issue.id,
            title: issue.title,
            url: issue.url,
            status: issue.status,
            statusType: issue.statusType,
            ...(issue.assignee ? { assignee: issue.assignee } : {}),
            team: team.key,
            prs: links[issue.id].prs,
          })),
        at: now,
        ...(pending > 0 ? { refreshing: true } : {}),
      }
      last.set(key, value)
      return value
    }
    refreshErrors.delete(key)
    resolveFirst(publish())

    await Promise.all(
      stale.map(async ({ team, issue }) => {
        const known = state.links[issue.id]
        const prs = await linksOf(call, issue.id).catch(() => known?.prs)
        // A failed lookup keeps what was known, timed so the next refresh tries again.
        links[issue.id] = prs
          ? { updatedAt: issue.updatedAt, at: Date.now(), team: team.id, prs }
          : { updatedAt: "", at: 0, team: team.id, prs: [] }
        pending--
        publish()
      }),
    )
    // A fetched team's entries are rebuilt from its current cycle, so tickets that left it don't pile up.
    state.links = links
    state.lastResult = { key, value: publish() }
    save(ctx)
  }
  const done = run()
    .catch((error: unknown) => {
      const result = failure(ctx, error)
      refreshErrors.set(key, result.message)
      resolveFirst(result)
    })
    .finally(() => refreshes.delete(key))
  refreshes.set(key, { first })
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
  const state = await load(ctx).catch(() => undefined)
  const known = last.get(key) ?? (state?.lastResult?.key === key ? state.lastResult.value : undefined)
  const shown = (value: LinearSprint, refreshing: boolean): LinearSprint => {
    if (value.status !== "ok") return value
    const refreshError = refreshErrors.get(key)
    return { ...value, refreshing: refreshing || !!value.refreshing, ...(refreshError ? { refreshError } : {}) }
  }
  const running = refreshes.get(key)
  if (running) return known ? shown(known, true) : running.first
  if (poll && known) return shown(known, false)
  const fresh = known?.status === "ok" && Date.now() - known.at < RESULT_FRESH_MS
  if (known && fresh && !force) return shown(known, false)
  const first = refresh(ctx, key, new Set(hidden), force)
  // With something to show already, it shows now and the refresh carries on behind it.
  return known?.status === "ok" ? shown(known, true) : first
}
