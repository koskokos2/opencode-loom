const desktopText = {
  "pr.fixCiPrompt": "Fix the {{count}} failing CI checks on my pull request.\n1. Check that this folder is on branch {{branch}}. If it isn't, stop and tell me.\n2. Read the failure logs (for GitHub Actions: `gh run view <run-id> --log-failed`) and find the root cause.\n3. Fix it with the smallest change. Change a test only if the test itself is wrong, and never skip or disable a check to get it passing.\n4. Run the failing checks locally where you can, commit with a one-line message, and push.\nIf a failure looks flaky or unrelated to this PR, tell me instead of changing code.",
  "pr.approveDescription": "This submits an approving review on GitHub as you and notifies the author. If you have a pending review with comments on GitHub, they're submitted with it.",
  "pr.requestChangesDescription": "This submits a review on GitHub as you that blocks the PR until you approve it. If you have a pending review with comments on GitHub, they're submitted with it.",
  "pr.closeDescription": "This closes the pull request on GitHub without merging it. The branch stays, so it can be reopened later.",
  "pr.closeCommentPlaceholder": "Leave a comment explaining why (optional)",
  "git.runningWarning": "A session in this folder is running. Changing files under it can confuse the agent.",
  "changes.revertDescription": "The file goes back to its last staged or committed version. This can't be undone.",
  "prompts.context": "The code, threads or checks the action is about are always attached; an empty prompt uses the default.",
  "prompts.resetDescription": "Your edited version is discarded and the built-in prompt is used from now on.",
  "changelog.updated": "December 15, 2026"
}
