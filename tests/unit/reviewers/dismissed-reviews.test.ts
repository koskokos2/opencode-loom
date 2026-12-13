import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { parseReviewers, type CodeOwnersInput } from "../../support/seams"

type Fixture = { pr: Record<string, any>; codeOwners?: CodeOwnersInput | null }
const fixture = (name: string): Fixture =>
  JSON.parse(readFileSync(new URL(`../../fixtures/reviewers/${name}.json`, import.meta.url), "utf8"))

describe("dismissed reviews", () => {
  test("a dismissed change request remembers what it was", () => {
    const { pr, codeOwners } = fixture("dismissed-approval-brings-team-back")
    pr.dismissals.nodes[0].previousReviewState = "CHANGES_REQUESTED"
    const bob = parseReviewers(pr, codeOwners).find((reviewer) => reviewer.login === "bob")
    expect(bob?.dismissed).toEqual({ at: Date.parse("2026-12-09T16:07:12Z"), previous: "changes" })
  })

  test("a dismissal of a plain comment records no previous state", () => {
    const { pr, codeOwners } = fixture("dismissed-approval-brings-team-back")
    pr.dismissals.nodes[0].previousReviewState = "COMMENTED"
    delete pr.dismissals.nodes[0].createdAt
    const bob = parseReviewers(pr, codeOwners).find((reviewer) => reviewer.login === "bob")
    expect(bob?.dismissed).toEqual({})
  })

  test("a code owner team brought back uses the avatar and link GitHub reported for it", () => {
    const { pr, codeOwners } = fixture("dismissed-approval-brings-team-back")
    const team = pr.dismissals.nodes[0].review.onBehalfOf.nodes[0]
    team.avatarUrl = "https://avatars.example.com/t/1"
    team.url = "https://github.com/orgs/acme/teams/team-a-custom"
    const brought = parseReviewers(pr, codeOwners).find((reviewer) => reviewer.login === "Team A")
    expect(brought).toMatchObject({
      team: true,
      slug: "acme/team-a",
      avatarUrl: "https://avatars.example.com/t/1",
      url: "https://github.com/orgs/acme/teams/team-a-custom",
    })
  })
})
