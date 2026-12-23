import { Schema } from "effect"
import { decode } from "../decode"
import { parseOutput, run } from "./gh"

// After a rename or transfer GitHub still answers to a repository's old name, but its replies use the new one. A clone's
// remote keeps the old name until someone edits it, so names are compared as GitHub has them now.
const names = new Map<string, { name: string; at: number }>()
const lookups = new Map<string, { at: number; done: Promise<void> }>()
const KNOWN_MS = 60 * 60_000
const RETRY_MS = 60_000
// Without a connection `gh` can take half a minute to give up, and what's asked here worked offline before.
const WAIT_MS = 3_000

const Reply = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
})
const Named = Schema.Struct({ nameWithOwner: Schema.String })

export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The repo's name now, as far as GitHub has said. */
export const currentName = (repo: string) => {
  const known = names.get(repo.toLowerCase())?.name
  return known && !sameName(known, repo) ? known : repo
}

/** Remembers what GitHub calls the repo that was asked for as `repo`; `reply` is its `repository` in the answer. */
export const noteName = (repo: string, reply: unknown) => {
  const name = decode(Named, reply)?.nameWithOwner
  if (name) names.set(repo.toLowerCase(), { name, at: Date.now() })
}

const ask = async (repos: string[]) => {
  const fields = repos.map((repo, i) => {
    const [owner, name] = repo.split("/")
    return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { nameWithOwner }`
  })
  // A repository that's gone or private is an error beside the others' names.
  const output = await run("gh", ["api", "graphql", "-f", `query=query { ${fields.join(" ")} }`])
  const data = parseOutput(Reply, output.stdout)?.data
  repos.forEach((repo, i) => noteName(repo, data?.[`r${i}`]))
}

/** Asks GitHub what these repos are called now, for those it hasn't said lately. */
export const lookUpNames = async (repos: readonly string[]) => {
  const now = Date.now()
  const wanted = [...new Map(repos.map((repo) => [repo.toLowerCase(), repo])).values()].filter(
    (repo) => now - (names.get(repo.toLowerCase())?.at ?? -Infinity) >= KNOWN_MS,
  )
  const unasked = wanted.filter((repo) => now - (lookups.get(repo.toLowerCase())?.at ?? -Infinity) >= RETRY_MS)
  if (unasked.length > 0) {
    const done = ask(unasked)
    for (const repo of unasked) lookups.set(repo.toLowerCase(), { at: now, done })
  }
  const pending = wanted.flatMap((repo) => lookups.get(repo.toLowerCase())?.done ?? [])
  if (pending.length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS)))
  await Promise.race([Promise.all(pending), late])
  clearTimeout(timer)
}

/** Whether both name one repo, now or before a rename. Only asks GitHub when they differ. */
export const sameRepo = async (a: string, b: string) => {
  if (sameName(currentName(a), currentName(b))) return true
  await lookUpNames([a, b])
  return sameName(currentName(a), currentName(b))
}
