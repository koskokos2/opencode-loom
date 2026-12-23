import { type checksWait, continueSnooze } from "../../pr-queue"
import type { Notice } from "./inbox"

export type Rule = { key: string; version: string; until: number }
type Item = Pick<Notice, "key" | "version" | "checks">

/** The rule as it goes on, or undefined once it has ended. One whose item isn't listed waits for it. */
export function lasting(
  rule: Rule,
  item: Item | undefined,
  now: number,
  wait: ReturnType<typeof checksWait>,
): Rule | undefined {
  if (rule.until > 0) return rule.until > now ? rule : undefined
  if (!item) return rule
  if (rule.until === -1) {
    return wait.over(rule.key, rule.version, item.version, item.checks, now) ? undefined : rule
  }
  if (rule.version === item.version) return rule
  const version = rule.key.startsWith("pr:") ? continueSnooze(rule.version, item.version) : undefined
  if (version === undefined) return undefined
  return version === rule.version ? rule : { ...rule, version }
}

/** The rules with this item snoozed, or undefined when an update that arrived while its menu was open has already ended
 * the snooze. `item` is what the person chose from and `live` how it is now. */
export function withSnooze(
  rules: Rule[],
  item: Item,
  live: Item | undefined,
  until: number,
  now: number,
  wait: ReturnType<typeof checksWait>,
) {
  const rule = { key: item.key, version: item.version, until }
  return lasting(rule, live, now, wait) ? [...rules.filter((old) => old.key !== item.key), rule] : undefined
}
