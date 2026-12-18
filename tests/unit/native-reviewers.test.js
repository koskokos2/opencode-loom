import { expect, test } from "bun:test"
import { summary, blockers } from "../../gui/pr-reviewers"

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
test("open PRs report distinct blockers and merged PRs drop stale check failures", () => {
  const pr = {
    state: "OPEN",
    review: "CHANGES_REQUESTED",
    checks: "FAILURE",
    checkItems: [{ status: "fail" }],
    mergeable: "CONFLICTING",
    mergeState: "DIRTY",
    behindBy: 1,
    base: "main",
  }
  expect(blockers(pr)).toEqual(["Merge conflicts", "Changes requested", "Checks failed", "1 commit behind main"])
  expect(blockers({ ...pr, state: "MERGED" })).toEqual([])
  expect(blockers({ state: "OPEN", checkItems: [], mergeState: "BLOCKED" })).toEqual(["Merge blocked on GitHub"])
})
