import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { parseReviewers, reviewerMark } from "../src/reviewers.ts"

// Fixtures are anonymised GitHub replies from real pull requests; record more with
// scripts/record-reviewer-fixture.ts.
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/reviewers/${name}.json`, import.meta.url), "utf8")).pr

const MARKS = { approved: "✓", changes: "×", dismissed: "○", pending: "◷", "code-owner": "🔒", commented: "💬" }

// The reviewer row as the panel draws it: each reviewer's mark and name, in order.
const row = (pr) =>
  parseReviewers(pr)
    .map((reviewer) => `${MARKS[reviewerMark(reviewer)] ?? "?"} ${reviewer.login}`)
    .join("  ")

const find = (pr, login) => parseReviewers(pr).find((reviewer) => reviewer.login === login)

describe("shared code owners, PR approved", () => {
  const pr = fixture("shared-owners-approved")

  test("the other owner's open request is an ordinary pending review", () => {
    expect(row(pr)).toBe("✓ bob  ◷ Team B")
    expect(find(pr, "Team B").codeOwner).toBeUndefined()
  })

  test("the approval names the team it counted for", () => {
    expect(find(pr, "bob").codeOwnerFor).toEqual(["Team A"])
  })
})

describe("comment-only review closes team requests", () => {
  const pr = fixture("comment-closes-team-requests")

  test("the approval names the team it counted for", () => {
    expect(find(pr, "bob")).toMatchObject({ state: "approved", codeOwnerFor: ["Team A"] })
  })

  test.failing("lists the commenter, leaves out bots, and locks the teams only the comment counted for", () => {
    expect(row(pr)).toBe("✓ bob  💬 dave  ◷ carol  🔒 Team B  🔒 Team C")
  })
})

describe("approval after a comment covers the teams", () => {
  const pr = fixture("approval-after-comment-covers-teams")

  test("teams the latest approval counted for stay hidden, open code owner teams are locked", () => {
    expect(row(pr)).toBe("✓ bob  ○ carol  ◷ dave  🔒 Team E")
  })

  test("a dismissed reviewer asked again by hand keeps the dismissed mark", () => {
    expect(find(pr, "carol")).toMatchObject({ state: "pending", dismissed: { previous: "approved" } })
    expect(reviewerMark(find(pr, "carol"))).toBe("dismissed")
  })
})

describe("re-requested after approving", () => {
  const pr = fixture("re-request-after-approval")

  test("an approval dismissed by a push shows as dismissed", () => {
    expect(find(pr, "carol")).toMatchObject({ state: "dismissed", dismissed: { previous: "approved" } })
  })

  test.failing("keeps the approval that still counts", () => {
    expect(row(pr)).toBe("✓ bob  ○ carol  ◷ dave")
  })
})

describe("draft with a team requested by hand", () => {
  const pr = fixture("draft-team-requested-by-hand")

  test("a team requested by hand has no lock", () => {
    expect(row(pr)).toBe("◷ Team A")
  })

  test.todo("lists the code owners GitHub will request once the PR is ready, from CODEOWNERS")
})

describe("approval that counted for no team", () => {
  test("shows the approval and nothing else", () => {
    expect(row(fixture("approval-without-team"))).toBe("✓ bob")
  })
})

describe("dismissed team approval", () => {
  test("brings the team back with a lock while the PR needs review", () => {
    const pr = fixture("dismissed-approval-brings-team-back")
    expect(row(pr)).toBe("○ bob  ◷ carol  🔒 Team A")
    expect(find(pr, "Team A")).toMatchObject({ team: true, codeOwner: true, codeOwnerDismissed: true })
  })

  test("brings back only the teams no later approval covers", () => {
    const pr = fixture("dismissed-approval-partly-covered")
    expect(row(pr)).toBe("✓ bob  ○ carol  ◷ dave  ◷ erin  🔒 Team B  🔒 Team C  🔒 Team D")
    expect(find(pr, "Team B").codeOwnerDismissed).toBe(true)
    expect(find(pr, "Team C").codeOwnerDismissed).toBeUndefined()
  })
})

describe("changes requested for teams", () => {
  test("shows the change request and locks the remaining code owner team", () => {
    const pr = fixture("changes-requested-for-teams")
    expect(row(pr)).toBe("× bob  ✓ carol  🔒 Team C")
    expect(find(pr, "bob").codeOwnerFor).toEqual(["Team A", "Team B"])
  })
})

describe("people as code owners", () => {
  test("locks requested people and teams alike, people first", () => {
    expect(row(fixture("people-as-code-owners"))).toBe("✓ bob  🔒 carol  🔒 dave  🔒 Team A  🔒 Team B")
  })
})

describe("rules without a recorded PR", () => {
  const user = (login) => ({ login })
  const team = (name) => ({ name, combinedSlug: `acme/${name.toLowerCase().replace(/\s+/g, "-")}` })
  const behalf = (...names) => ({ nodes: names.map(team) })

  test("never lists the PR's author", () => {
    const pr = {
      author: user("alice"),
      reviewDecision: "REVIEW_REQUIRED",
      latestOpinionatedReviews: { nodes: [{ author: user("alice"), state: "APPROVED" }] },
      reviewRequests: { nodes: [{ asCodeOwner: true, requestedReviewer: user("alice") }] },
    }
    expect(parseReviewers(pr)).toEqual([])
  })

  test("doesn't bring a dismissed team back once the PR is approved", () => {
    const pr = {
      author: user("alice"),
      reviewDecision: "APPROVED",
      latestOpinionatedReviews: { nodes: [{ author: user("carol"), state: "APPROVED" }] },
      dismissals: {
        nodes: [{ previousReviewState: "APPROVED", review: { author: user("bob"), onBehalfOf: behalf("Team A") } }],
      },
    }
    expect(row(pr)).toBe("✓ carol  ○ bob")
  })

  test("doesn't lock a team requested by hand after a comment closes its request", () => {
    const pr = {
      author: user("alice"),
      reviewDecision: "REVIEW_REQUIRED",
      latestReviews: { nodes: [{ author: user("bob"), state: "COMMENTED", onBehalfOf: behalf("Team A") }] },
    }
    expect(row(pr)).not.toContain("🔒 Team A")
  })

  test("a code owner request outranks the dismissed mark", () => {
    expect(reviewerMark({ login: "bob", state: "pending", codeOwner: true, dismissed: {} })).toBe("code-owner")
    expect(reviewerMark({ login: "bob", state: "pending", dismissed: {} })).toBe("dismissed")
  })
})
