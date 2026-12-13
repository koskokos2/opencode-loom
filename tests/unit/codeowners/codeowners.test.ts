import { describe, expect, test } from "bun:test"
import {
  codeOwnerReviewRequired,
  outstandingOwners,
  ownerKey,
  ownersOf,
  parseCodeOwners,
  readCodeOwnersPage,
  type CodeOwner,
} from "../../support/seams"

const keys = (owners: CodeOwner[]) => owners.map(ownerKey).join(" ")
const ownersFor = (text: string, path: string) => keys(ownersOf(parseCodeOwners(text), path))

describe("CODEOWNERS patterns", () => {
  test("`**` inside a pattern crosses folders and `?` matches one character", () => {
    expect(ownersFor("/src/**.test.ts @qa\n", "src/a/b/c.test.ts")).toBe("user:qa")
    expect(ownersFor("/src/**.test.ts @qa\n", "lib/c.test.ts")).toBe("")
    expect(ownersFor("v?.json @ops\n", "config/v1.json")).toBe("user:ops")
    expect(ownersFor("v?.json @ops\n", "config/v10.json")).toBe("")
  })

  test("a lone slash or star owns everything", () => {
    expect(ownersFor("/ @root\n", "any/file.ts")).toBe("user:root")
    expect(ownersFor("* @root\n", "any/file.ts")).toBe("user:root")
  })

  test("special characters in a pattern match literally, and an escaped `#` is part of it", () => {
    expect(ownersFor("/a+b(c).md @docs\n", "a+b(c).md")).toBe("user:docs")
    expect(ownersFor("/a+b(c).md @docs\n", "aab(c).md")).toBe("")
    expect(ownersFor("\\#notes.md @docs\n", "#notes.md")).toBe("user:docs")
  })

  test("reads CRLF files and lowercases owners while keeping the written login", () => {
    const rules = parseCodeOwners("* @Alice @Acme/Web ops@example.com\r\n")
    expect(ownersOf(rules, "x")).toEqual([
      { kind: "user", login: "alice", name: "Alice" },
      { kind: "team", slug: "acme/web" },
      { kind: "email" },
    ])
  })

  test("a line with an owner that is neither a handle nor an email is skipped", () => {
    expect(ownersFor("* @root\n/src/ nobody\n", "src/a.ts")).toBe("user:root")
  })
})

describe("CODEOWNERS errors reported by GitHub", () => {
  test("drops an unknown owner from its line and skips lines with other errors", () => {
    const text = "* @root\n/src/ @gone @acme/core\n/docs/ @writers\n"
    const rules = parseCodeOwners(text, [
      { kind: "Unknown owner", line: 2, column: 7 },
      { kind: "Invalid pattern", line: 3, column: 1 },
    ])
    expect(keys(ownersOf(rules, "src/a.ts"))).toBe("team:acme/core")
    expect(keys(ownersOf(rules, "docs/a.md"))).toBe("user:root")
  })

  test("outstanding owners ignore an unknown owner", () => {
    const outstanding = outstandingOwners(
      "/src/ @gone @carol\n",
      ["src/a.ts", "src/b.ts", "README.md"],
      { logins: new Set(), teams: new Set() },
      [{ kind: "Unknown owner", line: 1, column: 7 }],
    )
    expect([...outstanding.entries()]).toEqual([
      ["user:carol", { owner: { kind: "user", login: "carol", name: "carol" }, files: ["src/a.ts", "src/b.ts"] }],
    ])
  })
})

describe("codeOwnerReviewRequired", () => {
  const ruleset = (enforcement: string | undefined, requireCodeOwnerReview = true) => ({
    type: "PULL_REQUEST",
    parameters: { requireCodeOwnerReview },
    ...(enforcement ? { repositoryRuleset: { enforcement } } : {}),
  })

  test("an active ruleset requiring code owners makes review required", () => {
    expect(codeOwnerReviewRequired({ rules: { nodes: [ruleset("ACTIVE")] } })).toBe(true)
    expect(codeOwnerReviewRequired({ rules: { nodes: [ruleset(undefined)] } })).toBe(true)
  })

  test("rulesets in evaluate mode or without the requirement fall back to the visible branch rule", () => {
    const rules = { nodes: [ruleset("EVALUATE"), ruleset("ACTIVE", false), null] }
    expect(codeOwnerReviewRequired({ rules, refUpdateRule: { requiresCodeOwnerReviews: false } })).toBe(false)
    expect(codeOwnerReviewRequired({ rules, refUpdateRule: { requiresCodeOwnerReviews: true } })).toBe(true)
    expect(codeOwnerReviewRequired({ rules })).toBeUndefined()
  })

  test("is unknown without a base branch", () => {
    expect(codeOwnerReviewRequired(null)).toBeUndefined()
    expect(codeOwnerReviewRequired(undefined)).toBeUndefined()
  })
})

describe("readCodeOwnersPage", () => {
  const reply = (repository: Record<string, unknown>) => JSON.stringify({ data: { repository } })
  const pullRequest = (extra: Record<string, unknown> = {}) => ({
    baseRefName: "main",
    files: {
      nodes: [{ path: "src/a.ts" }, { path: 3 }, null, { path: "README.md" }],
      pageInfo: { hasNextPage: false },
    },
    ...extra,
  })

  test("reads the first CODEOWNERS location that has the file", () => {
    const page = readCodeOwnersPage(
      reply({
        pullRequest: pullRequest({
          baseRef: {
            target: { github: null, root: { object: { text: "* @root\n", isTruncated: false } }, docs: null },
          },
        }),
      }),
    )
    expect(page).toEqual({ text: "* @root\n", files: ["src/a.ts", "README.md"] })
  })

  test("a truncated or missing file reads as none", () => {
    const truncated = { target: { github: { object: { text: "* @root", isTruncated: true } } } }
    expect(readCodeOwnersPage(reply({ pullRequest: pullRequest({ baseRef: truncated }) }))?.text).toBeNull()
    expect(readCodeOwnersPage(reply({ pullRequest: pullRequest() }))?.text).toBeNull()
  })

  test("reports the next page and whether review is required", () => {
    const page = readCodeOwnersPage(
      reply({
        pullRequest: pullRequest({
          files: { nodes: [], pageInfo: { hasNextPage: true, endCursor: "Y3Vyc29y" } },
          baseRef: { refUpdateRule: { requiresCodeOwnerReviews: true } },
        }),
      }),
    )
    expect(page).toEqual({ text: null, files: [], next: "Y3Vyc29y", required: true })
  })

  test("keeps well-formed CODEOWNERS errors only when the PR targets the default branch", () => {
    const codeowners = {
      errors: [{ kind: "Unknown owner", line: 2, column: 7 }, { kind: "Broken", line: "3" }, null],
    }
    const onDefault = readCodeOwnersPage(
      reply({ pullRequest: pullRequest(), defaultBranchRef: { name: "main" }, codeowners }),
    )
    const elsewhere = readCodeOwnersPage(
      reply({ pullRequest: pullRequest(), defaultBranchRef: { name: "trunk" }, codeowners }),
    )
    expect(onDefault?.errors).toEqual([{ kind: "Unknown owner", line: 2, column: 7 }])
    expect(elsewhere && "errors" in elsewhere).toBe(false)
  })

  test("is undefined for invalid JSON or a reply without a file list", () => {
    expect(readCodeOwnersPage("gh: not json")).toBeUndefined()
    expect(readCodeOwnersPage(reply({ pullRequest: { baseRefName: "main" } }))).toBeUndefined()
    expect(readCodeOwnersPage(JSON.stringify({ data: null }))).toBeUndefined()
  })
})
