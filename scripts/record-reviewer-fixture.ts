// Records a pull request's reviewer data as an anonymised fixture for tests/reviewers.test.js.
//
//   bun scripts/record-reviewer-fixture.ts <owner/repo#number> <fixture-name> "<what the case shows>"
//   bun scripts/record-reviewer-fixture.ts --from <pull-request.json> <fixture-name> "<what the case shows>"
//
// --from reads a saved `pullRequest` node from the query below instead of asking GitHub. Every person, bot, team and
// organisation is renamed, and names, avatars and links are dropped, so fixtures carry no real identities.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { REVIEWER_FIELDS } from "../src/reviewers.ts"

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      isDraft
      reviewDecision
      author { login __typename }
      ${REVIEWER_FIELDS}
      latestReviews(first: 30) {
        nodes { author { login __typename } state submittedAt onBehalfOf(first: 10) { nodes { name combinedSlug } } }
      }
    }
  }
}`

const [source, sourceArg, ...rest] = process.argv.slice(2)
const fromFile = source === "--from"
const [name, description] = fromFile ? rest : [sourceArg, rest[0]]
if (!source || (fromFile && !sourceArg) || !name || !description) {
  console.error(
    'Usage: bun scripts/record-reviewer-fixture.ts <owner/repo#number | --from file.json> <fixture-name> "<description>"',
  )
  process.exit(1)
}

const load = (): Record<string, any> => {
  if (fromFile) return JSON.parse(readFileSync(sourceArg, "utf8"))
  const match = /^([^/]+)\/([^#]+)#(\d+)$/.exec(source)
  if (!match) throw new Error(`Expected owner/repo#number, got ${source}`)
  const [, owner, repo, number] = match
  const reply = JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${repo}`,
        "-F",
        `number=${number}`,
      ],
      { encoding: "utf8" },
    ),
  )
  return reply.data.repository.pullRequest
}

const PEOPLE = [
  "alice",
  "bob",
  "carol",
  "dave",
  "erin",
  "frank",
  "grace",
  "heidi",
  "ivan",
  "judy",
  "ken",
  "lena",
  "mike",
]
const people = new Map<string, string>()
const bots = new Set<string>()
const teams = new Map<string, string>()
let humanCount = 0
let botCount = 0
const person = (login: string) => {
  if (!people.has(login)) {
    if (bots.has(login)) people.set(login, `bot-${++botCount}`)
    else {
      people.set(login, PEOPLE[humanCount] ?? `person-${humanCount + 1}`)
      humanCount++
    }
  }
  return people.get(login)!
}
const team = (teamName: string) => {
  if (!teams.has(teamName)) teams.set(teamName, `Team ${String.fromCharCode(65 + teams.size)}`)
  return teams.get(teamName)!
}

// Bots are only typed in some places, so collect them first to name them consistently everywhere.
const collectBots = (value: unknown) => {
  if (!value || typeof value !== "object") return
  const node = value as Record<string, unknown>
  if (node.__typename === "Bot" && typeof node.login === "string") bots.add(node.login)
  for (const child of Object.values(node)) collectBots(child)
}

const anonymise = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(anonymise)
  if (!value || typeof value !== "object") return value
  const node = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  const isTeam = typeof node.combinedSlug === "string" || (typeof node.name === "string" && !("login" in node))
  for (const [key, child] of Object.entries(node)) {
    if (key === "avatarUrl" || key === "url") continue
    if (key === "login" && typeof child === "string") out.login = person(child)
    else if (key === "name" && typeof child === "string") {
      if (isTeam) out.name = team(child)
    } else if (key === "combinedSlug" && typeof child === "string") {
      out.combinedSlug = `acme/${team(typeof node.name === "string" ? node.name : child)
        .toLowerCase()
        .replace(/\s+/g, "-")}`
    } else out[key] = anonymise(child)
  }
  return out
}

const pr = load()
collectBots(pr)
if (pr.author?.login) person(pr.author.login)
writeFileSync(
  new URL(`../tests/fixtures/reviewers/${name}.json`, import.meta.url),
  JSON.stringify({ description, pr: anonymise(pr) }, null, 2) + "\n",
)
console.log(`Wrote tests/fixtures/reviewers/${name}.json`)
