import type { PromptKey } from "../../prompts"

export const PROMPT_NAMES = {
  "changes.explainPrompt": "prompts.name.explain",
  "changes.commitDraftPrompt": "prompts.name.commitDraft",
  "text.polishPrompt": "prompts.name.polish",
  "pr.askPrompt": "prompts.name.askReview",
  "pr.fixPrompt": "prompts.name.fixReview",
  "pr.fixCiPrompt": "prompts.name.fixCi",
  "pr.updateBasePrompt": "prompts.name.updateBase",
  "fix.actionPrompt": "prompts.name.fixAction",
  "fix.stashedPrompt": "prompts.name.fixStashed",
  "fix.reapplyPrompt": "prompts.name.fixReapply",
  "git.maintenancePrompt": "prompts.name.maintenance",
} as const satisfies Record<PromptKey, string>
export const PROMPT_WHERE = {
  "changes.explainPrompt": "prompts.where.explain",
  "changes.commitDraftPrompt": "prompts.where.commitDraft",
  "text.polishPrompt": "prompts.where.polish",
  "pr.askPrompt": "prompts.where.askReview",
  "pr.fixPrompt": "prompts.where.fixReview",
  "pr.fixCiPrompt": "prompts.where.fixCi",
  "pr.updateBasePrompt": "prompts.where.updateBase",
  "fix.actionPrompt": "prompts.where.fixAction",
  "fix.stashedPrompt": "prompts.where.fixStashed",
  "fix.reapplyPrompt": "prompts.where.fixReapply",
  "git.maintenancePrompt": "prompts.where.maintenance",
} as const satisfies Record<PromptKey, string>
