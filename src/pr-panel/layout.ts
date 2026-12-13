// Polls only while the panel is on screen, focused, and the PR is still open.
export const POLL_MS = 30_000
export const TICK_MS = 60_000
export const WIDE_WIDTH = 720
// At or below this panel width, the review and merge buttons get their own line under the author line.
export const STACKED_ACTIONS_WIDTH = 560
// At or below this panel width, the title keeps to three lines, reviewers shrink to counts and tabs to icons.
export const NARROW_WIDTH = 420
// Above this panel width, the PR number, Refresh and Expand follow the title instead of the panel's right edge, which
// would leave them far from it.
export const TOOLS_INLINE_WIDTH = 1500
// The branch line and the author line share a line only when the whole author line fits beside the branch line with
// the branch name cut to this width. JOIN_GAP is the divider's margin, padding and border between them.
export const JOIN_BRANCH_MIN = 200
export const JOIN_GAP = 25
export const QUIET_MENU_WIDTH = 300
export const REVIEWERS_MENU_WIDTH = 280
