import { execFile } from "node:child_process"
import { isAbsolute, resolve as resolvePath } from "node:path"
import { Schema } from "effect"
import { decode, decodeJson } from "../decode"
import { GIT_ENV, STATUS_TIMEOUT_MS } from "../git/run"
import type { AgentPr } from "../rpc/github-types"
import type { TypedHandlers, Server } from "./context"
import { MAX_DIRECTORIES } from "./limits"

export const PR_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i
const PR_SHORT = /^([\w.-]+)\/([\w.-]+)#(\d+)$/

// A GitHub pull request URL or `owner/repo#number`.
export const parsePrReference = (text: string) => {
  const match = PR_URL.exec(text) ?? PR_SHORT.exec(text.trim())
  return match ? { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) } : undefined
}

const PrView = Schema.Struct({
  url: Schema.optional(Schema.String),
  createdAt: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
})
const StoredOffers = Schema.Struct({
  prs: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({ repo: Schema.String, number: Schema.Number, auto: Schema.Boolean, at: Schema.Number }),
      ),
    ),
  ),
  at: Schema.optional(Schema.Number),
})
const ShowPrInput = Schema.Struct({ pullRequest: Schema.String })
const ShellInput = Schema.Struct({ command: Schema.optional(Schema.String), workdir: Schema.optional(Schema.Unknown) })

export const AGENT_PR_PREFIX = "agent-pr/"
export const AGENT_PR_SESSIONS_KEPT = 200
export const AGENT_PRS_PER_SESSION = 20
export const MAX_SESSION_DEPTH = 10
// After a `gh pr create` that printed no PR link: when to ask `gh` for the branch's PR, from the call's end.
export const PR_WATCH_DELAYS_MS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000]
// GitHub's clock and ours may disagree a little about when the PR was created.
export const CREATED_SLACK_MS = 60_000

// The open PR of the branch checked out in `directory`, if `gh` finds one.
export const currentBranchPr = (directory: string) =>
  new Promise<{ repo: string; number: number; created: number } | undefined>((done) => {
    execFile(
      "gh",
      ["pr", "view", "--json", "url,createdAt,state"],
      {
        cwd: directory,
        timeout: STATUS_TIMEOUT_MS,
        env: { ...GIT_ENV, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) return done(undefined)
        const view = decodeJson(PrView, stdout)
        const pr = view?.url && view.state === "OPEN" ? parsePrReference(view.url) : undefined
        done(pr && view?.createdAt ? { ...pr, created: Date.parse(view.createdAt) } : undefined)
      },
    )
  })

// False when GitHub says there's no such PR (an issue's number, say); undefined when `gh` can't tell, e.g. it isn't
// installed or signed in, so the PR is shown anyway. Asks GraphQL directly: `gh pr view` also accepts issue numbers.
const PR_EXISTS_QUERY =
  "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){number}}}"
export const prExists = (pr: { repo: string; number: number }) =>
  new Promise<boolean | undefined>((done) => {
    const [owner, name] = pr.repo.split("/")
    execFile(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${PR_EXISTS_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${pr.number}`,
      ],
      { timeout: STATUS_TIMEOUT_MS, env: { ...GIT_ENV, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return done(true)
        done(/Could not resolve to a (PullRequest|Repository)/i.test(`${stderr}${stdout}`) ? false : undefined)
      },
    )
  })

export const GH_PR_CREATE = /\bgh\s+pr\s+(create|new)\b/
// MCP tools such as GitHub's `create_pull_request`, possibly behind a server prefix (`github_`, `github.`). Anchored so
// review tools such as `create_pull_request_review`, whose results link the reviewed PR, don't count.
export const CREATE_PR_TOOL = /(^|[_.])(create_?pull_?request|pull_?request_?create)(_with_copilot)?$/i

// The text a tool returned, from its content parts and structured output.
export const resultText = (result: {
  output?: unknown
  content?: string | ReadonlyArray<{ type: string; text?: string }>
}) => {
  const parts: string[] = []
  if (typeof result.content === "string") parts.push(result.content)
  else for (const part of result.content ?? []) if (part.type === "text" && part.text) parts.push(part.text)
  if (typeof result.output === "string") parts.push(result.output)
  else if (result.output !== undefined) parts.push(JSON.stringify(result.output))
  return parts.join("\n")
}

/**
 * Offers the pull requests a session's agent creates, or asks to show, as PR tabs beside that session: through the
 * `show_pull_request` tool and by watching `gh pr create` and GitHub MCP tool calls.
 */
export function createAgentPrs({ ctx, queued, events }: Server) {
  // A subagent's session has no tab of its own, so its pull requests belong to the session the user started.
  const rootSession = async (sessionID: string) => {
    let id = sessionID
    for (let depth = 0; depth < MAX_SESSION_DEPTH; depth++) {
      const parent = await ctx.session
        .get({ sessionID: id })
        .then((session) => session.parentID)
        .catch(() => undefined)
      if (!parent) break
      id = parent
    }
    return id
  }

  // Each session's recent offers are stored so a window that missed the live event (closed, still connecting, or
  // without the session's tab) can still act on them later. A PR offered again replaces its earlier offer.
  const storedOffers = async (sessionID: string) =>
    decode(StoredOffers, await ctx.storage.get(`${AGENT_PR_PREFIX}${sessionID}`))?.prs ?? []

  const showPr = async (sessionID: string, pr: { repo: string; number: number }, auto: boolean) => {
    const root = await rootSession(sessionID)
    const offer: AgentPr = { repo: pr.repo, number: pr.number, auto, at: Date.now() }
    const key = `${AGENT_PR_PREFIX}${root}`
    const fresh = await queued(key, async () => {
      const stored = await storedOffers(root)
      const same = (item: AgentPr) =>
        item.repo.toLowerCase() === offer.repo.toLowerCase() && item.number === offer.number
      // Noticing a PR the session already has, e.g. from a retried `gh pr create`, must not bring back a pill the
      // user dismissed. Asking to show it always offers it again.
      if (auto && stored.some(same)) return false
      const kept = stored.filter((item) => !same(item))
      await ctx.storage.set(key, { prs: [...kept, offer].slice(-AGENT_PRS_PER_SESSION), at: offer.at })
      return true
    })
    if (!fresh) return
    await events.emit("openPr", { sessionID: root, ...offer })
    void pruneAgentPrs()
  }

  const pruneAgentPrs = async () => {
    const page = await ctx.storage.scan({ prefix: AGENT_PR_PREFIX, limit: 1_000 })
    if (page.entries.length <= AGENT_PR_SESSIONS_KEPT) return
    const at = (value: unknown) => decode(StoredOffers, value)?.at ?? 0
    const oldest = [...page.entries]
      .sort((a, b) => at(a.value) - at(b.value))
      .slice(0, page.entries.length - AGENT_PR_SESSIONS_KEPT)
    await Promise.all(oldest.map((entry) => ctx.storage.remove(entry.key)))
  }

  // `gh pr create --web`, or one run in the background, prints no PR link when the tool call ends. Asks `gh` a few
  // times for the PR of the branch checked out where the command ran, and offers it once one that new exists.
  const watchTimers = new Set<ReturnType<typeof setTimeout>>()

  const watchForPr = async (sessionID: string, workdir: string | undefined, since: number) => {
    const session = await ctx.session.get({ sessionID }).catch(() => undefined)
    const base = session?.location.directory
    const directory = workdir && isAbsolute(workdir) ? workdir : base && resolvePath(base, workdir ?? ".")
    if (!directory) return
    const check = async (attempt: number) => {
      const found = await currentBranchPr(directory)
      if (found && found.created >= since - CREATED_SLACK_MS) return void showPr(sessionID, found, true)
      const delay = PR_WATCH_DELAYS_MS.at(attempt + 1)
      if (delay === undefined) return
      const timer = setTimeout(() => {
        watchTimers.delete(timer)
        void check(attempt + 1)
      }, delay)
      watchTimers.add(timer)
    }
    const timer = setTimeout(() => {
      watchTimers.delete(timer)
      void check(0)
    }, PR_WATCH_DELAYS_MS[0])
    watchTimers.add(timer)
  }

  const install = async () => {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "show_pull_request",
        description:
          "Opens a GitHub pull request in the PR panel beside this session in OpenCode Desktop, so the user can follow its checks, reviews and comments. Call it after creating or pushing to a pull request, or when the user asks to see one.",
        input: {
          type: "object",
          properties: {
            pullRequest: {
              type: "string",
              description: "The pull request's URL, or owner/repo#number.",
            },
          },
          required: ["pullRequest"],
          additionalProperties: false,
        },
        options: { codemode: false },
        execute: async (input, context) => {
          const pr = parsePrReference(decode(ShowPrInput, input)?.pullRequest ?? "")
          if (!pr) return { content: "Expected a GitHub pull request URL or owner/repo#number." }
          if ((await prExists(pr)) === false) {
            return { content: `${pr.repo}#${pr.number} isn't a pull request (it may be an issue, or not exist).` }
          }
          await showPr(context.sessionID, pr, false)
          return {
            content: `Added ${pr.repo}#${pr.number} as a PR tab beside this session. If OpenCode Desktop isn't open, the tab appears when the user opens this session there.`,
          }
        },
      })
    })

    // Offers pull requests the agent creates through `gh` or a GitHub MCP tool, without being asked.
    const started = new Map<string, number>()

    await ctx.tool.hook("execute.before", (event) => {
      // Interrupted calls never reach execute.after.
      if (started.size > 1_000) started.clear()
      started.set(event.id, Date.now())
    })

    await ctx.tool.hook("execute.after", (event) => {
      const since = started.get(event.id) ?? Date.now()
      started.delete(event.id)
      const input = decode(ShellInput, event.input)
      if ((event.tool === "shell" || event.tool === "bash") && input?.command !== undefined) {
        if (!GH_PR_CREATE.test(input.command)) return
        // `gh pr create` prints the new PR's URL last. When it refuses a duplicate it fails, printing the existing
        // PR's URL, so a failed call is read too; a failure without a URL created nothing to watch for.
        const text = event.status === "completed" ? resultText(event.result) : event.error.message
        const urls = text.match(new RegExp(PR_URL.source, "gi"))
        const pr = urls ? parsePrReference(urls[urls.length - 1]) : undefined
        if (pr) return void showPr(event.sessionID, pr, true)
        if (event.status !== "completed") return
        return void watchForPr(event.sessionID, typeof input.workdir === "string" ? input.workdir : undefined, since)
      }
      if (event.status !== "completed" || !CREATE_PR_TOOL.test(event.tool)) return
      const pr = parsePrReference(resultText(event.result))
      if (pr) void showPr(event.sessionID, pr, true)
    })
  }

  const stop = () => {
    for (const timer of watchTimers) clearTimeout(timer)
    watchTimers.clear()
  }

  const handlers = {
    agentPrs: async (input) => {
      const { sessionIDs } = input
      const prs: Record<string, AgentPr[]> = {}
      await Promise.all(
        [...new Set(sessionIDs)].slice(0, MAX_DIRECTORIES).map(async (sessionID) => {
          const offers = await storedOffers(sessionID)
          if (offers.length > 0) prs[sessionID] = offers
        }),
      )
      return { prs }
    },
  } satisfies Partial<TypedHandlers>

  return { handlers, install, stop }
}
