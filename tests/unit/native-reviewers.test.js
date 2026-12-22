import { expect, test } from "bun:test"
import { summary } from "../../gui/pr-reviewers"
import { headDistances, unpulled, wrongBranch } from "../../gui/pr-blockers"

test("a requested code owner stays visible ahead of approvals and an uncounted review cannot block", () => {
  const now = 10 * 3600000
  const { rows, urgent, counts } = summary(
    [
      { login: "guest", state: "changes", uncounted: true },
      {
        login: "team",
        team: true,
        state: "pending",
        codeOwner: true,
        ownedFiles: 2,
        codeOwnerReason: { kind: "commented", by: "reviewer" },
      },
      { login: "maintainer", state: "approved", at: now - 7200000, rerequested: true, codeOwnerFor: ["Storage"] },
      { login: "former", state: "pending", dismissed: { previous: "approved", at: now - 60000 } },
    ],
    now,
  )
  expect(counts).toEqual(["1 changes requested", "1 code owner", "1 review dismissed", "1 approved"])
  expect(rows.map((r) => r.label)).toEqual(["@guest", "team", "@maintainer", "@former"])
  expect(urgent.map((r) => r.label)).toEqual(["@guest", "team", "@former", "@maintainer"])
  expect(rows.find((r) => r.label === "team")).toMatchObject({
    mark: "code-owner",
    status: "Commented by reviewer; approval still needed",
    notes: [{ text: "Owns 2 changed files still needing approval" }],
  })
  expect(rows[2]).toMatchObject({
    status: "Approved 2h ago",
    notes: [{ text: "New review requested" }, { text: "Code owner for Storage" }],
  })
  // Asked again after a dismissal: both facts show.
  expect(rows[3]).toMatchObject({
    status: "Review requested",
    notes: [{ text: "Approval dismissed 1m ago", mark: "approved" }],
  })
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
  // A fork's branch has no upstream, so it's measured against the PR's head.
  expect(unpulled(pr, on({ branch: "feat/limits" }), { ahead: 0, behind: 3 })).toEqual({ count: 3 })
  expect(unpulled(pr, on({ branch: "feat/limits" }), { ahead: 2, behind: 0 })).toBe(undefined)
  expect(unpulled(pr, on({ branch: "feat/limits" }), {})).toEqual({ count: 0 })
})
test("a fork's checkout is compared with the PR's head once per pair of commits", async () => {
  const calls = []
  let changes = 0
  const distance = headDistances(
    async (_, input) => (calls.push(input), { ahead: 0, behind: 2 }),
    () => changes++,
  )
  const pr = { state: "OPEN", branch: "topic", headSha: "b".repeat(40) }
  const git = { branch: "topic", head: "a".repeat(40) }
  expect(distance("/repo", git, pr)).toBeUndefined()
  distance("/repo", git, pr)
  await Promise.resolve()
  await Promise.resolve()
  expect(distance("/repo", git, pr)).toEqual({ ahead: 0, behind: 2 })
  expect([calls, changes]).toEqual([[{ directory: "/repo", sha: pr.headSha }], 1])
  for (const other of [{ upstream: "origin/topic" }, { branch: "main" }, { head: pr.headSha }])
    expect(distance("/repo", { ...git, ...other }, pr)).toBeUndefined()
  expect(calls).toHaveLength(1)
})
