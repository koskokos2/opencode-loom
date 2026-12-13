import { Schema } from "effect"
import { decode, decodeJson } from "./decode"

/**
 * One owner on a CODEOWNERS line: a person by login, or a team by `org/slug`, both lowercased for matching since GitHub
 * names are case-insensitive. `name` keeps the login as written. Emails can't be matched to accounts.
 */
export type CodeOwner =
  { kind: "user"; login: string; name: string } | { kind: "team"; slug: string } | { kind: "email" }

type Rule = { test: (path: string) => boolean; owners: CodeOwner[] }

const escapeRegExp = (text: string) => text.replace(/[.+^${}()|[\]\\]/g, "\\$&")

// GitHub's CODEOWNERS patterns follow .gitignore, except that `!` negation and `[ ]` ranges aren't supported, and a
// pattern whose last part has a `*`, such as `docs/*`, matches files in that folder but not in its subfolders.
const compilePattern = (raw: string): ((path: string) => boolean) | undefined => {
  if (raw.startsWith("!") || raw.includes("[") || raw.includes("]")) return undefined
  let pattern = raw
  const dirOnly = pattern.endsWith("/")
  if (dirOnly) pattern = pattern.replace(/\/+$/, "")
  const anchored = pattern.includes("/")
  pattern = pattern.replace(/^\/+/, "")
  if (!pattern) return () => true
  let body = ""
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith("**/", i)) {
      body += "(?:.*/)?"
      i += 2
    } else if (pattern.startsWith("/**", i) && i + 3 === pattern.length) {
      body += "/.*"
      i += 2
    } else if (pattern.startsWith("**", i)) {
      body += ".*"
      i += 1
    } else if (pattern[i] === "*") body += "[^/]*"
    else if (pattern[i] === "?") body += "[^/]"
    else body += escapeRegExp(pattern[i])
  }
  const last = pattern.slice(pattern.lastIndexOf("/") + 1)
  const descends = !last.includes("*") || last === "**"
  const suffix = dirOnly ? "/.*" : descends ? "(?:/.*)?" : ""
  const regex = new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}${suffix}$`)
  return (path) => regex.test(path)
}

const parseOwner = (token: string): CodeOwner | undefined => {
  if (token.startsWith("@")) {
    const name = token.slice(1)
    return name.includes("/")
      ? { kind: "team", slug: name.toLowerCase() }
      : { kind: "user", login: name.toLowerCase(), name }
  }
  return token.includes("@") ? { kind: "email" } : undefined
}

/** A problem GitHub found in the default branch's CODEOWNERS, at a 1-based line and column. */
export type CodeOwnersError = { kind: string; line: number; column: number }

/**
 * The rules of a CODEOWNERS file, in file order. Lines GitHub would reject are skipped, as GitHub skips them. With
 * `errors` from GitHub, an owner it reports as unknown, meaning missing or without write access, is dropped from its
 * line, and a line with any other error is skipped.
 */
export function parseCodeOwners(text: string, errors: readonly CodeOwnersError[] = []): Rule[] {
  const unknownOwners = new Set(errors.filter((e) => e.kind === "Unknown owner").map((e) => `${e.line}:${e.column}`))
  const badLines = new Set(errors.filter((e) => e.kind !== "Unknown owner").map((e) => e.line))
  const rules: Rule[] = []
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const lineNumber = index + 1
    if (badLines.has(lineNumber)) return
    const line = rawLine.replace(/(^|[^\\])#.*$/, "$1")
    const tokens = [...line.matchAll(/\S+/g)]
    if (!tokens.length) return
    const [pattern, ...ownerTokens] = tokens
    const test = compilePattern(pattern[0].replace(/\\#/g, "#"))
    if (!test) return
    const owners: CodeOwner[] = []
    for (const token of ownerTokens) {
      const owner = parseOwner(token[0])
      if (!owner) return
      if (!unknownOwners.has(`${lineNumber}:${token.index + 1}`)) owners.push(owner)
    }
    rules.push({ test, owners })
  })
  return rules
}

/** The owners of a path: those of the last matching line, or none when no line matches or it lists no owners. */
export function ownersOf(rules: Rule[], path: string): CodeOwner[] {
  for (let i = rules.length - 1; i >= 0; i--) if (rules[i].test(path)) return rules[i].owners
  return []
}

const nullable = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema))
const RuleNode = Schema.Struct({
  type: Schema.optional(Schema.String),
  parameters: nullable(Schema.Struct({ requireCodeOwnerReview: Schema.optional(Schema.Boolean) })),
  repositoryRuleset: nullable(Schema.Struct({ enforcement: Schema.optional(Schema.String) })),
})
const Location = nullable(
  Schema.Struct({
    object: nullable(
      Schema.Struct({ text: Schema.optional(Schema.String), isTruncated: Schema.optional(Schema.Boolean) }),
    ),
  }),
)
// Rules and errors are read one by one, so one GitHub can't describe doesn't hide the rest.
const BaseRef = Schema.Struct({
  rules: nullable(Schema.Struct({ nodes: nullable(Schema.Array(Schema.Unknown)) })),
  refUpdateRule: nullable(Schema.Struct({ requiresCodeOwnerReviews: Schema.optional(Schema.Boolean) })),
  target: nullable(Schema.Struct({ github: Location, root: Location, docs: Location })),
})
type BaseRef = typeof BaseRef.Type
const CodeOwnersErrorNode = Schema.Struct({ kind: Schema.String, line: Schema.Number, column: Schema.Number })
const FileNode = Schema.Struct({ path: Schema.String })
const PageReply = Schema.Struct({
  data: nullable(
    Schema.Struct({
      repository: nullable(
        Schema.Struct({
          defaultBranchRef: nullable(Schema.Struct({ name: Schema.optional(Schema.String) })),
          codeowners: nullable(Schema.Struct({ errors: nullable(Schema.Array(Schema.Unknown)) })),
          pullRequest: nullable(
            Schema.Struct({
              baseRefName: nullable(Schema.String),
              files: nullable(
                Schema.Struct({
                  pageInfo: nullable(
                    Schema.Struct({ hasNextPage: Schema.optional(Schema.Boolean), endCursor: nullable(Schema.String) }),
                  ),
                  nodes: nullable(Schema.Array(Schema.Unknown)),
                }),
              ),
              baseRef: nullable(BaseRef),
            }),
          ),
        }),
      ),
    }),
  ),
})

/**
 * Whether the base branch requires a code owner's approval: true when an enforced ruleset does, otherwise what the
 * branch rule GitHub shows non-admins says. Undefined when neither is visible, as with classic branch protection
 * read without admin rights. Rulesets in evaluate mode don't enforce anything, so they're ignored.
 */
export function codeOwnerReviewRequired(baseRef: BaseRef | null | undefined): boolean | undefined {
  const rules = (baseRef?.rules?.nodes ?? []).flatMap((node) => decode(RuleNode, node) ?? [])
  const enforced = rules.some(
    (rule) =>
      rule.type === "PULL_REQUEST" &&
      !!rule.parameters?.requireCodeOwnerReview &&
      (rule.repositoryRuleset?.enforcement ?? "ACTIVE") === "ACTIVE",
  )
  if (enforced) return true
  const visible = baseRef?.refUpdateRule
  return visible ? !!visible.requiresCodeOwnerReviews : undefined
}

/**
 * One page of the CODEOWNERS query's reply: the changed files on it, where the next page starts, the CODEOWNERS text
 * (null when the base branch has no usable file), whether code owner review is required, and the problems GitHub
 * found in CODEOWNERS. GitHub reports those for the default branch only, so they're kept only when the PR targets it.
 * GitHub uses the first of `.github/`, the root and `docs/`. A location without the file is reported as an error next
 * to the data, so the reply is read even when gh fails. Undefined when the reply has no file list at all.
 */
export function readCodeOwnersPage(
  stdout: string,
): { text: string | null; files: string[]; next?: string; required?: boolean; errors?: CodeOwnersError[] } | undefined {
  const repository = decodeJson(PageReply, stdout)?.data?.repository
  if (!repository) return undefined
  const pr = repository.pullRequest
  if (!pr?.files) return undefined
  const target = pr.baseRef?.target
  const blob = [target?.github, target?.root, target?.docs].find((entry) => entry?.object)?.object
  const text = blob && !blob.isTruncated && typeof blob.text === "string" ? blob.text : null
  const files = (pr.files.nodes ?? []).flatMap((node) => decode(FileNode, node)?.path ?? [])
  const next = pr.files.pageInfo?.hasNextPage ? pr.files.pageInfo.endCursor : undefined
  const required = codeOwnerReviewRequired(pr.baseRef)
  const onDefault = !!pr.baseRefName && pr.baseRefName === repository.defaultBranchRef?.name
  const errors = onDefault
    ? (repository.codeowners?.errors ?? []).flatMap((error) => decode(CodeOwnersErrorNode, error) ?? [])
    : undefined
  return {
    text,
    files,
    ...(next ? { next } : {}),
    ...(required !== undefined ? { required } : {}),
    ...(errors?.length ? { errors } : {}),
  }
}

export const ownerKey = (owner: CodeOwner) =>
  owner.kind === "user" ? `user:${owner.login}` : owner.kind === "team" ? `team:${owner.slug}` : "email"

/**
 * The owners whose approval could still satisfy a CODEOWNERS line, with the changed files each one owns. A line is
 * satisfied once any of its owners approves, so the other owners on it drop out. Lines owned only by emails are
 * skipped, since their approvals can't be recognised.
 */
export function outstandingOwners(
  text: string,
  files: readonly string[],
  approved: { logins: ReadonlySet<string>; teams: ReadonlySet<string> },
  errors: readonly CodeOwnersError[] = [],
): Map<string, { owner: CodeOwner; files: string[] }> {
  const rules = parseCodeOwners(text, errors)
  const outstanding = new Map<string, { owner: CodeOwner; files: string[] }>()
  for (const path of files) {
    const owners = ownersOf(rules, path).filter((owner) => owner.kind !== "email")
    if (!owners.length) continue
    const satisfied = owners.some((owner) =>
      owner.kind === "user" ? approved.logins.has(owner.login) : approved.teams.has(owner.slug),
    )
    if (satisfied) continue
    for (const owner of owners) {
      const key = ownerKey(owner)
      const entry = outstanding.get(key) ?? { owner, files: [] }
      entry.files.push(path)
      outstanding.set(key, entry)
    }
  }
  return outstanding
}
