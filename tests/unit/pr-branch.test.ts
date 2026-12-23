import { expect, test } from "bun:test"
import type { GitState } from "../../src/rpc/git-types"
import type { PullRequestDetails } from "../../src/rpc/github-types"

type Details = NonNullable<PullRequestDetails["pr"]>

const { onPrBranch } = require("../../gui/pr-repo.js") as {
  onPrBranch: (
    pr: Omit<Details, "localBranch"> & { localBranch?: string },
    git: Partial<GitState>,
    origin?: string,
  ) => boolean
}
const { reviewPrompt } = require("../../gui/pr-handoff.js") as { reviewPrompt: (...args: unknown[]) => string }
const { wrongBranch, unpulled } = require("../../gui/pr-blockers.js") as {
  wrongBranch: (pr: Details, git: Partial<GitState>, origin?: string | null) => string
  unpulled: (pr: Details, git: Partial<GitState>, distance?: object, origin?: string | null) => unknown
}
const { folderChecks } = require("../../gui/pr-reader.js") as {
  folderChecks: (...args: unknown[]) => (...args: unknown[]) => { otherRepo: boolean; origin?: string | null }
}

const repo = "example/demo"
const fork = "contributor/demo"
const pull = (branch: string, from?: string, base = "main") =>
  ({
    repo,
    number: 5,
    title: "Change",
    url: `https://github.com/${repo}/pull/5`,
    state: "OPEN",
    branch,
    base,
    headSha: "a".repeat(40),
    localBranch: from ? `${from}/${branch}` : branch,
    author: from ?? "me",
    fork: !!from,
    threads: [],
    checkItems: [],
  }) as unknown as Details
type Git = Partial<GitState>
const own = pull("topic")
const topic = pull("topic", "contributor")
const main = pull("main", "contributor")

const mine = { ...topic, viewerIsAuthor: true } as Details
const mainOfMine = { ...main, viewerIsAuthor: true } as Details

const cases: [string, Details, Git, string | undefined, boolean][] = [
  ["your PR on its branch", own, { branch: "topic", upstream: "origin/topic" }, repo, true],
  ["your PR on a branch never pushed from here", own, { branch: "topic" }, repo, true],
  ["your PR in a fork's clone", own, { branch: "topic", upstream: "upstream/topic" }, fork, true],
  ["another branch", own, { branch: "main", upstream: "origin/main" }, repo, false],
  ["no branch", own, {}, repo, false],
  ["Review PR", topic, { branch: "contributor/topic", tracking: `${fork}:topic` }, repo, true],
  ["Review PR of a fork's main", main, { branch: "contributor/main", tracking: `${fork}:main` }, repo, true],
  ["gh pr checkout by URL", topic, { branch: "topic", tracking: `${fork}:topic` }, repo, true],
  ["gh pr checkout of a PR ref", topic, { branch: "topic", base: "main" }, repo, true],
  ["gh pr checkout with the fork as a remote", topic, { branch: "topic", upstream: "contributor/topic" }, repo, true],
  ["another fork's branch of that name", topic, { branch: "topic", tracking: "other/demo:topic" }, repo, false],
  ["the base repository's main", main, { branch: "main", upstream: "origin/main" }, repo, false],
  [
    "the base repository's main by its old name",
    main,
    { branch: "main", upstream: "origin/main" },
    "Example/Demo",
    false,
  ],
  ["a main that tracks nothing", main, { branch: "main" }, repo, false],
  [
    "the default branch for another base",
    pull("main", "contributor", "next"),
    { branch: "main", base: "main" },
    repo,
    false,
  ],
  ["the base repository's branch of that name", topic, { branch: "topic", upstream: "origin/topic" }, repo, false],
  [
    "a branch started from the base repository's main",
    topic,
    { branch: "topic", upstream: "origin/main" },
    repo,
    false,
  ],
  ["a branch tracking the base repository by URL", topic, { branch: "topic", tracking: `${repo}:topic` }, repo, false],
  ["the fork owner's main", main, { branch: "main", upstream: "origin/main" }, "Contributor/demo", true],
  ["the fork owner's main without an upstream", main, { branch: "main" }, fork, true],
  ["the fork owner's main following upstream", main, { branch: "main", upstream: "upstream/main" }, fork, false],
  ["the fork owner's topic", topic, { branch: "topic", upstream: "origin/topic" }, fork, true],
  [
    "your branch from the base's main, pushed to the fork by name",
    mine,
    { branch: "topic", upstream: "origin/main", pushes: "" },
    repo,
    true,
  ],
  [
    "someone else's PR on a branch like that",
    topic,
    { branch: "topic", upstream: "origin/main", pushes: "" },
    repo,
    false,
  ],
  [
    "your own PR from main on the base's main",
    mainOfMine,
    { branch: "main", upstream: "origin/other", pushes: "" },
    repo,
    false,
  ],
  [
    "a branch from the base's main that pushes to the fork",
    topic,
    { branch: "topic", upstream: "origin/main", pushes: `${fork}:topic` },
    repo,
    true,
  ],
  [
    "your branch that would push to the base",
    mine,
    { branch: "topic", upstream: "origin/main", pushes: `${repo}:main` },
    repo,
    false,
  ],
  [
    "your branch that would make a new one in the base",
    mine,
    { branch: "topic", upstream: "origin/main", pushes: `${repo}:topic` },
    repo,
    false,
  ],
  [
    "a main that pushes to the fork",
    main,
    { branch: "main", upstream: "origin/main", pushes: `${fork}:main` },
    repo,
    true,
  ],
  [
    "another fork's branch of that name on a named remote",
    topic,
    { branch: "topic", upstream: "fork/topic", pushes: "me/demo:topic" },
    repo,
    false,
  ],
  [
    "the fork behind an SSH alias",
    topic,
    { branch: "topic", upstream: "origin/topic", pushes: `${fork}:topic` },
    undefined,
    true,
  ],
  [
    "the base behind an SSH alias",
    topic,
    { branch: "topic", upstream: "origin/topic", pushes: `${repo}:topic` },
    undefined,
    false,
  ],
  ["a stranger's main in your fork", main, { branch: "main", upstream: "origin/main" }, "me/demo", false],
]

test.each(cases)("whether a folder is on the PR's branch: %s", (_name, pr, git, origin, expected) => {
  expect(onPrBranch(pr, git, origin)).toBe(expected)
  expect(wrongBranch(pr, { ...git, head: "b" }, origin)).toBe(expected ? "" : (git.branch ?? ""))
})

test("a list, which only knows the author, still finds a PR from an organization's fork", () => {
  const listed = { ...topic, localBranch: undefined, author: "me" }
  for (const [git, origin] of [
    [{ branch: "topic", tracking: "org/demo:topic" }, repo],
    [{ branch: "topic", upstream: "origin/topic" }, "org/demo"],
  ] as [Git, string][])
    expect(onPrBranch(listed, git, origin)).toBe(true)
  const shared = { ...listed, branch: "main" }
  expect(onPrBranch(shared, { branch: "main", upstream: "origin/main" }, repo)).toBe(false)
})

test("a list doesn't take your own fork's main for a stranger's", () => {
  const listed = { ...main, localBranch: undefined }
  const git = { branch: "main", upstream: "origin/main", pushes: "me/demo:main" }
  expect(onPrBranch(listed, git, repo)).toBe(false)
})

test("a branch that follows main offers no Pull, which would bring in main", () => {
  const git = { branch: "topic", head: "b", upstream: "origin/main", pushes: "", ahead: 1, behind: 2 }
  expect(wrongBranch(mine, git, repo)).toBe("")
  expect(unpulled(mine, git, undefined, repo)).toBeUndefined()
  expect(unpulled(mine, { ...git, upstream: "fork/topic", pushes: `${fork}:topic` }, undefined, repo)).toEqual({
    count: 2,
  })
})

test("the base repository's main offers Checkout instead of Pull for a fork's main", () => {
  const git = { branch: "main", head: "b", upstream: "origin/main", ahead: 0, behind: 2 }
  expect(wrongBranch(main, git, repo)).toBe("main")
  expect(unpulled(main, git, undefined, repo)).toBeUndefined()
  expect(unpulled(main, git, undefined, fork)).toEqual({ count: 2 })
  // Nothing is said until the folder's repository is known.
  expect(wrongBranch(main, git, null)).toBe("")
})

test("a branch that a plain push leaves nowhere says where to push", () => {
  const git = { branch: "topic", upstream: "origin/main", pushes: "" }
  const note = "Push to `topic` on contributor's fork"
  expect(reviewPrompt(mine, "ci", true, git, [])).toContain(note)
  expect(reviewPrompt(mine, "ci", true, { ...git, pushes: `${fork}:topic` }, [])).not.toContain(note)
})

test("notices a remote added while the window is open, and retries a failed read", async () => {
  let now = 0
  let changes = 0
  let answer = async (): Promise<unknown> => {
    throw new Error("offline")
  }
  const checkoutOf = folderChecks(
    { services: { System: { Now: () => now } } },
    (method: string) => (method === "githubFolderRepos" ? answer() : new Promise(() => {})),
    () => changes++,
  )
  const look = async () => {
    checkoutOf("/work", { branch: "topic" }, own)
    await Bun.sleep(0)
    return checkoutOf("/work", { branch: "topic" }, own)
  }
  expect(checkoutOf("/work", {}, own).otherRepo).toBe(true)
  expect(await look()).toMatchObject({ otherRepo: false, origin: null })
  answer = async () => ({ repos: { "/work": fork }, remotes: { "/work": [fork] } })
  now = 61_000
  expect(await look()).toMatchObject({ otherRepo: true, origin: fork })
  answer = async () => ({ repos: { "/work": fork }, remotes: { "/work": [fork, repo] } })
  expect((await look()).otherRepo).toBe(true)
  now = 122_000
  expect((await look()).otherRepo).toBe(false)
  now = 183_000
  await look()
  expect(changes).toBe(3)
})
