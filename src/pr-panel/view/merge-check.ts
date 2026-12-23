import type { LoomClient } from "../../gui/plugin-context"
import type { Details } from "../types"

export const MERGE_CHANGED = "The pull request or GitHub account changed. Refresh before continuing."

/**
 * Why the pull request can't be merged as it was shown, or nothing. GitHub refuses a merge once the head has moved, but
 * not when the PR has a new base or `gh` switched accounts.
 */
export async function mergeProblem(rpc: LoomClient, shown: Details): Promise<string | undefined> {
  const { pr } = await rpc.githubPullRequestSummary({ repo: shown.repo, number: shown.number })
  if (!pr) return "Could not verify the pull request."
  const same =
    pr.id === shown.id &&
    pr.viewer === shown.viewer &&
    pr.headSha === shown.headSha &&
    pr.branch === shown.branch &&
    pr.base === shown.base &&
    pr.state === shown.state
  return same ? undefined : MERGE_CHANGED
}
