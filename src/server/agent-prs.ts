import { execFile } from "node:child_process"
import { GIT_ENV, STATUS_TIMEOUT_MS } from "../git/run"

export const PR_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/i
const PR_SHORT = /^([\w.-]+)\/([\w.-]+)#(\d+)$/

// A GitHub pull request URL or `owner/repo#number`.
export const parsePrReference = (text: string) => {
  const match = PR_URL.exec(text) ?? PR_SHORT.exec(text.trim())
  return match ? { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) } : undefined
}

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
      { cwd: directory, timeout: STATUS_TIMEOUT_MS, env: { ...GIT_ENV, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } },
      (error, stdout) => {
        if (error) return done(undefined)
        try {
          const view = JSON.parse(stdout) as { url?: string; createdAt?: string; state?: string }
          const pr = view.url && view.state === "OPEN" ? parsePrReference(view.url) : undefined
          done(pr && view.createdAt ? { ...pr, created: Date.parse(view.createdAt) } : undefined)
        } catch {
          done(undefined)
        }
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
      { timeout: STATUS_TIMEOUT_MS, env: { ...GIT_ENV, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } },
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
