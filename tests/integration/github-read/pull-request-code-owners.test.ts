import { afterEach, describe, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery, resetGh, type GhRule } from "../../support/fake-gh"
import { codeOwnersOf, pullRequestDetails } from "../../support/seams"
import { argValue, codeOwnersReply, detailsPr, detailsReply, Q, uniqueOrg } from "./helpers"

afterEach(() => resetGh())

const codeOwnerCalls = () => ghCalls().filter((call) => graphqlQuery(call)?.includes("codeowners @include"))

describe("codeOwnersOf", () => {
  test("reads CODEOWNERS and whether code owner review is required, and pages through the changed files", async () => {
    const errors = [{ kind: "Unknown owner", line: 2, column: 5 }]
    fakeGh([
      { args: [Q.codeOwners, "after=files-2"], json: codeOwnersReply({ files: ["docs/c.md"], text: "ignored" }) },
      {
        args: [Q.codeOwners, "first=true"],
        json: codeOwnersReply({
          files: ["src/a.ts", "src/b.ts"],
          next: "files-2",
          text: "* @alice\n",
          required: true,
          errors,
        }),
      },
    ])

    expect(await codeOwnersOf("acme", "web", 4)).toEqual({
      text: "* @alice\n",
      required: true,
      errors,
      files: ["src/a.ts", "src/b.ts", "docs/c.md"],
    })
    const calls = codeOwnerCalls()
    expect(calls).toHaveLength(2)
    expect([
      argValue(calls[0].args, "owner"),
      argValue(calls[0].args, "name"),
      argValue(calls[0].args, "number"),
    ]).toEqual(["acme", "web", "4"])
    expect(argValue(calls[0].args, "first")).toBe("true")
    expect(argValue(calls[0].args, "after")).toBeUndefined()
    expect(argValue(calls[1].args, "first")).toBe("false")
    expect(argValue(calls[1].args, "after")).toBe("files-2")
  })

  test("skips the files when the base branch has no CODEOWNERS", async () => {
    fakeGh([
      { args: [Q.codeOwners], json: codeOwnersReply({ files: ["a"], next: "more", text: null, required: false }) },
    ])
    expect(await codeOwnersOf("acme", "web", 4)).toEqual({ text: null, required: false, files: [] })
    expect(codeOwnerCalls()).toHaveLength(1)
  })

  test("drops CODEOWNERS when the files run past ten pages", async () => {
    fakeGh([
      { args: [Q.codeOwners], json: codeOwnersReply({ files: ["a"], next: "more", text: "* @alice", required: true }) },
    ])
    expect(await codeOwnersOf("acme", "web", 4)).toEqual({ text: null, required: true, files: [] })
    expect(codeOwnerCalls()).toHaveLength(10)
  })

  test("gives up on a reply without a file list, on any page", async () => {
    fakeGh([{ args: [Q.codeOwners], stderr: "HTTP 502", code: 1 }])
    expect(await codeOwnersOf("acme", "web", 4)).toBeUndefined()
    fakeGh([
      { args: [Q.codeOwners, "first=true"], json: codeOwnersReply({ files: ["a"], next: "p2", text: "* @alice" }) },
      { args: [Q.codeOwners], json: { data: { repository: { pullRequest: null } } } },
    ])
    expect(await codeOwnersOf("acme", "web", 4)).toBeUndefined()
  })

  test("reads a reply gh failed on when it still lists the files", async () => {
    fakeGh([
      {
        args: [Q.codeOwners],
        stdout: JSON.stringify({
          ...codeOwnersReply({ files: ["a"], text: "* @alice" }),
          errors: [{ type: "NOT_FOUND" }],
        }),
        code: 1,
      },
    ])
    expect(await codeOwnersOf("acme", "web", 4)).toEqual({ text: "* @alice", files: ["a"] })
  })
})

describe("pullRequestDetails reviewers", () => {
  const answer = (
    org: string,
    codeOwners: Partial<GhRule>,
    teams: Partial<GhRule>,
    pr = detailsPr(5, { reviewDecision: "REVIEW_REQUIRED" }),
  ) =>
    fakeGh([
      { args: [Q.behind], code: 1 },
      { args: [Q.codeOwners], ...codeOwners },
      { args: [Q.teams], ...teams },
      { args: [Q.details], json: detailsReply({ ...pr, url: `https://github.com/${org}/web/pull/5` }) },
    ])

  test("lists the code owners still needed, with team names looked up once", async () => {
    const org = uniqueOrg()
    const codeOwners = {
      json: codeOwnersReply({
        files: ["src/app.ts", "docs/guide.md", "README.md"],
        text: `* @${org.toUpperCase()}/core\n/docs/ @dave\nREADME.md @alice\n`,
        required: true,
      }),
    }
    answer(org, codeOwners, { json: { data: { o0: { t0: { name: "Core Team" } } } } })

    const result = await pullRequestDetails(`${org}/web`, 5)

    expect(result.pr!.reviewers).toEqual([
      {
        login: "dave",
        state: "pending",
        codeOwner: true,
        codeOwnerReason: { kind: "needed" },
        ownedFiles: 1,
        url: "https://github.com/dave",
      },
      {
        login: "Core Team",
        state: "pending",
        team: true,
        codeOwner: true,
        slug: `${org}/core`,
        url: `https://github.com/orgs/${org}/teams/core`,
        codeOwnerReason: { kind: "needed" },
        ownedFiles: 1,
      },
    ])
    const teamCalls = ghCalls().filter((call) => graphqlQuery(call)?.includes("organization(login:"))
    expect(teamCalls.map(graphqlQuery)).toEqual([
      `query { o0: organization(login: "${org}") { t0: team(slug: "core") { name } } }`,
    ])

    answer(org, codeOwners, { json: { data: { o0: { t0: { name: "Renamed" } } } } })
    const again = await pullRequestDetails(`${org}/web`, 5)
    expect(again.pr!.reviewers.map((reviewer) => reviewer.login)).toEqual(["dave", "Core Team"])
    expect(ghCalls().some((call) => graphqlQuery(call)?.includes("organization(login:"))).toBe(false)
  })

  test("keeps a team's slug when its name can't be read", async () => {
    const org = uniqueOrg()
    answer(
      org,
      { json: codeOwnersReply({ files: ["src/app.ts"], text: `* @${org}/platform`, required: true }) },
      { stderr: "HTTP 403", code: 1 },
    )
    const result = await pullRequestDetails(`${org}/web`, 5)
    expect(result.pr!.reviewers).toEqual([
      expect.objectContaining({ login: "platform", slug: `${org}/platform`, team: true }),
    ])
  })

  test("falls back to GitHub's review requests without CODEOWNERS", async () => {
    const org = uniqueOrg()
    const pr = detailsPr(5, {
      reviewDecision: "REVIEW_REQUIRED",
      reviewRequests: { nodes: [{ asCodeOwner: true, requestedReviewer: { login: "erin", name: "Erin E" } }] },
    })
    answer(org, { stderr: "HTTP 502", code: 1 }, { code: 1 }, pr)
    const result = await pullRequestDetails(`${org}/web`, 5)
    expect(result.pr!.reviewers).toEqual([{ login: "erin", state: "pending", name: "Erin E", codeOwner: true }])
    expect(ghCalls().some((call) => graphqlQuery(call)?.includes("organization(login:"))).toBe(false)
  })
})
