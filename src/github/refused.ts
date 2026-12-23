import { Schema } from "effect"
import { type Output, parseOutput } from "./gh"

const Refused = Schema.Struct({
  errors: Schema.Array(
    Schema.Struct({
      type: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      path: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
    }),
  ),
})
const isRefusal = ({ type }: { type?: string }) => type === "FORBIDDEN" || type === "NOT_FOUND"
const errorsIn = (stdout: string) => parseOutput(Refused, stdout)?.errors ?? []

/**
 * Whether a failed GraphQL query only had parts refused, such as a repository whose organization wants single sign-on.
 * `gh` fails for any error in the answer but still prints it, with nothing in place of what was refused.
 */
export const partlyRefused = ({ code, stdout }: Output) => {
  if (code === 0 || code === "ENOENT") return false
  const errors = errorsIn(stdout)
  return errors.length > 0 && errors.every(isRefusal)
}

/**
 * Tells which aliases of a GraphQL query GitHub left without an answer, such as when it ran out of time, as opposed to
 * those it couldn't find or refused.
 */
export function unansweredAliases({ stdout }: Output): (alias: string) => boolean {
  const errors = errorsIn(stdout)
  const aliases = (refused: boolean) =>
    new Set(errors.filter((error) => isRefusal(error) === refused).map(({ path }) => path?.at(0)))
  const [settled, open] = [aliases(true), aliases(false)]
  // An error without a path can be about any of them.
  return (alias) => open.has(alias) || (open.has(undefined) && !settled.has(alias))
}

// GitHub names the organization, or a repository it can't find, only in the words of some errors.
const NAMED = /`([\w.-]+)`(?= organization| forbids)|Repository with the name '([\w.-]+\/[\w.-]+)'/g
const SIGN_ON = /\bSAML\b|single sign-on|\bSSO\b/i
const NAMES_SHOWN = 3

/** Tells which repositories a partly refused search left out, as far as GitHub says. `dropped` when a pull request came
 * back without a field its row needs. */
export function refusedNotice(output: Output, dropped = false): string | undefined {
  if (!partlyRefused(output)) return undefined
  // A longer path (search, nodes, index, field) is a detail of a pull request that did come back.
  const messages = errorsIn(output.stdout)
    .filter(({ path }) => (path?.length ?? 0) <= 3)
    .map(({ message }) => message ?? "")
  if (!messages.length) return dropped ? "Some pull requests couldn't be read." : undefined
  const names = [...new Set(messages.flatMap((text) => [...text.matchAll(NAMED)].map((match) => match[1] || match[2])))]
  const more = names.length - NAMES_SHOWN
  const listed = names.slice(0, NAMES_SHOWN).join(", ") + (more > 0 ? ` and ${more} more` : "")
  return [
    `Some repositories couldn't be read${listed && `: ${listed}`}.`,
    ...(messages.some((text) => SIGN_ON.test(text)) ? ["Their organization probably requires single sign-on."] : []),
  ].join(" ")
}
