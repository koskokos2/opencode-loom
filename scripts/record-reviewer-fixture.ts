// Records a pull request's reviewer data as an anonymised fixture for tests/reviewers.test.ts.
//
//   bun scripts/record-reviewer-fixture.ts <owner/repo#number> <fixture-name> "<what the case shows>"
//   bun scripts/record-reviewer-fixture.ts --from <pull-request.json> <fixture-name> "<what the case shows>"
//
// --from reads a saved `pullRequest` node from the query below, with an optional `codeOwners: { text, files }`, instead
// of asking GitHub. Every person, bot, team, organisation and path is renamed, and names, avatars and links are
// dropped, so fixtures carry no real identities. CODEOWNERS keeps only the lines that match a changed file.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { codeOwnersOf } from "../src/github/pr-details.ts"
import { ownersOf, parseCodeOwners, type CodeOwner, type CodeOwnersError } from "../src/codeowners.ts"
import { REVIEWER_FIELDS } from "../src/reviewers.ts"

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      isDraft
      reviewDecision
      author { login __typename }
      ${REVIEWER_FIELDS}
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

type CodeOwnersData = { text: string | null; files: string[]; required?: boolean; errors?: readonly CodeOwnersError[] }
const load = async (): Promise<{ pr: Record<string, any>; codeOwners?: CodeOwnersData }> => {
  if (fromFile) {
    const { codeOwners, ...pr } = JSON.parse(readFileSync(sourceArg, "utf8"))
    return { pr, codeOwners }
  }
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
  const codeOwners = await codeOwnersOf(owner, repo, Number(number))
  return {
    pr: reply.data.repository.pullRequest,
    codeOwners: codeOwners && { ...codeOwners, files: [...codeOwners.files] },
  }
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
  const key = login.toLowerCase()
  let alias = people.get(key)
  if (alias === undefined) {
    if (bots.has(login)) alias = `bot-${++botCount}`
    else {
      alias = PEOPLE[humanCount] ?? `person-${humanCount + 1}`
      humanCount++
    }
    people.set(key, alias)
  }
  return alias
}
// Teams are keyed by org/slug where known, since CODEOWNERS names them that way.
const team = (key: string) => {
  const normal = key.toLowerCase()
  let alias = teams.get(normal)
  if (alias === undefined) {
    alias = `Team ${String.fromCharCode(65 + teams.size)}`
    teams.set(normal, alias)
  }
  return alias
}
const slugOf = (teamName: string) => `acme/${teamName.toLowerCase().replace(/\s+/g, "-")}`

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
  const teamName = isTeam ? team(String(node.combinedSlug ?? node.name)) : undefined
  for (const [key, child] of Object.entries(node)) {
    if (key === "avatarUrl" || key === "url") continue
    if (key === "login" && typeof child === "string") out.login = person(child)
    else if (key === "name" && typeof child === "string") {
      if (teamName) out.name = teamName
    } else if (key === "combinedSlug" && teamName) out.combinedSlug = slugOf(teamName)
    else out[key] = anonymise(child)
  }
  return out
}

// Path parts become made-up words; extensions and wildcards stay, so patterns still match the same files.
const words = new Map<string, string>()
const word = (text: string) => {
  let made = words.get(text)
  if (made === undefined) {
    made = `part${words.size + 1}`
    words.set(text, made)
  }
  return made
}
const anonymiseSegment = (segment: string) =>
  segment.replace(/[^*?/]+/g, (run) => {
    const dot = run.lastIndexOf(".")
    if (dot > 0) return `${word(run.slice(0, dot))}${run.slice(dot)}`
    if (dot === 0) return run
    return word(run)
  })
const anonymisePath = (path: string) => path.split("/").map(anonymiseSegment).join("/")
const anonymiseOwner = (token: string) => {
  if (!token.startsWith("@")) return "owner@example.com"
  const owner = token.slice(1)
  return owner.includes("/") ? `@${slugOf(team(owner))}` : `@${person(owner)}`
}
const describeOwners = (owners: CodeOwner[], mapOwner: (owner: CodeOwner) => string) =>
  owners.map(mapOwner).sort().join(" ")

// GitHub's error positions don't survive dropping lines, so the owners and lines it ignores are removed up front.
const applyErrors = (text: string, errors: readonly CodeOwnersError[] = []) =>
  text
    .split(/\r?\n/)
    .map((line, index) => {
      const here = errors.filter((e) => e.line === index + 1)
      if (here.some((e) => e.kind !== "Unknown owner")) return ""
      return here
        .map((e) => e.column - 1)
        .sort((a, b) => b - a)
        .reduce((out, start) => out.slice(0, start) + out.slice(start).replace(/^\S+/, ""), line)
    })
    .join("\n")

const anonymiseCodeOwners = ({ text: rawText, files, required, errors }: CodeOwnersData): CodeOwnersData => {
  const extra = required !== undefined ? { required } : {}
  if (rawText === null) return { text: null, files: [], ...extra }
  const text = applyErrors(rawText, errors)
  const lines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|[^\\])#.*$/, "$1").trim()
    if (!line) continue
    const [pattern, ...owners] = line.split(/\s+/)
    const rule = parseCodeOwners(line).at(0)
    if (!rule || !files.some((path) => rule.test(path))) continue
    lines.push([anonymisePath(pattern), ...owners.map(anonymiseOwner)].join(" "))
  }
  const result = { text: lines.join("\n") + "\n", files: files.map(anonymisePath), ...extra }
  // Anonymising must not change who owns what.
  const before = parseCodeOwners(text)
  const after = parseCodeOwners(result.text)
  const mapped = (owner: CodeOwner) =>
    owner.kind === "user" ? person(owner.login) : owner.kind === "team" ? slugOf(team(owner.slug)) : "email"
  const plain = (owner: CodeOwner) =>
    owner.kind === "user" ? owner.login : owner.kind === "team" ? owner.slug : "email"
  files.forEach((path, index) => {
    const expected = describeOwners(ownersOf(before, path), mapped)
    const actual = describeOwners(ownersOf(after, result.files[index]), plain)
    if (expected !== actual) throw new Error(`Anonymising changed the owners of ${path}: ${expected} vs ${actual}`)
  })
  return result
}

const { pr, codeOwners } = await load()
collectBots(pr)
if (pr.author?.login) person(pr.author.login)
const fixture = {
  description,
  pr: anonymise(pr),
  ...(codeOwners ? { codeOwners: anonymiseCodeOwners(codeOwners) } : {}),
}
writeFileSync(
  new URL(`../tests/fixtures/reviewers/${name}.json`, import.meta.url),
  JSON.stringify(fixture, null, 2) + "\n",
)
console.log(`Wrote tests/fixtures/reviewers/${name}.json${codeOwners ? "" : " (no CODEOWNERS)"}`)
