import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  codeOwnerReviewRequired,
  outstandingOwners,
  ownersOf,
  parseCodeOwners,
  readCodeOwnersPage,
  type CodeOwnersError,
} from "../../support/seams"
import {
  namedBySlug,
  parseReviewers,
  renameTeams,
  reviewerMark,
  reviewerNotes,
  reviewerStatus,
} from "../../support/seams"
import type { CodeOwnersInput } from "../../support/seams"
import type { PrReviewer } from "../../support/seams"

// Fixtures are anonymised GitHub replies from real pull requests, with the base branch's CODEOWNERS lines that match
// the changed files; record more with scripts/record-reviewer-fixture.ts.
type Fixture = { pr: Record<string, any>; codeOwners?: CodeOwnersInput | null }
const fixture = (name: string): Fixture =>
  JSON.parse(readFileSync(new URL(`../../fixtures/reviewers/${name}.json`, import.meta.url), "utf8"))

const MARKS: Record<ReturnType<typeof reviewerMark>, string> = {
  approved: "✓",
  changes: "×",
  commented: "💬",
  dismissed: "○",
  pending: "◷",
  "code-owner": "🔒",
}

// The reviewer row as the panel draws it: each reviewer's mark and name, in order.
const row = (reviewers: PrReviewer[]) =>
  reviewers.map((reviewer) => `${MARKS[reviewerMark(reviewer)]} ${reviewer.login}`).join("  ")
const parse = ({ pr, codeOwners }: Fixture) => parseReviewers(pr, codeOwners)
const withoutCodeOwners = ({ pr }: Fixture) => parseReviewers(pr)
const find = (reviewers: PrReviewer[], login: string) => reviewers.find((reviewer) => reviewer.login === login)!

describe("shared code owners, PR approved", () => {
  const reviewers = parse(fixture("shared-owners-approved"))

  test("the other owner's open request is an ordinary pending review", () => {
    expect(row(reviewers)).toBe("✓ bob  ◷ Team B")
    expect(find(reviewers, "Team B").codeOwner).toBeUndefined()
  })

  test("the approval names the team it counted for", () => {
    expect(find(reviewers, "bob").codeOwnerFor).toEqual(["Team A"])
  })
})

describe("comment-only review closes team requests", () => {
  const data = fixture("comment-closes-team-requests")

  test("lists the commenter, leaves out bots, and locks the teams only the comment counted for", () => {
    const reviewers = parse(data)
    expect(row(reviewers)).toBe("✓ bob  💬 carol  ◷ dave  🔒 Team B  🔒 Team C")
    expect(find(reviewers, "Team B").codeOwnerReason).toEqual({ kind: "commented", by: "carol" })
    expect(find(reviewers, "carol").codeOwnerFor).toEqual(["Team A", "Team B", "Team C"])
  })

  test("without CODEOWNERS, doesn't lock teams a comment closed, since they may have been added by hand", () => {
    expect(row(withoutCodeOwners(data))).toBe("✓ bob  💬 carol  ◷ dave")
  })
})

describe("approval after a comment covers the teams", () => {
  const reviewers = parse(fixture("approval-after-comment-covers-teams"))

  test("teams the latest approval counted for stay hidden, the remaining code owner team is locked", () => {
    expect(row(reviewers)).toBe("✓ bob  ○ carol  ◷ dave  🔒 Team E")
    expect(find(reviewers, "Team E").ownedFiles).toBe(4)
  })

  test("a dismissed reviewer asked again by hand keeps the dismissed mark", () => {
    expect(find(reviewers, "carol")).toMatchObject({ state: "pending", dismissed: { previous: "approved" } })
  })
})

describe("re-requested after approving", () => {
  const reviewers = parse(fixture("re-request-after-approval"))

  test("keeps the approval that still counts and notes the new request", () => {
    expect(row(reviewers)).toBe("✓ bob  ○ carol  ◷ dave")
    expect(find(reviewers, "bob")).toMatchObject({ state: "approved", rerequested: true })
  })

  test("an approval dismissed by a push shows as dismissed", () => {
    expect(find(reviewers, "carol")).toMatchObject({ state: "dismissed", dismissed: { previous: "approved" } })
  })
})

describe("draft with a team requested by hand", () => {
  const data = fixture("draft-team-requested-by-hand")

  test("lists the code owners GitHub will request once the PR is ready; the team added by hand has no lock", () => {
    const reviewers = parse(data)
    expect(row(reviewers)).toBe("◷ Team A  🔒 team-b  🔒 team-c")
    expect(find(reviewers, "team-b")).toMatchObject({
      team: true,
      slug: "acme/team-b",
      codeOwnerReason: { kind: "draft" },
    })
  })

  test("without CODEOWNERS, shows only the request GitHub reports", () => {
    expect(row(withoutCodeOwners(data))).toBe("◷ Team A")
  })
})

describe("approval that counted for no team", () => {
  test("the code owner whose approval is missing explains why the PR still needs review", () => {
    const reviewers = parse(fixture("approval-without-team"))
    expect(row(reviewers)).toBe("✓ bob  🔒 team-a")
    expect(find(reviewers, "team-a").codeOwnerReason).toEqual({ kind: "needed" })
  })
})

describe("dismissed team approval", () => {
  test("brings the team back with a lock while the PR needs review", () => {
    const data = fixture("dismissed-approval-brings-team-back")
    for (const reviewers of [parse(data), withoutCodeOwners(data)]) {
      expect(row(reviewers)).toBe("○ bob  ◷ carol  🔒 Team A")
      expect(find(reviewers, "Team A")).toMatchObject({ team: true, codeOwnerReason: { kind: "dismissed" } })
    }
  })

  test("brings back only the teams no later approval covers", () => {
    const reviewers = parse(fixture("dismissed-approval-partly-covered"))
    expect(row(reviewers)).toBe("✓ bob  ○ carol  ◷ dave  ◷ erin  🔒 Team B  🔒 Team C  🔒 Team D")
    expect(find(reviewers, "Team B").codeOwnerReason).toEqual({ kind: "dismissed" })
    expect(find(reviewers, "Team C").codeOwnerReason).toBeUndefined()
  })
})

describe("changes requested for teams", () => {
  test("the change request blocks for its teams, which aren't listed again", () => {
    const reviewers = parse(fixture("changes-requested-for-teams"))
    expect(row(reviewers)).toBe("× bob  ✓ carol  🔒 Team C")
    expect(find(reviewers, "bob").codeOwnerFor).toEqual(["Team A", "Team B"])
  })
})

describe("people as code owners", () => {
  test("locks requested people and teams alike, people first", () => {
    expect(row(parse(fixture("people-as-code-owners")))).toBe("✓ bob  🔒 carol  🔒 dave  🔒 Team A  🔒 Team B")
  })
})

describe("rules without a recorded PR", () => {
  const user = (login: string, __typename?: string) => ({ login, ...(__typename ? { __typename } : {}) })
  const team = (name: string) => ({ name, combinedSlug: `acme/${name.toLowerCase().replace(/\s+/g, "-")}` })
  const behalf = (...names: string[]) => ({ nodes: names.map(team) })
  const pr = (reviewDecision: string, parts: object) => ({ author: user("alice"), reviewDecision, ...parts })
  const nodes = (...items: object[]) => ({ nodes: items })

  test("never lists the PR's author", () => {
    const data = pr("REVIEW_REQUIRED", {
      latestOpinionatedReviews: nodes({ author: user("alice"), state: "APPROVED" }),
      reviewRequests: nodes({ asCodeOwner: true, requestedReviewer: user("alice") }),
    })
    expect(parseReviewers(data, { text: "* @alice\n", files: ["a.ts"] })).toEqual([])
  })

  test("an approval on a shared line drops the other owner's lock even while another line is still unmet", () => {
    const data = pr("REVIEW_REQUIRED", {
      latestOpinionatedReviews: nodes({ author: user("bob"), state: "APPROVED", onBehalfOf: behalf("Team A") }),
      reviewRequests: nodes(
        { asCodeOwner: true, requestedReviewer: team("Team B") },
        { asCodeOwner: true, requestedReviewer: team("Team C") },
      ),
    })
    const codeOwners = {
      text: "/api/ @acme/team-a @acme/team-b\n/web/ @acme/team-c\n",
      files: ["api/x.ts", "web/y.ts"],
    }
    expect(row(parseReviewers(data, codeOwners))).toBe("✓ bob  ◷ Team B  🔒 Team C")
    expect(row(parseReviewers(data))).toBe("✓ bob  🔒 Team B  🔒 Team C")
  })

  test("doesn't bring a dismissed team back once the PR is approved", () => {
    const data = pr("APPROVED", {
      latestOpinionatedReviews: nodes({ author: user("carol"), state: "APPROVED" }),
      dismissals: nodes({
        previousReviewState: "APPROVED",
        review: { author: user("bob"), onBehalfOf: behalf("Team A") },
      }),
    })
    expect(row(parseReviewers(data, { text: "* @acme/team-a\n", files: ["a.ts"] }))).toBe("✓ carol  ○ bob")
  })

  test("a team requested by hand that owns no changed file never gets a lock", () => {
    const data = pr("REVIEW_REQUIRED", {
      latestReviews: nodes({ author: user("bob", "User"), state: "COMMENTED", onBehalfOf: behalf("Team A") }),
      reviewRequests: nodes({ asCodeOwner: false, requestedReviewer: team("Team A") }),
    })
    expect(row(parseReviewers(data, { text: "/docs/ @acme/team-b\n", files: ["src/a.ts"] }))).toBe("💬 bob  ◷ Team A")
  })

  test("bots' comment-only reviews aren't listed", () => {
    const data = pr("REVIEW_REQUIRED", {
      latestReviews: nodes({ author: user("review-bot", "Bot"), state: "COMMENTED" }),
    })
    expect(parseReviewers(data)).toEqual([])
  })

  test("a person who owns files and only commented gets the lock and keeps the comment on the card", () => {
    const data = pr("REVIEW_REQUIRED", {
      latestReviews: nodes({ author: user("bob", "User"), state: "COMMENTED" }),
    })
    const [bob] = parseReviewers(data, { text: "* @bob\n", files: ["a.ts"] })
    expect(bob).toMatchObject({ state: "commented", codeOwner: true })
    expect(reviewerMark(bob)).toBe("code-owner")
  })

  test("a code owner request outranks the dismissed mark", () => {
    expect(reviewerMark({ login: "bob", state: "pending", codeOwner: true, dismissed: {} })).toBe("code-owner")
    expect(reviewerMark({ login: "bob", state: "pending", dismissed: {} })).toBe("dismissed")
  })
})

describe("CODEOWNERS matching", () => {
  const owner = (text: string, path: string) =>
    ownersOf(parseCodeOwners(text), path)
      .map((o) => (o.kind === "user" ? o.login : o.kind === "team" ? o.slug : "email"))
      .join(" ")

  test("the last matching line wins", () => {
    const text = "* @root\n/src/ @acme/core\n/src/ui/ @acme/web\n"
    expect(owner(text, "README.md")).toBe("root")
    expect(owner(text, "src/a.ts")).toBe("acme/core")
    expect(owner(text, "src/ui/b.tsx")).toBe("acme/web")
  })

  test("a pattern without a slash matches at any depth; a leading or inner slash anchors it", () => {
    expect(owner("*.tf @infra\n", "deep/nested/main.tf")).toBe("infra")
    expect(owner("apps/ @apps\n", "web/apps/x.ts")).toBe("apps")
    expect(owner("apps/ @apps\n", "web/apps")).toBe("")
    expect(owner("apps @apps\n", "web/apps/x.ts")).toBe("apps")
    expect(owner("/apps @apps\n", "web/apps/x.ts")).toBe("")
  })

  test("a folder pattern covers everything under it, but `folder/*` only its direct files", () => {
    expect(owner("/docs @docs\n", "docs/guide/a.md")).toBe("docs")
    expect(owner("/docs/* @docs\n", "docs/a.md")).toBe("docs")
    expect(owner("/docs/* @docs\n", "docs/guide/a.md")).toBe("")
    expect(owner("/docs/** @docs\n", "docs/guide/a.md")).toBe("docs")
    expect(owner("**/logs @ops\n", "a/b/logs/x.log")).toBe("ops")
  })

  test("a line without owners leaves its files unowned, and comments and unsupported lines are ignored", () => {
    const text = "# owners\n* @root # everyone\n/vendor/\n!keep.ts @x\n[ab].ts @y\n"
    expect(owner(text, "vendor/lib.js")).toBe("")
    expect(owner(text, "keep.ts")).toBe("root")
    expect(owner(text, "a.ts")).toBe("root")
  })

  test("an approval from any owner on a line satisfies it; email-only lines are skipped", () => {
    const text = "/a/ @acme/one @acme/two\n/b/ @carol\n/c/ ops@example.com\n"
    const outstanding = outstandingOwners(text, ["a/1", "b/1", "c/1"], {
      logins: new Set(),
      teams: new Set(["acme/two"]),
    })
    expect([...outstanding.keys()]).toEqual(["user:carol"])
  })
})

// Each test pins one behaviour we chose for the reviewer list, so a change to it is deliberate.
describe("decided behaviour", () => {
  const user = (login: string, __typename = "User") => ({ login, __typename })
  const team = (name: string) => ({ name, combinedSlug: `acme/${name.toLowerCase().replace(/\s+/g, "-")}` })
  const behalf = (...names: string[]) => ({ nodes: names.map(team) })
  const nodes = (...items: object[]) => ({ nodes: items })
  const pr = (reviewDecision: string | null, parts: object = {}) => ({
    author: user("alice"),
    reviewDecision,
    ...parts,
  })
  const approved = (login: string, ...teams: string[]) => ({
    author: user(login),
    state: "APPROVED",
    onBehalfOf: behalf(...teams),
  })
  const changes = (login: string, ...teams: string[]) => ({
    author: user(login),
    state: "CHANGES_REQUESTED",
    onBehalfOf: behalf(...teams),
  })
  const commented = (login: string, ...teams: string[]) => ({
    author: user(login),
    state: "COMMENTED",
    onBehalfOf: behalf(...teams),
  })
  const ownerTeam = (name: string) => ({ asCodeOwner: true, requestedReviewer: team(name) })
  const handTeam = (name: string) => ({ asCodeOwner: false, requestedReviewer: team(name) })
  const handPerson = (login: string) => ({ asCodeOwner: false, requestedReviewer: user(login) })
  const ownerPerson = (login: string) => ({ asCodeOwner: true, requestedReviewer: user(login) })
  const co = (text: string, files = ["api/a.ts"]) => ({ text, files })

  describe("when locks appear", () => {
    test("no locks once the PR is approved, with or without CODEOWNERS", () => {
      const data = pr("APPROVED", { reviewRequests: nodes(ownerTeam("Team A"), ownerPerson("bob")) })
      expect(row(parseReviewers(data, co("* @acme/team-a @bob\n")))).toBe("◷ bob  ◷ Team A")
      expect(row(parseReviewers(data))).toBe("◷ bob  ◷ Team A")
    })

    test("no locks when the repo doesn't require reviews at all", () => {
      const data = pr(null, { reviewRequests: nodes(ownerTeam("Team A")) })
      expect(row(parseReviewers(data, co("* @acme/team-a\n")))).toBe("◷ Team A")
      expect(row(parseReviewers(data))).toBe("◷ Team A")
    })

    test("changes requested on the PR still locks owners whose lines have no approval", () => {
      const data = pr("CHANGES_REQUESTED", {
        latestOpinionatedReviews: nodes(changes("bob")),
        reviewRequests: nodes(ownerTeam("Team A")),
      })
      expect(row(parseReviewers(data, co("* @acme/team-a\n")))).toBe("× bob  🔒 Team A")
    })

    test("a team added by hand gets a lock when it owns files on a line with no approval", () => {
      const data = pr("REVIEW_REQUIRED", { reviewRequests: nodes(handTeam("Team A")) })
      expect(row(parseReviewers(data, co("/api/ @acme/team-a\n")))).toBe("🔒 Team A")
      expect(row(parseReviewers(data))).toBe("◷ Team A")
    })

    test("a code owner request loses its lock when a person on the same line approves", () => {
      const data = pr("REVIEW_REQUIRED", {
        latestOpinionatedReviews: nodes(approved("bob")),
        reviewRequests: nodes(ownerTeam("Team A")),
      })
      expect(row(parseReviewers(data, co("/api/ @acme/team-a @bob\n/web/ @carol\n", ["api/a.ts", "web/b.ts"])))).toBe(
        "✓ bob  🔒 carol  ◷ Team A",
      )
    })

    test("someone who requested changes keeps the ×, even on a line they own", () => {
      const data = pr("CHANGES_REQUESTED", { latestOpinionatedReviews: nodes(changes("bob")) })
      const [bob] = parseReviewers(data, co("* @bob\n"))
      expect(reviewerMark(bob)).toBe("changes")
      expect(bob.codeOwner).toBeUndefined()
    })

    test("the PR author is never listed, even when CODEOWNERS names them", () => {
      expect(row(parseReviewers(pr("REVIEW_REQUIRED"), co("* @Alice @bob\n")))).toBe("🔒 bob")
    })

    test("a person owner GitHub isn't requesting keeps the spelling from CODEOWNERS", () => {
      const [owner] = parseReviewers(pr("REVIEW_REQUIRED"), co("* @CarolSmith\n"))
      expect(owner).toMatchObject({ login: "CarolSmith", url: "https://github.com/CarolSmith", codeOwner: true })
    })

    test("a person owner whose approval was dismissed gets the lock, and the card says why", () => {
      const data = pr("REVIEW_REQUIRED", {
        dismissals: nodes({ previousReviewState: "APPROVED", review: { author: user("bob") } }),
      })
      const [bob] = parseReviewers(data, co("* @bob\n"))
      expect(bob).toMatchObject({ state: "dismissed", codeOwner: true })
      expect(reviewerMark(bob)).toBe("code-owner")
      expect(reviewerNotes(bob).map((line) => line.key)).toContain("pr.reviewer.codeOwnerNeeded")
    })
  })

  describe("why an owner GitHub isn't requesting is listed", () => {
    const text = "* @acme/team-a\n"

    test("a comment closed the team's request: names who commented", () => {
      const data = pr("REVIEW_REQUIRED", { latestReviews: nodes(commented("bob", "Team A")) })
      expect(find(parseReviewers(data, co(text)), "Team A").codeOwnerReason).toEqual({ kind: "commented", by: "bob" })
    })

    test("a comment outranks a dismissal as the reason", () => {
      const data = pr("REVIEW_REQUIRED", {
        latestReviews: nodes(commented("bob", "Team A")),
        dismissals: nodes({
          previousReviewState: "APPROVED",
          review: { author: user("carol"), onBehalfOf: behalf("Team A") },
        }),
      })
      expect(find(parseReviewers(data, co(text)), "Team A").codeOwnerReason?.kind).toBe("commented")
    })

    test("a draft: GitHub requests code owners once it's ready", () => {
      const data = pr("REVIEW_REQUIRED", { isDraft: true })
      expect(find(parseReviewers(data, co(text)), "team-a").codeOwnerReason).toEqual({ kind: "draft" })
    })

    test("otherwise: a code owner review is needed", () => {
      expect(find(parseReviewers(pr("REVIEW_REQUIRED"), co(text)), "team-a").codeOwnerReason).toEqual({
        kind: "needed",
      })
    })

    test("a team requested by GitHub has no reason; its request explains it", () => {
      const data = pr("REVIEW_REQUIRED", { reviewRequests: nodes(ownerTeam("Team A")) })
      expect(find(parseReviewers(data, co(text)), "Team A").codeOwnerReason).toBeUndefined()
    })
  })

  describe("without CODEOWNERS", () => {
    test("a team comes back after its approval is dismissed, unless a later approval covers it", () => {
      const dismissal = {
        previousReviewState: "APPROVED",
        review: { author: user("bob"), onBehalfOf: behalf("Team A") },
      }
      expect(row(parseReviewers(pr("REVIEW_REQUIRED", { dismissals: nodes(dismissal) })))).toBe("○ bob  🔒 Team A")
      const covered = pr("REVIEW_REQUIRED", {
        dismissals: nodes(dismissal),
        latestOpinionatedReviews: nodes(approved("carol", "Team A")),
      })
      expect(row(parseReviewers(covered))).toBe("✓ carol  ○ bob")
    })

    test("only GitHub's code owner requests get locks", () => {
      const data = pr("REVIEW_REQUIRED", { reviewRequests: nodes(ownerTeam("Team A"), handTeam("Team B")) })
      expect(row(parseReviewers(data))).toBe("🔒 Team A  ◷ Team B")
    })
  })

  describe("reviews that still count", () => {
    test("asking again keeps ✓ or × and notes the new request", () => {
      const data = pr("REVIEW_REQUIRED", {
        latestOpinionatedReviews: nodes(approved("bob"), changes("carol")),
        reviewRequests: nodes(handPerson("bob"), handPerson("carol")),
      })
      const reviewers = parseReviewers(data)
      expect(row(reviewers)).toBe("× carol  ✓ bob")
      expect(reviewers.every((reviewer) => reviewer.rerequested)).toBe(true)
    })

    test("a later comment doesn't hide an approval", () => {
      const data = pr("REVIEW_REQUIRED", {
        latestOpinionatedReviews: nodes(approved("bob")),
        latestReviews: nodes(commented("bob")),
      })
      expect(row(parseReviewers(data))).toBe("✓ bob")
    })
  })

  test("order: people before teams; then changes, approved, commented, dismissed, pending; then by name", () => {
    const data = pr("REVIEW_REQUIRED", {
      latestOpinionatedReviews: nodes(approved("erin"), changes("frank")),
      latestReviews: nodes(commented("dave")),
      dismissals: nodes({ previousReviewState: "APPROVED", review: { author: user("carol") } }),
      reviewRequests: nodes(handTeam("Team B"), handPerson("bob"), handTeam("Team A")),
    })
    expect(row(parseReviewers(data))).toBe("× frank  ✓ erin  💬 dave  ○ carol  ◷ bob  ◷ Team A  ◷ Team B")
  })
})

describe("hover card wording", () => {
  const keys = (reviewer: PrReviewer) => [
    reviewerStatus(reviewer).key,
    ...reviewerNotes(reviewer).map((line) => line.key),
  ]

  test("each reason for a code owner gets its own status line", () => {
    const owner = (codeOwnerReason: PrReviewer["codeOwnerReason"]): PrReviewer => ({
      login: "Team A",
      team: true,
      state: "pending",
      codeOwner: true,
      codeOwnerReason,
    })
    expect(reviewerStatus(owner({ kind: "commented", by: "bob" }))).toEqual({
      key: "pr.reviewer.codeOwnerCommented",
      vars: { login: "bob" },
    })
    expect(reviewerStatus(owner({ kind: "dismissed" })).key).toBe("pr.reviewer.codeOwnerAgain")
    expect(reviewerStatus(owner({ kind: "draft" })).key).toBe("pr.reviewer.codeOwnerDraft")
    expect(reviewerStatus(owner({ kind: "needed" })).key).toBe("pr.reviewer.codeOwnerNeeded")
    expect(reviewerStatus(owner(undefined)).key).toBe("pr.reviewer.teamCodeOwner")
    expect(reviewerStatus({ login: "bob", state: "pending", codeOwner: true }).key).toBe("pr.reviewer.codeOwner")
  })

  test("plain states say what happened, with when", () => {
    expect(reviewerStatus({ login: "bob", state: "approved", at: 5 })).toEqual({ key: "pr.reviewer.approved", at: 5 })
    expect(reviewerStatus({ login: "bob", state: "commented", at: 7 })).toEqual({ key: "pr.reviewer.commented", at: 7 })
    expect(reviewerStatus({ login: "Team A", team: true, state: "pending" }).key).toBe("pr.reviewer.teamPending")
  })

  test("notes: a new request, a code owner review still needed, and the owned file count", () => {
    expect(keys({ login: "bob", state: "approved", rerequested: true })).toEqual([
      "pr.reviewer.approved",
      "pr.reviewer.rerequested",
    ])
    expect(keys({ login: "bob", state: "commented", codeOwner: true })).toEqual([
      "pr.reviewer.commented",
      "pr.reviewer.codeOwnerNeeded",
    ])
    expect(reviewerNotes({ login: "Team A", team: true, state: "pending", codeOwner: true, ownedFiles: 3 })).toEqual([
      { key: "pr.reviewer.ownedFiles", count: 3 },
    ])
  })

  test("every key the card uses exists in the plugin's English strings", () => {
    const source = readFileSync(new URL("../../../src/gui.tsx", import.meta.url), "utf8")
    const used = [
      "approved",
      "changes",
      "commented",
      "dismissed",
      "pending",
      "teamPending",
      "rerequested",
      "codeOwner",
      "teamCodeOwner",
      "codeOwnerAgain",
      "codeOwnerCommented",
      "codeOwnerDraft",
      "codeOwnerNeeded",
      "ownedFiles.one",
      "ownedFiles.other",
      "uncountedApproval",
      "uncountedChanges",
    ]
    for (const key of used) expect(source).toContain(`"pr.reviewer.${key}":`)
  })
})

describe("team names", () => {
  test("a team listed by slug takes its display name when known, and the list is sorted again", () => {
    const reviewers: PrReviewer[] = [
      { login: "bob", state: "pending" },
      { login: "zeta", team: true, slug: "acme/zeta", state: "pending", codeOwner: true },
      { login: "Payments", team: true, slug: "acme/payments", state: "pending" },
    ]
    expect(namedBySlug(reviewers[1])).toBe(true)
    expect(namedBySlug(reviewers[2])).toBe(false)
    const renamed = renameTeams(reviewers, new Map([["acme/zeta", "Alpha Team"]]))
    expect(renamed.map((reviewer) => reviewer.login)).toEqual(["bob", "Alpha Team", "Payments"])
  })
})

describe("reading GitHub's CODEOWNERS reply", () => {
  const reply = (
    target: object | null,
    files = ["a.ts"],
    pageInfo: { hasNextPage: boolean; endCursor?: string } = { hasNextPage: false },
  ) =>
    JSON.stringify({
      data: {
        repository: {
          pullRequest: { files: { pageInfo, nodes: files.map((path) => ({ path })) }, baseRef: { target } },
        },
      },
      errors: [{ type: "NOT_FOUND", message: "Could not resolve file for path '.github/CODEOWNERS'." }],
    })
  const blob = (text: string, isTruncated = false) => ({ object: { text, isTruncated } })

  test("uses .github/ first, then the root, then docs/, and reads the reply despite not-found errors", () => {
    expect(readCodeOwnersPage(reply({ github: blob("g"), root: blob("r"), docs: blob("d") }))!.text).toBe("g")
    expect(readCodeOwnersPage(reply({ github: null, root: blob("r"), docs: blob("d") }))!.text).toBe("r")
    expect(readCodeOwnersPage(reply({ github: null, root: null, docs: blob("d") }))!.text).toBe("d")
  })

  test("no file, or a truncated one, means CODEOWNERS can't be used", () => {
    expect(readCodeOwnersPage(reply({ github: null, root: null, docs: null }))!.text).toBeNull()
    expect(readCodeOwnersPage(reply({ root: blob("r", true) }))!.text).toBeNull()
    expect(readCodeOwnersPage(reply(null))!.text).toBeNull()
  })

  test("returns the page's files and where the next page starts", () => {
    const page = readCodeOwnersPage(
      reply({ root: blob("r") }, ["a.ts", "b.ts"], { hasNextPage: true, endCursor: "Mg" }),
    )
    expect(page).toEqual({ text: "r", files: ["a.ts", "b.ts"], next: "Mg" })
  })

  test("a reply without a file list, or not JSON, is unusable", () => {
    expect(readCodeOwnersPage("gh: not logged in")).toBeUndefined()
    expect(readCodeOwnersPage(JSON.stringify({ data: { repository: { pullRequest: null } } }))).toBeUndefined()
  })
})

describe("who counts, and whether code owners are required", () => {
  const user = (login: string) => ({ login, __typename: "User" })
  const team = (name: string) => ({ name, combinedSlug: `acme/${name.toLowerCase().replace(/\s+/g, "-")}` })
  const behalf = (...names: string[]) => ({ nodes: names.map(team) })
  const nodes = (...items: object[]) => ({ nodes: items })
  const pr = (reviewDecision: string | null, parts: object = {}) => ({
    author: user("alice"),
    reviewDecision,
    ...parts,
  })
  const review = (login: string, state: string, push: boolean, ...teams: string[]) => ({
    author: user(login),
    state,
    authorCanPushToRepository: push,
    onBehalfOf: behalf(...teams),
  })

  describe("reviews from people who can't push", () => {
    test("an approval doesn't satisfy a line or cover a team, and stays listed, marked as not counting", () => {
      const data = pr("REVIEW_REQUIRED", {
        latestOpinionatedReviews: nodes(review("bob", "APPROVED", false, "Team A")),
        reviewRequests: nodes({ asCodeOwner: true, requestedReviewer: team("Team B") }),
      })
      const reviewers = parseReviewers(data, { text: "* @acme/team-a @acme/team-b\n", files: ["a.ts"] })
      expect(row(reviewers)).toBe("✓ bob  🔒 Team A  🔒 Team B")
      expect(find(reviewers, "bob").uncounted).toBe(true)
      expect(reviewerNotes(find(reviewers, "bob"))).toEqual([{ key: "pr.reviewer.uncountedApproval" }])
    })

    test("without CODEOWNERS, an approval that doesn't count doesn't cover a dismissed team", () => {
      const data = pr("REVIEW_REQUIRED", {
        latestOpinionatedReviews: nodes(review("carol", "APPROVED", false, "Team A")),
        dismissals: nodes({
          previousReviewState: "APPROVED",
          review: { author: user("bob"), onBehalfOf: behalf("Team A") },
        }),
      })
      expect(row(parseReviewers(data))).toBe("✓ carol  ○ bob  🔒 Team A")
    })

    test("a change request that doesn't count doesn't stand in for its teams", () => {
      const data = pr("CHANGES_REQUESTED", {
        latestOpinionatedReviews: nodes(review("bob", "CHANGES_REQUESTED", false, "Team A")),
      })
      const reviewers = parseReviewers(data, { text: "* @acme/team-a\n", files: ["a.ts"] })
      expect(row(reviewers)).toBe("× bob  🔒 Team A")
      expect(reviewerNotes(find(reviewers, "bob"))).toEqual([{ key: "pr.reviewer.uncountedChanges" }])
    })

    test("reviews count unless GitHub says the author can't push", () => {
      const data = pr("REVIEW_REQUIRED", {
        latestOpinionatedReviews: nodes({ author: user("bob"), state: "APPROVED" }),
      })
      expect(parseReviewers(data, { text: "* @bob\n", files: ["a.ts"] })[0].uncounted).toBeUndefined()
      expect(row(parseReviewers(data, { text: "* @bob\n", files: ["a.ts"] }))).toBe("✓ bob")
    })
  })

  describe("when code owner review isn't required", () => {
    const data = pr("REVIEW_REQUIRED", {
      latestReviews: nodes({ author: user("bob"), state: "COMMENTED", onBehalfOf: behalf("Team B") }),
      reviewRequests: nodes({ asCodeOwner: true, requestedReviewer: team("Team A") }),
    })
    const text = "* @acme/team-a @acme/team-b\n"

    test("nobody gets a lock and no owners are added, even with CODEOWNERS", () => {
      expect(row(parseReviewers(data, { text, files: ["a.ts"], required: false }))).toBe("💬 bob  ◷ Team A")
      expect(row(parseReviewers(data, { text: null, files: [], required: false }))).toBe("💬 bob  ◷ Team A")
    })

    test("required or unknown: locks as usual, with or without CODEOWNERS text", () => {
      expect(row(parseReviewers(data, { text, files: ["a.ts"], required: true }))).toBe("💬 bob  🔒 Team A  🔒 Team B")
      expect(row(parseReviewers(data, { text, files: ["a.ts"] }))).toBe("💬 bob  🔒 Team A  🔒 Team B")
      expect(row(parseReviewers(data, { text: null, files: [], required: true }))).toBe("💬 bob  🔒 Team A")
    })
  })

  describe("reading the branch's rules", () => {
    const rule = (requireCodeOwnerReview: boolean, enforcement = "ACTIVE") => ({
      type: "PULL_REQUEST",
      parameters: { requireCodeOwnerReview },
      repositoryRuleset: { enforcement },
    })

    test("an enforced ruleset that requires code owners decides it", () => {
      expect(codeOwnerReviewRequired({ rules: nodes(rule(false), rule(true)) })).toBe(true)
    })

    test("rulesets in evaluate mode are ignored", () => {
      expect(codeOwnerReviewRequired({ rules: nodes(rule(true, "EVALUATE")) })).toBeUndefined()
      expect(
        codeOwnerReviewRequired({
          rules: nodes(rule(true, "EVALUATE")),
          refUpdateRule: { requiresCodeOwnerReviews: false },
        }),
      ).toBe(false)
    })

    test("otherwise the branch rule GitHub shows non-admins decides; with neither, it's unknown", () => {
      expect(
        codeOwnerReviewRequired({ rules: nodes(rule(false)), refUpdateRule: { requiresCodeOwnerReviews: true } }),
      ).toBe(true)
      expect(
        codeOwnerReviewRequired({ rules: nodes(rule(false)), refUpdateRule: { requiresCodeOwnerReviews: false } }),
      ).toBe(false)
      expect(codeOwnerReviewRequired({ rules: nodes(rule(false)), refUpdateRule: null })).toBeUndefined()
      expect(codeOwnerReviewRequired(null)).toBeUndefined()
    })
  })

  describe("owners GitHub ignores in CODEOWNERS", () => {
    const text = "/api/ @acme/core @ghost @bob\n/web/ @acme/web\n"
    const owners = (errors: CodeOwnersError[]) =>
      ownersOf(parseCodeOwners(text, errors), "api/a.ts").map((o) =>
        o.kind === "user" ? o.login : o.kind === "team" ? o.slug : undefined,
      )

    test("an unknown owner, missing or without write access, is dropped from its line by column", () => {
      expect(owners([{ kind: "Unknown owner", line: 1, column: 18 }])).toEqual(["acme/core", "bob"])
    })

    test("a line with any other error is skipped", () => {
      expect(owners([{ kind: "Invalid pattern", line: 1, column: 1 }])).toEqual([])
      expect(
        ownersOf(parseCodeOwners(text, [{ kind: "Invalid pattern", line: 1, column: 1 }]), "web/b.ts"),
      ).toHaveLength(1)
    })

    test("an owner GitHub ignores isn't listed, and doesn't satisfy the line", () => {
      const data = pr("REVIEW_REQUIRED")
      const errors = [{ kind: "Unknown owner", line: 1, column: 18 }]
      expect(row(parseReviewers(data, { text, files: ["api/a.ts"], errors }))).toBe("🔒 bob  🔒 core")
    })

    test("GitHub's errors are kept only when the PR targets the default branch, which they describe", () => {
      const reply = (baseRefName: string) =>
        JSON.stringify({
          data: {
            repository: {
              defaultBranchRef: { name: "main" },
              codeowners: { errors: [{ kind: "Unknown owner", line: 1, column: 18 }] },
              pullRequest: {
                baseRefName,
                files: { pageInfo: { hasNextPage: false }, nodes: [{ path: "api/a.ts" }] },
                baseRef: { refUpdateRule: { requiresCodeOwnerReviews: true }, target: { root: { object: { text } } } },
              },
            },
          },
        })
      expect(readCodeOwnersPage(reply("main"))).toMatchObject({ required: true, errors: [{ line: 1, column: 18 }] })
      expect(readCodeOwnersPage(reply("release"))!.errors).toBeUndefined()
    })
  })
})
