import { expect, test } from "bun:test"
import { summary } from "../../gui/pr-reviewers"
import { unpulled, wrongBranch } from "../../gui/pr-blockers"

test("a requested code owner stays visible ahead of approvals and an uncounted review cannot block", () => {
  const { rows, counts } = summary([
    { login: "guest", state: "changes", uncounted: true },
    {
      login: "team",
      team: true,
      state: "pending",
      codeOwner: true,
      ownedFiles: 2,
      codeOwnerReason: { kind: "commented", by: "reviewer" },
    },
    { login: "maintainer", state: "approved", rerequested: true, codeOwnerFor: ["Storage"] },
    { login: "former", state: "pending", dismissed: { previous: "approved" } },
  ])
  expect(counts).toEqual(["1 code owner", "1 review dismissed", "1 approved", "1 with no write access"])
  expect(rows.find((r) => r.label === "team")).toMatchObject({
    mark: "code-owner",
    status: "Commented by reviewer; approval still needed",
    notes: ["Owns 2 changed files still needing approval"],
  })
  expect(rows.find((r) => r.label === "@maintainer").notes).toEqual(["New review requested", "Code owner for Storage"])
  expect(rows.find((r) => r.label === "@former").notes).toEqual(["Approval dismissed"])
})
test("an open PR flags a folder on another branch and a checkout behind the PR's head", () => {
  const pr = { state: "OPEN", branch: "feat/limits", localBranch: "limits", headSha: "b".repeat(40) }
  const on = (git) => ({ directory: "/repo", head: "a".repeat(40), ...git })
  expect(wrongBranch(pr, on({ branch: "main" }))).toBe("main")
  expect(wrongBranch(pr, on({ branch: "limits" }))).toBe("")
  expect(wrongBranch(pr, on({ branch: "main", head: pr.headSha }))).toBe("")
  expect(wrongBranch({ ...pr, state: "MERGED" }, on({ branch: "main" }))).toBe("")
  expect(unpulled(pr, on({ branch: "feat/limits", upstream: "origin/feat/limits", behind: 2 }))).toEqual({ count: 2 })
  // Local commits that are not on the upstream make the folder ahead, not behind.
  expect(unpulled(pr, on({ branch: "feat/limits", upstream: "origin/feat/limits", ahead: 1, behind: 0 }))).toBe(
    undefined,
  )
  expect(unpulled(pr, on({ branch: "main", upstream: "origin/main", behind: 2 }))).toBe(undefined)
  expect(unpulled(pr, on({ branch: "feat/limits" }))).toBe(undefined)
})
