/** The commit-message guidance Draft sends with the changes, unless the user replaced it in settings. */
export const DEFAULT_COMMIT_INSTRUCTIONS = [
  "Write a git commit message for the changes below.",
  "- Match the style of the recent commit subjects, if any are listed.",
  "- Write one subject line in the imperative mood, under 72 characters.",
  "- Add a short body only if the diff shows a reason for the change that the subject can't carry. Don't guess at reasons the diff doesn't show.",
  "- Your reply becomes the commit message as is, so reply with the message alone: no quotes, code fences or commentary, and no Co-authored-by or AI attribution lines.",
].join("\n")

/**
 * Prompts behind the agent actions that settings can replace, keyed by the i18n key holding each default. `vars` lists
 * the {{placeholders}} the action fills in. The context each action attaches (code, threads, check logs) isn't part
 * of the prompt and is always sent.
 */
export const EDITABLE_PROMPTS = [
  { key: "changes.explainPrompt", group: "changes", vars: [] },
  { key: "changes.commitDraftPrompt", group: "changes", vars: [] },
  { key: "text.polishPrompt", group: "changes", vars: [] },
  { key: "pr.askPrompt", group: "pr", vars: [] },
  { key: "pr.fixPrompt", group: "pr", vars: ["branch"] },
  { key: "pr.fixCiPrompt", group: "pr", vars: ["count", "branch"] },
  { key: "pr.updateBasePrompt", group: "pr", vars: ["branch", "base"] },
  { key: "fix.actionPrompt", group: "git", vars: ["action"] },
  { key: "fix.stashedPrompt", group: "git", vars: ["action", "stash"] },
  { key: "fix.reapplyPrompt", group: "git", vars: ["action", "stash"] },
  { key: "git.maintenancePrompt", group: "git", vars: ["repo"] },
] as const

export type PromptKey = (typeof EDITABLE_PROMPTS)[number]["key"]
export type PromptVars = Record<string, string | number>

/** Fills {{name}} placeholders; unknown ones are left as written. */
export const fillPrompt = (template: string, vars: PromptVars = {}) =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match))
